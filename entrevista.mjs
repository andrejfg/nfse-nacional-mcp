// Nota do zero por perguntas e respostas. Recebe o que já se sabe e devolve a próxima rodada de
// perguntas, com sugestões do histórico, ou a DPS pronta. Não guarda estado entre chamadas.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { formatDhEmissao, generateDpsId, generateNumDps, isValidCnpj, isValidCpf, normalizeCnpj, parseDpsData, validateDps } from 'nfse-nacional'
import { resumir } from './nota.mjs'

const SDK = dirname(createRequire(import.meta.url).resolve('nfse-nacional'))
const MUNICIPIOS = readFileSync(join(SDK, '../assets/municipios.csv'), 'utf8').trim().split(/\r?\n/).slice(1)
  .map((l) => l.split(';')).map(([codigo, nome, uf]) => ({ codigo, nome, uf }))

const plano = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const cidade = (codigo) => { const m = MUNICIPIOS.find((x) => x.codigo === codigo); return m ? `${m.nome}/${m.uf}` : codigo }
/** Aceita `Cidade/UF` ou código IBGE. */
function acharMunicipio(texto) {
  const [nome, uf] = plano(texto).split('/').map((s) => s.trim())
  return MUNICIPIOS.find((m) => m.codigo === nome || (plano(m.nome) === nome && plano(m.uf) === uf))?.codigo
}

const VAZIAS = new Set(['servico', 'servicos', 'para', 'referente', 'prestacao', 'prestado', 'prestados', 'mensal', 'como', 'pela', 'pelo'])
const palavras = (s) => plano(s).match(/[a-z]{4,}/g)?.filter((p) => !VAZIAS.has(p)) ?? []
const codigoServico = (s) => `${s.codigoTributacaoNacional}${s.codigoTributacaoMunicipal ?? ''}`
const rotuloServico = (s) => `${s.descricao.replace(/^NFSE_nac\d+ - |\s*\(Vigência[^)]*\)/g, '').slice(0, 140)}${s.aliquota ? ` (ISS ${s.aliquota}%)` : ''}`

/** Serviços do município cujas descrições mais combinam com o texto. */
export function sugerirServicos(servicos, texto) {
  const alvo = new Set(palavras(texto).map((p) => p.slice(0, 6))) // radical: programação ~ programas
  return servicos
    .map((s) => ({ s, pontos: new Set(palavras(s.descricao ?? '').map((p) => p.slice(0, 6)).filter((p) => alvo.has(p))).size - (/regime especial/i.test(s.descricao) ? 0.5 : 0) }))
    .filter((x) => x.pontos > 0).sort((a, b) => b.pontos - a.pontos).slice(0, 5).map((x) => x.s)
}

