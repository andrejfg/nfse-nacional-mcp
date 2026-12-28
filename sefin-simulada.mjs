// Só para os testes (node --import): troca https.request por uma SEFIN em memória.
import { appendFileSync, readFileSync } from 'node:fs'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'

const CHAVE = `310620022${'0'.repeat(41)}`
const dps = readFileSync(new URL('./fixtures/eventoExterior.xml', import.meta.url), 'utf8').replace(/<\?xml[^>]*\?>/, '')
const nota = gzipSync(`<NFSe><infNFSe Id="NFS${CHAVE}"><nNFSe>1</nNFSe><cStat>100</cStat>${dps}</infNFSe></NFSe>`).toString('base64')
const emitidas = new Set()
let ultima
let recusar = process.env.SIMULAR_E0120 === '1'

function responder(metodo, path) {
  if (process.env.SIMULAR_ILEGIVEL === '1' && path.includes('/DFe/0')) {
    return [200, { LoteDFe: [{ NSU: 1, ChaveAcesso: CHAVE, TipoDocumento: 'NFSE', ArquivoXml: nota }, { NSU: 2, ChaveAcesso: CHAVE, TipoDocumento: 'EVENTO', ArquivoXml: 'bGl4bw==' }] }]
  }
  if (path.includes('/contribuintes/')) return [404, { StatusProcessamento: 'NENHUM_DOCUMENTO_LOCALIZADO', LoteDFe: [] }]
  if (path.includes('/dps/')) {
    ultima = path.split('/').pop()
    return emitidas.has(ultima) ? [200, { chaveAcesso: CHAVE }] : [404, {}]
  }
  if (metodo === 'POST' && path.endsWith('/nfse')) {
    if (recusar) { recusar = false; return [400, { erros: [{ Codigo: 'E0120' }] }] }
    emitidas.add(ultima)
    return [201, { chaveAcesso: CHAVE, nfseXmlGZipB64: nota }]
  }
  return [200, { chaveAcesso: CHAVE, nfseXmlGZipB64: nota }]
}

https.request = (opts, cb) => ({
  on() {},
  write() {},
  end() {
    appendFileSync(process.env.REGISTRO, `${opts.method} ${opts.path}\n`)
    const [status, corpo] = responder(opts.method, opts.path)
    const res = Readable.from([Buffer.from(JSON.stringify(corpo))])
    res.statusCode = status
    cb(res)
  },
})
syncBuiltinESMExports()
