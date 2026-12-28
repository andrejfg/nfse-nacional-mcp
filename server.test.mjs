// Confere o servidor pelo protocolo MCP, com uma SEFIN simulada: nenhuma chamada sai da máquina.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import forge from 'node-forge'

const aqui = (f) => fileURLToPath(new URL(f, import.meta.url))
const pasta = mkdtempSync(join(tmpdir(), 'nfse-mcp-'))
const registro = join(pasta, 'chamadas.log')
const chamadas = () => readFileSync(registro, 'utf8').split('\n').filter(Boolean)
const emissoes = () => chamadas().filter((c) => c === 'POST /v2/nfse' || c === 'POST /sefinNacional/nfse')
const clientes = []

before(() => {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.validity.notAfter = new Date(Date.now() + 86_400_000)
  cert.setSubject([{ name: 'commonName', value: 'EMPRESA EXEMPLO LTDA:12345678000195' }])
  cert.setIssuer(cert.subject.attributes)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], 'senha', { algorithm: '3des' })
  writeFileSync(join(pasta, 'cert.pfx'), Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary'))
  writeFileSync(join(pasta, 'senha'), 'senha\n')
})
beforeEach(() => writeFileSync(registro, ''))
after(() => Promise.all(clientes.map((c) => c.close())))

/** `resposta`: accept, decline ou undefined (cliente sem elicitation). */
async function conectar(resposta, env = {}) {
  const client = new Client({ name: 'teste', version: '1' }, { capabilities: resposta ? { elicitation: {} } : {} })
  const perguntas = []
  if (resposta) client.setRequestHandler(ElicitRequestSchema, (r) => { perguntas.push(r.params.message); return { action: resposta, content: {} } })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', aqui('./sefin-simulada.mjs'), aqui('./server.mjs')],
    env: { PATH: process.env.PATH, HOME: pasta, REGISTRO: registro, NFSE_PASTA: pasta, NFSE_CERTIFICADO: join(pasta, 'cert.pfx'), NFSE_SENHA_ARQUIVO: join(pasta, 'senha'), PUPPETEER_EXECUTABLE_PATH: '/nao/existe', ...env },
  }))
  clientes.push(client)
  const chamar = async (name, args) => {
    const r = await client.callTool({ name, arguments: args })
    return r.isError ? { erro: r.content[0].text } : JSON.parse(r.content[0].text)
  }
  return { chamar, perguntas }
}
const xml = aqui('./fixtures/eventoExterior.xml')
const preparar = async (c, ambiente) => (await c.chamar('preparar_copia', { xml, ambiente })).rascunho

test('produção só emite depois do aceite, e repetir o rascunho não duplica', async () => {
  const c = await conectar('accept')
  const rascunho = await preparar(c, 'producao')
  assert.deepEqual(emissoes(), [])
  assert.equal((await c.chamar('emitir', { rascunho })).emitida, true)
  assert.match(c.perguntas[0], /REAL de R\$\s1\.000,00/)
  assert.equal((await c.chamar('emitir', { rascunho })).jaExiste, true)
  assert.equal(emissoes().length, 1)
  assert.equal(c.perguntas.length, 1)
})

test('recusa ou cliente sem confirmação: nada é emitido nem cancelado', async () => {
  for (const resposta of ['decline', undefined]) {
    const c = await conectar(resposta)
    assert.match((await c.chamar('emitir', { rascunho: await preparar(c, 'producao') })).erro, /Nada foi enviado/)
    const r = await c.chamar('cancelar_nota', { chave: `310620022${'0'.repeat(41)}`, ambiente: 'producao', motivo: 'outros', justificativa: 'Justificativa de teste' })
    assert.match(r.erro, /Nada foi enviado/)
  }
  assert.deepEqual(chamadas().filter((l) => l.startsWith('POST')), [])
})

test('homologação não pergunta e contorna a inscrição municipal ausente (E0120)', async () => {
  const c = await conectar('decline', { SIMULAR_E0120: '1' })
  assert.equal((await c.chamar('emitir', { rascunho: await preparar(c, 'homologacao') })).emitida, true)
  assert.equal(c.perguntas.length, 0)
  assert.equal(emissoes().length, 2)
})

test('documento ilegível vira aviso, na lista e na preparação', async () => {
  const c = await conectar('accept', { SIMULAR_ILEGIVEL: '1' })
  const lista = await c.chamar('listar_notas', { papel: 'todas' })
  assert.equal(lista.quantidade, 1)
  assert.match(lista.aviso, /1 documento\(s\) ilegível/)
  assert.match((await c.chamar('preparar_nota', {})).avisos.join(), /ilegível/)
  assert.match((await c.chamar('preparar_copia', { xml, ambiente: 'homologacao' })).jaEmitidasNoMes.aviso, /ilegível/)
})

test('sem certificado configurado, explica o que falta', async () => {
  const c = await conectar('accept', { NFSE_CERTIFICADO: '' })
  assert.match((await c.chamar('listar_notas', {})).erro, /NFSE_CERTIFICADO/)
})

test('os arquivos gravados só podem ser lidos pelo dono', { skip: process.platform === 'win32' }, async () => {
  const { statSync } = await import('node:fs')
  const rascunhos = readdirSync(pasta).filter((f) => /^\d+\.json$/.test(f))
  assert.ok(rascunhos.length)
  for (const f of rascunhos) assert.equal(statSync(join(pasta, f)).mode & 0o077, 0)
})
