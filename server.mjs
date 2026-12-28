#!/usr/bin/env node
// Servidor MCP local da NFS-e nacional. Certificado e senha são lidos a cada uso e nunca entram como argumento.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ContribuinteService, DanfePreviewFormat, DanfeService, TipoAmbiente, TipoEvento, camposPerdidos, formatDhEmissao, loadCertificate, parseNfseXml } from 'nfse-nacional'
import { z } from 'zod'
import { copiarNota, resumir } from './nota.mjs'

const { NFSE_CERTIFICADO, NFSE_SENHA, NFSE_SENHA_ARQUIVO, NFSE_SEM_CONFIRMACAO } = process.env
const PASTA = process.env.NFSE_PASTA ?? join(homedir(), 'nfse')
process.umask(0o077) // notas e rascunhos têm dados fiscais: só o dono lê
mkdirSync(PASTA, { recursive: true })

function certificado() {
  if (!NFSE_CERTIFICADO) throw new Error('Configure NFSE_CERTIFICADO com o caminho do certificado A1 (.pfx).')
  if (!NFSE_SENHA && !NFSE_SENHA_ARQUIVO) throw new Error('Configure NFSE_SENHA_ARQUIVO (ou NFSE_SENHA) com a senha do certificado.')
  return {
    certificateData: readFileSync(NFSE_CERTIFICADO),
    certificatePassword: NFSE_SENHA ?? readFileSync(NFSE_SENHA_ARQUIVO, 'utf8').replace(/\r?\n$/, ''),
  }
}

const AMBIENTES = { producao: TipoAmbiente.Producao, homologacao: TipoAmbiente.Homologacao }
const sefin = (ambiente) => new ContribuinteService({ ambiente, ...certificado() })
/** CNPJ ou CPF do titular: o CN do certificado é `NOME:DOCUMENTO`. */
function titular() {
  const { certificateData, certificatePassword } = certificado()
  return loadCertificate(certificateData, certificatePassword).commonName.split(':')[1]
}
const danfe = new DanfeService()
const arquivo = (id, ext) => join(PASTA, `${id}.${ext}`)

async function listar({ competencia, papel, ambiente = 'producao' }) {
  const doc = titular()
  const { notas } = await sefin(AMBIENTES[ambiente]).listarNotas()
  return notas.map((n) => resumir(n, doc)).filter((n) => (!competencia || n.competencia?.startsWith(competencia)) && (papel === 'todas' || n.papel === papel))
}

/** Notas válidas já emitidas para o mesmo tomador no mês. Falhar aqui não impede a prévia. */
async function repetidas(inf) {
  try {
    const doc = inf.tomador?.cnpj ?? inf.tomador?.cpf
    const notas = await listar({ competencia: inf.dataCompetencia.slice(0, 7), papel: 'emitida' })
    return notas.filter((n) => !n.cancelada && n.docTomador === doc).map(({ chave, numero, competencia, valor }) => ({ chave, numero, competencia, valor }))
  } catch (e) {
    return `Não foi possível conferir: ${e.message}`
  }
}

async function baixar(service, chave) {
  const r = await service.consultar(chave)
  if (!r.nfse?.originalXml) throw new Error(`Nota não encontrada: ${r.cStat} ${r.xMotivo}`)
  return r.nfse.originalXml
}

/** O PDF é acessório: se falhar, a nota e o XML continuam valendo. */
async function pdf(destino, gerar) {
  try {
    writeFileSync(destino, (await gerar()).pdfBytes)
    return destino
  } catch (e) {
    return `PDF não gerado: ${e.message}`
  }
}

