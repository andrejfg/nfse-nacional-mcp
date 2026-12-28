// Entrevista da nota do zero, sem rede. Dados fictícios.
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDpsXml, parseNfseXml } from 'nfse-nacional'
import { entrevistar, sugerirServicos } from './entrevista.mjs'

const DOC = '12345678000195'
const CLIENTE = '11222333000181'
const SP = '3550308'
const BH = '3106200'
const endereco = { cMun: BH, cep: '30100000', xLgr: 'Rua Teste', nro: '100', xBairro: 'Centro' }
const SERVICOS = [
  { codigoTributacaoNacional: '010201', codigoTributacaoMunicipal: '001', descricao: 'Programação.', aliquota: 2.9 },
  { codigoTributacaoNacional: '010601', codigoTributacaoMunicipal: '001', descricao: 'Assessoria e consultoria em informática', aliquota: 2.9 },
  { codigoTributacaoNacional: '080201', codigoTributacaoMunicipal: '001', descricao: 'Instrução, treinamento e orientação pedagógica', aliquota: 2 },
]
const ctx = (extra = {}) => ({
  doc: DOC, notas: [], ambiente: 1, producao: 1, agora: new Date('2026-12-28T15:00:00Z'),
  servicos: async () => SERVICOS, empresa: async () => ({ nome: 'CLIENTE EXEMPLO LTDA', situacao: 'ATIVA', endereco }), cep: async (cep) => ({ cMun: BH, cep }), ...extra,
})
const campos = (r) => r.perguntas?.map((p) => p.campo)
const pergunta = (r, campo) => r.perguntas.find((p) => p.campo === campo)

const TUDO = {
  intencao: 'avulsa', tomador: '11.222.333/0001-81', descricao: 'Programação de site', valor: 1000, competencia: '2026-12-10', local_prestacao: 'belo horizonte/mg',
  municipio: 'São Paulo/SP', regime: 'me_epp', inscricao_municipal: '123', servico: '010201001', percentual_tributos: 6, iss_retido: false, retencao_federal: false,
}

/** Nota já emitida, feita da própria entrevista. */
async function historico(mudancas = {}) {
  const { dps } = await entrevistar({ ...TUDO, ...mudancas }, ctx())
  const chave = `355030822${DOC}${'0'.repeat(26)}1`
  const xml = `<NFSe><infNFSe Id="NFS${chave}"><nNFSe>7</nNFSe><emit><CNPJ>${DOC}</CNPJ></emit>${buildDpsXml(dps).replace(/<\?xml[^>]*\?>/, '')}</infNFSe></NFSe>`
  return { chaveAcesso: chave, xml, nfse: parseNfseXml(xml), cancelada: false }
}

test('primeira nota: pergunta em rodadas curtas, até montar', async () => {
  const respostas = {}
  const rodadas = []
  for (;;) {
    const r = await entrevistar(respostas, ctx())
    if (r.dps) {
      const i = r.dps.infDps
      assert.equal(i.id.slice(0, 25), `DPS${SP}2${DOC}`)
      assert.deepEqual(i.prestador, { cnpj: DOC, inscricaoMunicipal: '123', regimeTributario: { opSimpNac: 3, regApurSN: 1, regEspTrib: 0 } })
      assert.deepEqual(i.tomador, { cnpj: CLIENTE, nome: 'CLIENTE EXEMPLO LTDA', endereco })
      assert.equal(i.servico.localPrestacao.cLocPrestacao, BH)
      assert.deepEqual(i.servico.codigoServico, { cServTribNac: '010201', cServMun: '001' })
      break
    }
    rodadas.push(campos(r))
    for (const c of campos(r)) respostas[c] = TUDO[c]
  }
  assert.deepEqual(rodadas, [
    ['intencao', 'tomador'],
    ['descricao', 'valor', 'competencia', 'local_prestacao'],
    ['municipio', 'regime', 'inscricao_municipal'],
    ['servico', 'percentual_tributos', 'iss_retido', 'retencao_federal'],
  ])
})

test('com histórico: sugere cliente, valor, descrição do mês, cidade e código, sem preencher sozinho', async () => {
  const notas = [await historico()]
  let r = await entrevistar({ intencao: 'mensal' }, ctx({ notas }))
  assert.equal(pergunta(r, 'tomador').opcoes[0].valor, CLIENTE)
  r = await entrevistar({ intencao: 'mensal', tomador: CLIENTE }, ctx({ notas }))
  assert.equal(pergunta(r, 'descricao').sugestao, 'Programação de site. Referente a dezembro de 2026.')
  assert.equal(pergunta(r, 'valor').sugestao, 1000)
  assert.equal(pergunta(r, 'local_prestacao').sugestao, 'Belo Horizonte/MG')
  assert.match(r.avisos.join('\n'), /já tem nota em dezembro de 2026: nº 7[\s\S]*preparar_copia/)
  const { descricao, valor, competencia, local_prestacao } = TUDO
  r = await entrevistar({ intencao: 'mensal', tomador: CLIENTE, descricao, valor, competencia, local_prestacao }, ctx({ notas }))
  assert.deepEqual(campos(r), ['servico', 'percentual_tributos', 'iss_retido', 'retencao_federal'])
  assert.equal(pergunta(r, 'servico').sugestao, '010201001')
  assert.equal(pergunta(r, 'percentual_tributos').sugestao, 6)
})