const REGIMES = { mei: 2, me_epp: 3 }
const MOTIVOS = { rejeitada_pelo_cliente: '05', outros: '99' }
const mesExtenso = (data) => new Date(`${data}T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const reais = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/**
 * @param r respostas já dadas
 * @param ctx `doc` do titular, `notas` de `listarNotas`, `ambiente` e as buscas `servicos(municipio, competencia)`,
 *   `empresa(cnpj)` e `cep(cep)`
 */
export async function entrevistar(r, { doc, notas, ambiente, producao, agora = new Date(), ...buscar }) {
  const hoje = formatDhEmissao(agora).slice(0, 10)
  const avisos = []
  const perguntas = []
  const perguntar = (campo, pergunta, extra = {}) => perguntas.push({ campo, pergunta, ...extra })
  const parar = () => perguntas.length > 0
  const faltam = () => ({ perguntas, avisos })

  const emitidas = notas.map((n) => ({ ...resumir(n, doc), xml: n.xml })).filter((n) => n.papel === 'emitida' && !n.cancelada)
    .sort((a, b) => (a.competencia < b.competencia ? 1 : -1))
  const ler = (n) => n && parseDpsData(n.xml).infDps
  const anterior = ler(emitidas[0])

  // ── Rodada 1: intenção e cliente ─────────────────────────────────────────
  if (!r.intencao) {
    perguntar('intencao', 'Qual é a intenção desta nota?', { opcoes: [
      { valor: 'mensal', rotulo: 'Cobrança recorrente de um cliente' },
      { valor: 'avulsa', rotulo: 'Projeto ou serviço pontual' },
      { valor: 'corrigir', rotulo: 'Corrigir uma nota já emitida (a antiga é cancelada)' },
      { valor: 'exterior', rotulo: 'Cliente fora do Brasil' },
    ] })
  }
  if (r.intencao === 'exterior') throw new Error('Nota para cliente no exterior ainda não é montada do zero por aqui: exige dados de câmbio e comércio exterior. Se já existe uma parecida, use preparar_copia; senão, emita pelo portal nacional.')

  let trocada
  if (r.intencao === 'corrigir') {
    trocada = emitidas.find((n) => n.chave === r.nota_substituida)
    if (!trocada) perguntar('nota_substituida', r.nota_substituida ? 'Essa chave não está entre as suas notas válidas. Qual nota será corrigida?' : 'Qual nota será corrigida?', { opcoes: emitidas.slice(0, 5).map((n) => ({ valor: n.chave, rotulo: `nº ${n.numero}, ${n.competencia}, ${n.tomador}, ${reais(n.valor)}` })) })
    if (!r.motivo_substituicao) perguntar('motivo_substituicao', 'Por que ela precisa ser corrigida?', { opcoes: [{ valor: 'outros', rotulo: 'Erro meu nos dados' }, { valor: 'rejeitada_pelo_cliente', rotulo: 'O cliente rejeitou a nota' }] })
    if (!r.justificativa || r.justificativa.length < 15) perguntar('justificativa', 'O que estava errado? Isso vai registrado na nota (15 a 255 caracteres).')
  }

  const docTomador = r.tomador === undefined ? undefined : normalizeCnpj(r.tomador)
  const docValido = docTomador && (isValidCnpj(docTomador) || isValidCpf(docTomador))
  if (!docValido) {
    const clientes = emitidas.filter((n, i) => n.docTomador && emitidas.findIndex((x) => x.docTomador === n.docTomador) === i).slice(0, 5)
    perguntar('tomador', r.tomador ? 'Esse CNPJ ou CPF não é válido. Qual é o documento do cliente?' : 'Para quem é a nota? Informe o CNPJ ou CPF.', {
      opcoes: clientes.map((n) => ({ valor: n.docTomador, rotulo: n.tomador })),
      ...(trocada && { sugestao: trocada.docTomador }),
    })
  }
  if (parar()) return faltam()

  // ── Dados do cliente ─────────────────────────────────────────────────────
  const doCliente = emitidas.filter((n) => n.docTomador === docTomador)
  const ultima = ler(trocada?.docTomador === docTomador ? trocada : doCliente[0])
  const tomador = { [docTomador.length === 14 ? 'cnpj' : 'cpf']: docTomador, nome: r.tomador_nome ?? ultima?.tomador.nome, endereco: r.tomador_cep ? undefined : ultima?.tomador.endereco }
  if (docTomador.length === 14) {
    const e = await buscar.empresa(docTomador)
    if (e?.situacao && e.situacao !== 'ATIVA') avisos.push(`O CNPJ do cliente está ${e.situacao} na Receita. Confirme antes de emitir.`)
    tomador.nome ??= e?.nome
    if (!r.tomador_cep) tomador.endereco ??= e?.endereco
  }
  if (r.tomador_cep) {
    const e = await buscar.cep(r.tomador_cep.replace(/\D/g, ''))
    if (!e) perguntar('tomador_cep', 'Não encontrei esse CEP. Qual é o CEP do cliente?')
    else {
      tomador.endereco = { cMun: e.cMun, cep: e.cep, xLgr: r.tomador_logradouro ?? e.xLgr, nro: r.tomador_numero, xCpl: r.tomador_complemento, xBairro: r.tomador_bairro ?? e.xBairro }
      if (!tomador.endereco.xLgr) perguntar('tomador_logradouro', 'Qual é a rua do cliente?')
      if (!tomador.endereco.xBairro) perguntar('tomador_bairro', 'Qual é o bairro do cliente?')
      if (!r.tomador_numero) perguntar('tomador_numero', 'Qual é o número do endereço do cliente? Use SN se não houver.')
    }
  } else if (!tomador.endereco) {
    perguntar('tomador_cep', 'Qual é o CEP do cliente?')
    if (!r.tomador_numero) perguntar('tomador_numero', 'E o número do endereço? Use SN se não houver.')
  }
  if (!tomador.nome) perguntar('tomador_nome', 'Qual é o nome completo ou a razão social do cliente?')

  // ── Rodada 2: o serviço ──────────────────────────────────────────────────
  const competencia = r.competencia
  const mes = mesExtenso(competencia ?? hoje)
  if (!trocada) {
    const doMes = doCliente.filter((n) => n.competencia.startsWith((competencia ?? hoje).slice(0, 7)))
    if (doMes.length) avisos.push(`Este cliente já tem nota em ${mes}: ${doMes.map((n) => `nº ${n.numero} (${reais(n.valor)})`).join(', ')}. Confirme se esta é mesmo outra cobrança.`)
    if (r.intencao === 'mensal' && doCliente[0] && !r.descricao) avisos.push(`Se for igual à nota ${doCliente[0].numero} (${reais(doCliente[0].valor)}), dá para copiar com preparar_copia (chave ${doCliente[0].chave}) sem responder o resto. Ofereça isso.`)
  }
  if (!r.descricao) {
    perguntar('descricao', r.intencao === 'mensal' ? 'O que foi feito para o cliente neste período?' : 'O que foi feito? Vale citar a entrega, o contrato ou o pedido.', {
      motivo: 'Vira a descrição da nota e ajuda a achar o código do serviço. Se for só "serviços prestados", o cliente pode questionar.',
      ...(ultima && { sugestao: r.intencao === 'mensal' ? `${ultima.servico.xDescServ.replace(/[.\s]+$/, '')}. Referente a ${mes}.` : ultima.servico.xDescServ }),
    })
  }
  if (r.valor === undefined) perguntar('valor', 'Qual é o valor total do serviço, em reais?', ultima && { sugestao: ultima.valores.vServico })
  if (!competencia) perguntar('competencia', 'Quando o serviço foi prestado ou concluído?', { sugestao: hoje, motivo: 'Define o mês em que o imposto é apurado. Pode ser diferente da data do pagamento.' })
  else if (competencia > hoje) perguntar('competencia', 'A data do serviço não pode ser futura. Quando ele foi prestado?', { sugestao: hoje })
  else if (competencia.slice(0, 7) !== hoje.slice(0, 7)) avisos.push(`A competência é ${mes}, um mês já encerrado. Se o imposto desse mês já foi declarado, fale com o contador.`)

  const local = r.local_prestacao && acharMunicipio(r.local_prestacao)
  if (!local) {
    const sede = anterior?.codigoLocalEmissao
    const opcoes = [...new Set([ultima?.servico.localPrestacao.cLocPrestacao, tomador.endereco?.cMun, sede].filter(Boolean))].map((c) => ({ valor: cidade(c), rotulo: [cidade(c), c === tomador.endereco?.cMun && 'cidade do cliente', c === sede && 'sua cidade'].filter(Boolean).join(', ') }))
    perguntar('local_prestacao', r.local_prestacao ? 'Não reconheci a cidade. Informe como Cidade/UF.' : 'Em qual cidade o serviço foi prestado? (Cidade/UF)', { opcoes, ...(ultima && { sugestao: opcoes[0]?.valor }), motivo: 'Em alguns serviços, muda o município que recebe o ISS.' })
  }
  if (parar()) return faltam()

  const habitual = doCliente[0]?.valor
  if (habitual && !trocada && (r.valor > habitual * 2 || r.valor < habitual / 2)) avisos.push(`O valor ${reais(r.valor)} foge do habitual para este cliente (última nota: ${reais(habitual)}).`)

  // ── Rodada 3: emitente e tributação ──────────────────────────────────────
  const regimeAnterior = anterior?.prestador.regimeTributario
  if (regimeAnterior?.opSimpNac === 1) throw new Error('Suas notas anteriores são de empresa fora do Simples Nacional. Do zero, por enquanto, só monto notas do Simples e MEI; use preparar_copia.')
  const municipio = anterior?.codigoLocalEmissao ?? (r.municipio && acharMunicipio(r.municipio))
  if (!municipio) perguntar('municipio', 'Em qual cidade sua empresa está registrada? (Cidade/UF)')
  if (!anterior && !r.regime) {
    perguntar('regime', 'Qual é o regime da sua empresa?', { opcoes: [{ valor: 'mei', rotulo: 'MEI' }, { valor: 'me_epp', rotulo: 'ME ou EPP no Simples Nacional' }, { valor: 'outro', rotulo: 'Lucro presumido, lucro real ou outro' }] })
  }
  if (r.regime === 'outro') throw new Error('Do zero, por enquanto, só monto notas do Simples Nacional e MEI. Emita a primeira pelo portal nacional e depois use preparar_copia.')
  const opSimpNac = regimeAnterior?.opSimpNac ?? REGIMES[r.regime]
  if (!anterior && r.inscricao_municipal === undefined) perguntar('inscricao_municipal', 'Qual é a inscrição municipal da empresa? Responda "não tenho" se não houver.')
  if (parar()) return faltam()

  let servicos = []
  try {
    servicos = (await buscar.servicos(municipio, competencia)).filter((s) => s.descricao && s.codigoTributacaoNacional)
  } catch (e) {
    avisos.push(`Não consegui conferir o código do serviço no município: ${e.message}`)
  }
  const codigo = r.servico?.replace(/\D/g, '')
  const formatoOk = /^\d{6}(\d{3})?$/.test(codigo ?? '')
  if (!formatoOk || (servicos.length && !servicos.some((s) => codigoServico(s) === codigo))) {
    const usado = ultima && `${ultima.servico.codigoServico.cServTribNac}${ultima.servico.codigoServico.cServMun ?? ''}`
    const daUltima = servicos.find((s) => codigoServico(s) === usado)
    const lista = [...new Set([daUltima, ...sugerirServicos(servicos, r.descricao)].filter(Boolean))]
    perguntar('servico', r.servico ? `O código ${r.servico} não está na lista de ${cidade(municipio)}. Qual serviço descreve melhor o trabalho?` : 'Qual destes serviços descreve melhor o trabalho?', {
      opcoes: lista.map((s) => ({ valor: codigoServico(s), rotulo: rotuloServico(s) })),
      ...(daUltima && { sugestao: usado }),
      motivo: `O código define a alíquota do ISS. ${lista.length ? 'Se nenhum servir, busque outro termo' : 'Nada combinou com a descrição: busque'} em consultar_municipio (consulta: servicos) ou confirme com o contador.`,
    })
  }
  const percentual = r.percentual_tributos
  if (opSimpNac === REGIMES.me_epp && percentual === undefined) {
    const anteriorPct = anterior?.tributacao?.percentualTotalTributosSN
    perguntar('percentual_tributos', 'Qual é a alíquota efetiva do Simples neste mês, em %?', { ...(anteriorPct !== undefined && { sugestao: anteriorPct }), motivo: 'Aparece na nota como carga tributária. Sai do extrato do Simples ou com o contador, e pode mudar com o faturamento.' })
  }
  if (r.iss_retido === undefined) perguntar('iss_retido', 'O cliente vai descontar (reter) o ISS do pagamento?', { ...(ultima && { sugestao: ultima.tributacao?.issqn?.tipoRetencaoIssqn === 2 }), motivo: 'Se houver retenção, ela costuma estar no contrato ou no pedido do cliente.' })
  else if (r.iss_retido && r.aliquota_iss === undefined) perguntar('aliquota_iss', 'Qual alíquota de ISS o cliente vai reter, em %? (2 a 5)')
  if (r.retencao_federal === undefined) perguntar('retencao_federal', 'O cliente vai reter algum imposto federal (IRRF, INSS, PIS, COFINS ou CSLL)?', { ...(ultima && { sugestao: false }), motivo: 'Empresas do Simples em geral não sofrem essa retenção, mas há exceções, como o INSS em alguns serviços.' })
  if (r.retencao_federal) throw new Error('Nota com retenção federal ainda não é montada do zero por aqui, para não calcular imposto errado. Se já existe uma igual, use preparar_copia; senão, emita pelo portal nacional.')
  if (parar()) return faltam()

  // ── Montagem ─────────────────────────────────────────────────────────────
  let substituicao = trocada && { chSubstda: trocada.chave, cMotivo: MOTIVOS[r.motivo_substituicao], xMotivo: r.justificativa }
  if (substituicao && ambiente !== producao) {
    substituicao = undefined
    avisos.push('A nota a corrigir só existe em produção. Este teste em homologação vai sem o vínculo de substituição.')
  }
  const numeroDps = generateNumDps()
  const im = r.inscricao_municipal && /\d/.test(r.inscricao_municipal) ? r.inscricao_municipal : undefined
  const dps = {
    infDps: {
      id: generateDpsId(doc, municipio, '001', numeroDps),
      tipoAmbiente: ambiente,
      // Um minuto a menos: a SEFIN recusa emissão com hora à frente do relógio dela.
      dataEmissao: formatDhEmissao(new Date(agora - 60_000)),
      versaoAplicativo: 'nfse-mcp',
      serie: '001',
      numeroDps,
      dataCompetencia: competencia,
      tipoEmitente: 1,
      codigoLocalEmissao: municipio,
      substituicao,
      prestador: anterior?.prestador ?? { [doc.length === 14 ? 'cnpj' : 'cpf']: doc, inscricaoMunicipal: im, regimeTributario: { opSimpNac, ...(opSimpNac === REGIMES.me_epp && { regApurSN: 1 }), regEspTrib: 0 } },
      tomador,
      servico: { localPrestacao: { cLocPrestacao: local }, codigoServico: { cServTribNac: codigo.slice(0, 6), cServMun: codigo.slice(6) || undefined }, xDescServ: r.descricao },
      valores: { vServico: r.valor },
      tributacao: {
        issqn: { tributacaoIssqn: 1, tipoRetencaoIssqn: r.iss_retido ? 2 : 1, ...(r.iss_retido && { aliquota: r.aliquota_iss / 100 }) },
        federal: { cstPisCofins: '00', tipoRetencaoPisCofins: 0 },
        ...(opSimpNac === REGIMES.me_epp ? { percentualTotalTributosSN: percentual } : { indicadorTotalTributos: 0 }),
      },
    },
  }
  const { isValid, errors } = validateDps(dps)
  if (!isValid) throw new Error(`A nota não passa na validação:\n${errors.join('\n')}`)
  return { dps, avisos }
}

async function json(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'nfse-nacional-mcp' }, signal: AbortSignal.timeout(10_000) })
    return res.ok ? await res.json() : undefined
  } catch {
    return undefined // busca é só conveniência: sem ela, a entrevista pergunta
  }
}

/** Dados públicos da Receita. */
export async function buscarEmpresa(cnpj) {
  const e = await json(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`)
  if (!e) return undefined
  const completo = e.codigo_municipio_ibge && e.cep && e.logradouro && e.bairro
  return {
    nome: e.razao_social,
    situacao: e.descricao_situacao_cadastral,
    endereco: completo ? { cMun: String(e.codigo_municipio_ibge), cep: String(e.cep).padStart(8, '0'), xLgr: [e.descricao_tipo_de_logradouro, e.logradouro].filter(Boolean).join(' '), nro: e.numero || 'SN', xCpl: e.complemento || undefined, xBairro: e.bairro } : undefined,
  }
}

export async function buscarCep(cep) {
  const e = await json(`https://viacep.com.br/ws/${cep}/json/`)
  return e?.ibge ? { cMun: e.ibge, cep, xLgr: e.logradouro || undefined, xBairro: e.bairro || undefined } : undefined
}