/** Pergunta direto à pessoa, pelo cliente MCP. O modelo não consegue responder por ela. */
async function confirmar(message) {
  if (NFSE_SEM_CONFIRMACAO === '1') return
  if (!server.server.getClientCapabilities()?.elicitation) {
    throw new Error('Nada foi enviado: este cliente MCP não sabe pedir confirmação ao usuário (elicitation). Em produção ela é obrigatória; o README explica como dispensar.')
  }
  const { action } = await server.server.elicitInput({ message, requestedSchema: { type: 'object', properties: {} } }, { timeout: 600_000 })
  if (action !== 'accept') throw new Error('Nada foi enviado: o usuário não confirmou.')
}

const reais = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/** Emite; em homologação, repete sem a inscrição municipal se o cadastro de teste não a tiver (E0120). */
async function enviar(service, dps) {
  try {
    return await service.emitir(dps)
  } catch (e) {
    if (dps.infDps.tipoAmbiente !== TipoAmbiente.Homologacao || !e.body?.includes('E0120')) throw e
    delete dps.infDps.prestador.inscricaoMunicipal
    return service.emitir(dps)
  }
}

const responder = (fn) => async (args) => {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await fn(args), null, 2) }] }
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: [e.message, e.body].filter(Boolean).join('\n') }] }
  }
}

const chaveNota = z.string().regex(/^\d{7}[0-9A-Z]{43}$/).describe('Chave de acesso da nota (50 posições)')
const ambienteNota = z.enum(['homologacao', 'producao']).describe('homologacao = teste sem valor fiscal; producao = nota real')

const server = new McpServer({ name: 'nfse-nacional', version: '0.1.0' })

server.registerTool('listar_notas', {
  description: 'Lista as NFS-e do titular do certificado, emitidas e recebidas, inclusive as feitas no portal. Uma nota recém-emitida pode demorar a aparecer.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    competencia: z.string().regex(/^\d{4}(-\d{2})?$/).optional().describe('AAAA-MM ou AAAA; omita para todas'),
    papel: z.enum(['emitida', 'recebida', 'todas']).default('emitida'),
    ambiente: ambienteNota.default('producao'),
  },
}, responder(async (args) => {
  const notas = await listar(args)
  const validas = notas.filter((n) => !n.cancelada)
  return {
    quantidade: notas.length, canceladas: notas.length - validas.length,
    totalValidas: Number(validas.reduce((t, n) => t + (n.valor ?? 0), 0).toFixed(2)), notas,
  }
}))

server.registerTool('baixar_nota', {
  description: 'Baixa o XML e gera o PDF (DANFSe) de uma NFS-e, com os eventos dela (ex.: cancelamento).',
  annotations: { readOnlyHint: true },
  inputSchema: { chave: chaveNota, ambiente: ambienteNota.default('producao') },
}, responder(async ({ chave, ambiente }) => {
  const service = sefin(AMBIENTES[ambiente])
  const xml = await baixar(service, chave)
  writeFileSync(arquivo(chave, 'xml'), xml)
  const eventos = await service.consultarEventos(chave).then(
    (l) => l.map((e) => ({ tipo: TipoEvento[e.tipoEvento] ?? e.tipoEvento, data: e.dataHoraGeracao })),
    (e) => `Eventos não consultados: ${e.message}`,
  )
  return { xml: arquivo(chave, 'xml'), pdf: await pdf(arquivo(chave, 'pdf'), () => danfe.generateFromXml(xml, { chaveAcesso: chave })), eventos }
}))

const CONSULTAS = {
  convenio: (s, a) => s.consultarConvenio(a.municipio),
  servicos: async (s, a) => {
    const r = await s.consultarServicos(a.municipio, a.competencia)
    const busca = a.busca?.toLowerCase()
    const achados = (r.servicos ?? []).filter((x) => !busca || `${x.codigoTributacaoNacional} ${x.descricao}`.toLowerCase().includes(busca))
    return { mensagem: r.mensagem, encontrados: achados.length, servicos: achados.slice(0, 50) }
  },
  aliquota: (s, a) => s.consultarAliquota(a.municipio, a.servico, a.competencia),
  historico_aliquotas: (s, a) => s.consultarHistoricoAliquotas(a.municipio, a.servico),
  regimes_especiais: (s, a) => s.consultarRegimesEspeciais(a.municipio, a.servico, a.competencia),
  beneficio: (s, a) => s.consultarBeneficio(a.municipio, a.beneficio, a.competencia),
  retencoes: (s, a) => s.consultarRetencoes(a.municipio, a.competencia),
  excecoes_retencao: (s, a) => s.consultarExcecoesRetencao(a.municipio, a.competencia),
}