test('correção: exige nota válida e só vincula a substituição em produção', async () => {
  const nota = await historico()
  const r = { ...TUDO, intencao: 'corrigir', nota_substituida: nota.chaveAcesso, motivo_substituicao: 'outros', justificativa: 'Cidade do serviço errada' }
  assert.deepEqual((await entrevistar(r, ctx({ notas: [nota] }))).dps.infDps.substituicao, { chSubstda: nota.chaveAcesso, cMotivo: '99', xMotivo: 'Cidade do serviço errada' })
  const teste = await entrevistar(r, ctx({ notas: [nota], ambiente: 2 }))
  assert.equal(teste.dps.infDps.substituicao, undefined)
  assert.match(teste.avisos.join(), /sem o vínculo/)
  assert.deepEqual(campos(await entrevistar(r, ctx({ notas: [{ ...nota, cancelada: true }] }))), ['nota_substituida'])
})

test('avisa valor fora do habitual, mês encerrado e CNPJ irregular', async () => {
  const notas = [await historico()]
  const { avisos } = await entrevistar({ ...TUDO, valor: 10000, competencia: '2026-11-10' }, ctx({ notas, empresa: async () => ({ situacao: 'BAIXADA' }) }))
  assert.match(avisos.join('\n'), /BAIXADA[\s\S]*mês já encerrado[\s\S]*foge do habitual/)
})

test('pergunta de novo o que veio errado, em vez de seguir', async () => {
  assert.deepEqual(campos(await entrevistar({ ...TUDO, tomador: '11222333000182' }, ctx())), ['tomador'])
  assert.deepEqual(campos(await entrevistar({ ...TUDO, competencia: '2027-01-10' }, ctx())), ['competencia'])
  assert.deepEqual(campos(await entrevistar({ ...TUDO, local_prestacao: 'Belo Horizonte' }, ctx())), ['local_prestacao'])
  assert.deepEqual(campos(await entrevistar({ ...TUDO, servico: '999999001' }, ctx())), ['servico'])
  assert.deepEqual(campos(await entrevistar({ ...TUDO, iss_retido: true }, ctx())), ['aliquota_iss'])
})

test('pessoa física: pede nome e endereço que a Receita não informa', async () => {
  const cpf = { ...TUDO, tomador: '123.456.789-09' }
  assert.deepEqual(campos(await entrevistar(cpf, ctx())), ['tomador_cep', 'tomador_numero', 'tomador_nome'])
  const r = { ...cpf, tomador_cep: '30100-000', tomador_numero: '5', tomador_nome: 'Pessoa Exemplo' }
  assert.deepEqual(campos(await entrevistar(r, ctx())), ['tomador_logradouro', 'tomador_bairro'])
  const { dps } = await entrevistar({ ...r, tomador_logradouro: 'Rua A', tomador_bairro: 'Centro' }, ctx())
  assert.equal(dps.infDps.tomador.cpf, '12345678909')
})

test('ISS retido leva a alíquota; MEI não leva percentual do Simples', async () => {
  const { dps } = await entrevistar({ ...TUDO, iss_retido: true, aliquota_iss: 2.9 }, ctx())
  assert.match(buildDpsXml(dps), /<tpRetISSQN>2<\/tpRetISSQN><pAliq>2\.90<\/pAliq>/)
  const { percentual_tributos: _, ...mei } = { ...TUDO, regime: 'mei' }
  assert.match(buildDpsXml((await entrevistar(mei, ctx())).dps), /<indTotTrib>0<\/indTotTrib>/)
})

test('recusa o que não sabe montar', async () => {
  for (const r of [{ intencao: 'exterior' }, { ...TUDO, regime: 'outro' }, { ...TUDO, retencao_federal: true }]) await assert.rejects(entrevistar(r, ctx()), /por enquanto|ainda não/)
})

test('município fora do ar não trava: segue com aviso', async () => {
  const r = await entrevistar(TUDO, ctx({ servicos: async () => { throw new Error('fora do ar') } }))
  assert.ok(r.dps)
  assert.match(r.avisos.join(), /fora do ar/)
})

test('sugere o serviço pelo texto, ignorando acento e flexão', () => {
  assert.equal(sugerirServicos(SERVICOS, 'treinamentos para a equipe')[0].codigoTributacaoNacional, '080201')
  assert.deepEqual(sugerirServicos(SERVICOS, 'serviço mensal'), [])
})
