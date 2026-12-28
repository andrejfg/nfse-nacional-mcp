// Monta a DPS de uma nota nova a partir de uma NFS-e já emitida.
import { formatDhEmissao, generateNumDps, parseDpsData, validateDps } from 'nfse-nacional'

/** Valores em reais que dependem do valor do serviço. */
function valoresPresos(v, nome = '') {
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, f]) => valoresPresos(f, k))
  return typeof v === 'number' && v !== 0 && nome !== 'vServico' && /^(v[A-Z]|valor|baseCalculo)/.test(nome) ? [`${nome}=${v}`] : []
}

export function copiarNota(xml, { ambiente, valor, descricao, competencia, agora = new Date() }) {
  const dps = parseDpsData(xml)
  const inf = dps.infDps
  if (valor !== undefined && valor !== inf.valores.vServico) {
    // shortcut: não recalcula valores que dependem do total; implementar quando uma nota real precisar.
    const presos = valoresPresos([inf.valores, inf.tributacao, inf.servico])
    if (presos.length) throw new Error(`Não dá para mudar só o valor: a nota tem valores que dependem dele (${presos.join(', ')}).`)
    inf.valores.vServico = valor
  }
  if (descricao) inf.servico.xDescServ = descricao
  // Um minuto a menos: a SEFIN recusa emissão com hora à frente do relógio dela.
  inf.dataEmissao = formatDhEmissao(new Date(agora - 60_000))
  inf.dataCompetencia = competencia ?? inf.dataEmissao.slice(0, 10)
  inf.tipoAmbiente = ambiente
  inf.serie = '001'
  inf.numeroDps = generateNumDps()
  // Id = DPS + município(7) + tipo(1) + inscrição(14) + série(5) + número(15): só os dois últimos mudam.
  inf.id = inf.id.slice(0, 25) + inf.serie.padStart(5, '0') + inf.numeroDps.padStart(15, '0')
  inf.versaoAplicativo = 'nfse-mcp'
  // A cópia é uma nota nova: não pode substituir de novo a nota que a original substituiu.
  delete inf.substituicao
  delete inf.chaveNfseRejeitada
  const { isValid, errors } = validateDps(dps)
  if (!isValid) throw new Error(`A cópia não passa na validação:\n${errors.join('\n')}`)
  return dps
}

/** Resumo de uma nota de `listarNotas`. `doc` é o CNPJ ou CPF do titular. */
export function resumir(n, doc) {
  const inf = n.nfse?.infNFSe
  const dps = inf?.DPS?.infDPS
  const emitente = inf?.emit?.CNPJ || inf?.emit?.CPF
  return {
    chave: n.chaveAcesso, numero: inf?.nNFSe, competencia: dps?.dCompet, valor: dps?.valores?.vServ,
    papel: emitente === doc ? 'emitida' : 'recebida', cancelada: n.cancelada,
    emitente: inf?.emit?.xNome, tomador: dps?.toma?.xNome, docTomador: dps?.toma?.CNPJ || dps?.toma?.CPF, descricao: dps?.serv?.xDescServ,
  }
}