server.registerTool('consultar_municipio', {
  description: 'Consulta os parâmetros de um município no Sistema Nacional: adesão (convenio), serviços e códigos, alíquotas, regimes especiais, benefício e retenções.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    consulta: z.enum(Object.keys(CONSULTAS)),
    municipio: z.string().regex(/^\d{7}$/).describe('Código IBGE'),
    competencia: z.iso.date().optional().describe('AAAA-MM-DD; omita para hoje'),
    servico: z.string().optional().describe('9 dígitos: código nacional (6) + municipal (3). Para aliquota, historico_aliquotas e regimes_especiais'),
    beneficio: z.string().optional().describe('Número do benefício municipal'),
    busca: z.string().optional().describe('Filtra servicos por código ou trecho da descrição (até 50 resultados)'),
  },
}, responder(({ consulta, ...a }) => {
  if (['aliquota', 'historico_aliquotas', 'regimes_especiais'].includes(consulta) && !a.servico) throw new Error('Informe servico.')
  if (consulta === 'beneficio' && !a.beneficio) throw new Error('Informe beneficio.')
  return CONSULTAS[consulta](sefin(TipoAmbiente.Producao), { ...a, competencia: a.competencia ?? formatDhEmissao(new Date()).slice(0, 10) })
}))

server.registerTool('preparar_copia', {
  description: 'Prepara a cópia de uma NFS-e já emitida e gera a prévia em PDF. NÃO emite. Mostre ao usuário o resumo, a prévia, os camposPerdidos e as notas de jaEmitidasNoMes antes de chamar emitir.',
  inputSchema: {
    chave: chaveNota.optional().describe('Chave da nota original, buscada em produção'),
    xml: z.string().optional().describe('Caminho do XML da nota original, no lugar da chave'),
    ambiente: ambienteNota,
    valor: z.number().positive().optional().describe('Novo valor do serviço em R$; omita para manter'),
    descricao: z.string().optional().describe('Nova descrição do serviço; omita para manter'),
    competencia: z.iso.date().optional().describe('AAAA-MM-DD; omita para hoje'),
  },
}, responder(async ({ chave, xml, ambiente, ...mudancas }) => {
  if (!chave === !xml) throw new Error('Informe a chave ou o caminho do XML, um dos dois.')
  const original = xml ? readFileSync(xml, 'utf8') : await baixar(sefin(TipoAmbiente.Producao), chave)
  const dps = copiarNota(original, { ambiente: AMBIENTES[ambiente], ...mudancas })
  const rascunho = dps.infDps.numeroDps
  writeFileSync(arquivo(rascunho, 'json'), JSON.stringify(dps))
  const { prestador, tomador, servico, valores, tributacao, ibsCbs, dataCompetencia } = dps.infDps
  return {
    rascunho, ambiente, dataCompetencia, prestador, tomador, servico, valores, tributacao, ibsCbs,
    camposPerdidos: camposPerdidos(original),
    jaEmitidasNoMes: await repetidas(dps.infDps),
    previa: await pdf(arquivo(rascunho, 'previa.pdf'), () => danfe.previewFromDps(dps.infDps, { format: DanfePreviewFormat.Pdf })),
  }
}))

