// fixtures/*.xml: DPS sintéticas do nfse-nacional que, juntas, usam todos os elementos do XSD v1.02.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { buildDpsXml, camposPerdidos, parseDpsData as xmlParaDps } from 'nfse-nacional'
import { copiarNota } from './nota.mjs'

const dir = new URL('./fixtures/', import.meta.url)
const ler = (f) => readFileSync(new URL(f, dir), 'utf8')
const ambiente = 2

for (const f of readdirSync(dir)) {
  test(`${f}: a conversão não perde nem altera nada`, () => {
    assert.equal(buildDpsXml(xmlParaDps(ler(f))), ler(f))
    assert.deepEqual(camposPerdidos(ler(f)), [])
  })
}

test('a cópia só troca identificação, datas e o vínculo de substituição', () => {
  const agora = new Date('2026-12-29T01:30:00Z') // ainda dia 28 em Brasília
  const { infDps: nova } = copiarNota(ler('construcao.xml'), { ambiente: 1, agora })
  const { infDps: velha } = xmlParaDps(ler('construcao.xml'))
  assert.equal(nova.dataCompetencia, '2026-12-28')
  assert.equal(nova.dataEmissao, '2026-12-28T22:29:00-03:00')
  assert.equal(nova.tipoAmbiente, 1)
  assert.match(nova.id, /^DPS\d{42}$/)
  assert.notEqual(nova.id, velha.id)
  assert.equal(nova.id.slice(0, 25), velha.id.slice(0, 25))
  assert.equal(nova.substituicao, undefined)
  for (const k of ['prestador', 'tomador', 'servico', 'valores', 'tributacao', 'ibsCbs']) assert.deepEqual(nova[k], velha[k])
})

test('muda o valor quando nada depende dele e recusa quando depende', () => {
  assert.equal(copiarNota(ler('eventoExterior.xml'), { ambiente, valor: 1500.5 }).infDps.valores.vServico, 1500.5)
  assert.throws(() => copiarNota(ler('construcao.xml'), { ambiente, valor: 1500 }), /valorRetidoIrrf=15/)
})

test('decodifica acentos e quebras de linha escritos como entidade', () => {
  const xml = ler('eventoExterior.xml').replace('Evento de teste', 'Linha 1&#13;&#10;caf&#xE9; &amp; cia')
  assert.equal(xmlParaDps(xml).infDps.servico.xDescServ, 'Linha 1\r\ncafé & cia')
  copiarNota(xml, { ambiente }) // passa na validação
})

test('avisa o campo que não existe mais no layout', () => {
  const xml = ler('exportacao.xml').replace('<vFatura>', '<vServMoeda>200.00</vServMoeda><vFatura>')
  assert.deepEqual(camposPerdidos(xml), ['vServMoeda=200'])
})