server.registerTool('emitir', {
  description: 'Emite na SEFIN um rascunho de preparar_copia. Em produção gera nota fiscal REAL, com imposto: só chame depois de o usuário aprovar a prévia deste rascunho. Se falhar ou expirar, repita com o MESMO rascunho: não duplica a nota.',
  annotations: { destructiveHint: true, idempotentHint: true },
  inputSchema: { rascunho: z.string().regex(/^\d+$/) },
}, responder(async ({ rascunho }) => {
  const dps = JSON.parse(readFileSync(arquivo(rascunho, 'json'), 'utf8'))
  const inf = dps.infDps
  const service = sefin(inf.tipoAmbiente)
  // Se um envio anterior expirou, a nota pode existir: recupera em vez de emitir de novo.
  const jaExiste = await service.verificarDps(inf.id)
  let chave
  let xml
  if (jaExiste) {
    chave = (await service.consultarDps(inf.id)).chaveAcesso
  } else {
    if (inf.tipoAmbiente === TipoAmbiente.Producao) {
      await confirmar(`Emitir nota fiscal REAL de ${reais(inf.valores.vServico)} para ${inf.tomador?.nome ?? 'tomador não informado'}, competência ${inf.dataCompetencia}? Serviço: ${inf.servico.xDescServ}`)
    }
    inf.dataEmissao = formatDhEmissao(new Date(Date.now() - 60_000))
    const r = await enviar(service, dps)
    chave = r.chaveAcesso
    xml = r.nfse?.originalXml
    if (!chave) throw new Error(`Emissão sem chave de acesso: ${r.cStat} ${r.xMotivo}. Chame emitir de novo com o mesmo rascunho para conferir.`)
  }
  if (!chave) throw new Error('A nota deste rascunho já existe, mas a SEFIN não devolveu a chave.')
  // Daqui em diante a nota existe: nenhuma falha pode parecer erro de emissão.
  try {
    xml ??= await baixar(service, chave)
    writeFileSync(arquivo(rascunho, 'xml'), xml)
  } catch (e) {
    return { emitida: true, jaExiste, chave, aviso: `Nota emitida, mas o XML não foi salvo: ${e.message}` }
  }
  return {
    emitida: true, jaExiste, chave, xml: arquivo(rascunho, 'xml'),
    pdf: await pdf(arquivo(rascunho, 'pdf'), () => danfe.generateFromXml(xml, { chaveAcesso: chave })),
  }
}))

server.registerTool('cancelar_nota', {
  description: 'Cancela uma NFS-e na SEFIN. IRREVERSÍVEL: em produção, só chame depois de o usuário ver número, tomador e valor da nota e pedir o cancelamento dela.',
  annotations: { destructiveHint: true },
  inputSchema: {
    chave: chaveNota,
    ambiente: ambienteNota,
    motivo: z.enum(['erro_emissao', 'servico_nao_prestado', 'outros']),
    justificativa: z.string().min(15).max(255),
  },
}, responder(async ({ chave, ambiente, motivo, justificativa }) => {
  const service = sefin(AMBIENTES[ambiente])
  const doc = titular()
  if (ambiente === 'producao') {
    const n = resumir({ chaveAcesso: chave, nfse: parseNfseXml(await baixar(service, chave)) }, doc)
    await confirmar(`CANCELAR a nota fiscal ${n.numero}, de ${reais(n.valor)}, para ${n.tomador}, competência ${n.competencia}? Não dá para desfazer. Motivo: ${justificativa}`)
  }
  const r = await service.cancelar({
    chNFSe: chave, tipoEvento: TipoEvento.Cancelamento, tipoAmbiente: AMBIENTES[ambiente],
    ...(doc.length === 11 ? { cpfAutor: doc } : { cnpjAutor: doc }),
    cMotivo: { erro_emissao: 1, servico_nao_prestado: 2, outros: 9 }[motivo], xMotivo: justificativa,
  })
  return { cancelada: true, chave, cStat: r.cStat, xMotivo: r.xMotivo }
}))

await server.connect(new StdioServerTransport())
