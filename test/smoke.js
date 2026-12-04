/* Tests hors ligne du site : npm test (socket WhatsApp simulé, aucun réseau réel). */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PairingPool, MemoryKV } from '../src/pool.js'
import { createSiteServer } from '../src/server.js'
import { encodeSession, decodeSession, hasValidSession } from '../src/session.js'
import { Stats } from '../src/stats.js'
import { initAuthCreds } from '../src/whatsapp/baileys.js'

let passed = 0, failed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('OK ' + name) }
  catch (err) { failed++; console.error('FAIL ' + name + ' :: ' + (err?.message || err)) }
}
const silentLog = { info() {}, warn() {}, error() {}, debug() {} }
const cfg = { pairTtlMs: 240000, sessionTtlMs: 600000, socketGraceMs: 60000, memoryGuardMb: 0, adminPassword: 'admin-test', repoUrl: 'https://github.com/Chevalier577pro/WhatsApp-ai-bot', botName: 'Nova', prefix: '.' }
const sockets = []
function fakeSocket(opts) {
  const ev = new EventEmitter()
  const creds = opts.auth.creds
  const sock = {
    ev, user: null, authState: { creds },
    requestPairingCode: async () => 'ABCD1234',
    end() {}, ws: { close() {} },
    simulateOpen() {
      creds.registered = true
      creds.me = { id: '33612345678:1@s.whatsapp.net', name: 'Test' }
      sock.user = { id: creds.me.id, name: 'Test' }
      ev.emit('creds.update', {})
      ev.emit('connection.update', { connection: 'open', isNewLogin: true })
    },
    simulateClose(code) { ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: code } } } }) },
  }
  sockets.push(sock)
  setTimeout(() => ev.emit('connection.update', { qr: 'qr-factice' }), 10)
  return sock
}
const newPool = () => { const p = new PairingPool({ log: silentLog, config: cfg, createSocket: fakeSocket }); p.version = [2, 3000, 0]; return p }

await test('MemoryKV', () => {
  const kv = new MemoryKV()
  kv.set('a:1', 1); kv.set('a:2', 2); kv.set('b', 3)
  assert.equal(kv.get('a:1'), 1)
  assert.deepEqual(kv.keys('a:').sort(), ['a:1', 'a:2'])
  kv.deletePrefix('a:'); assert.equal(kv.get('a:1'), undefined)
  kv.wipe(); assert.equal(kv.keys().length, 0)
})
await test('SESSION_ID encode/decode', () => {
  const creds = initAuthCreds()
  creds.registered = true
  creds.me = { id: '33612345678:1@s.whatsapp.net' }
  const sid = encodeSession(creds)
  assert.ok(sid.startsWith('WAI~'))
  const back = decodeSession(sid)
  assert.ok(hasValidSession(back))
  assert.equal(back.me.id, creds.me.id)
  assert.ok(Buffer.isBuffer(back.noiseKey.private))
})
await test('Stats', () => {
  const st = new Stats(new MemoryKV())
  st.record({ type: 'started', phone: 'x', ip: '1.2.3.4', at: Date.now() })
  st.record({ type: 'connected', phone: 'x', ip: '1.2.3.4', at: Date.now() })
  st.record({ type: 'inconnu' })
  assert.equal(st.totals().started, 1)
  assert.equal(st.totals().connected, 1)
  assert.equal(st.days().length, 1)
  assert.equal(st.events()[0].type, 'connected')
})
await test('Pool : code -> SESSION_ID -> effacement', async () => {
  const pool = newPool()
  const events = []
  pool.on('event', (e) => events.push(e.type))
  const s = await pool.start({ phone: '33612345678', ip: '9.9.9.9' })
  assert.equal(s.status, 'waiting_pair')
  assert.equal(s.code, 'ABCD-1234')
  assert.equal(pool.statusFor(s.id, 'mauvais'), null)
  sockets.at(-1).simulateOpen()
  const done = pool.statusFor(s.id, s.token)
  assert.equal(done.status, 'connected')
  assert.ok(done.sessionId.startsWith('WAI~'))
  assert.ok(hasValidSession(decodeSession(done.sessionId)))
  assert.ok(done.me.number.includes('\u2022'))
  assert.equal(pool.cancel(s.id, s.token), true)
  assert.equal(pool.statusFor(s.id, s.token), null)
  assert.deepEqual(events, ['started', 'connected', 'canceled'])
  pool.stop()
})
await test('Pool : appairage -> 515 restartRequired -> reconnexion avec les mêmes creds', async () => {
  for (const phone of ['33612345678', null]) {
    const pool = newPool()
    const s = await pool.start({ phone, ip: '7.7.7.7' })
    const first = sockets.at(-1)
    const credsBefore = first.authState.creds
    first.ev.emit('connection.update', { isNewLogin: true, qr: undefined })
    assert.equal(pool.statusFor(s.id, s.token).status, 'linking')
    first.simulateClose(515) // WhatsApp coupe après "pair-success"
    assert.notEqual(pool.statusFor(s.id, s.token).status, 'failed')
    await new Promise((r) => setTimeout(r, 900))
    const second = sockets.at(-1)
    assert.notEqual(second, first, 'un nouveau socket doit être créé')
    assert.equal(second.authState.creds, credsBefore, 'mêmes identifiants réutilisés')
    // l'ancien socket ne doit plus rien pouvoir changer
    first.simulateClose(515)
    second.simulateOpen()
    const done = pool.statusFor(s.id, s.token)
    assert.equal(done.status, 'connected')
    assert.ok(hasValidSession(decodeSession(done.sessionId)))
    pool.stop()
  }
})
await test('Pool : refus WhatsApp (401) pendant la liaison = échec', async () => {
  const pool = newPool()
  const s = await pool.start({ phone: '33612345678', ip: '7.7.7.8' })
  sockets.at(-1).ev.emit('connection.update', { isNewLogin: true })
  sockets.at(-1).simulateClose(401)
  assert.equal(pool.statusFor(s.id, s.token).status, 'failed')
  pool.stop()
})
await test('Pool : QR, echec, kill, expiration', async () => {
  const pool = newPool()
  const q = await pool.start({ phone: null, ip: '8.8.8.8' })
  assert.equal(q.status, 'waiting_qr')
  assert.ok(q.qr.startsWith('data:image/png'))
  sockets.at(-1).simulateOpen()
  assert.equal(pool.statusFor(q.id, q.token).status, 'connected')
  assert.equal(pool.kill(q.id), true)
  const f = await pool.start({ phone: '33600000000', ip: '8.8.4.4' })
  sockets.at(-1).simulateClose(401)
  assert.equal(pool.statusFor(f.id, f.token).status, 'failed')
  const e = await pool.start({ phone: '33611111111', ip: '8.8.4.4' })
  e.expiresAt = Date.now() - 1
  pool.sweep()
  assert.equal(pool.sessions.has(e.id), false)
  pool.stop()
})
await test('HTTP : visiteur + admin + blacklist', async () => {
  const pool = newPool()
  const kv = new MemoryKV()
  const server = createSiteServer({ pool, kv, config: cfg, log: silentLog })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = 'http://127.0.0.1:' + server.address().port
  const j = async (path, opts = {}) => {
    const res = await fetch(base + path, { method: opts.method || 'GET', headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined })
    return { status: res.status, data: await res.json().catch(() => ({})), headers: res.headers }
  }
  try {
    assert.equal((await j('/health')).status, 200)
    const home = await fetch(base + '/')
    assert.equal(home.status, 200)
    assert.ok((await home.text()).includes('SESSION_ID'))
    assert.equal((await fetch(base + '/admin')).status, 200)
    assert.ok((await j('/api/commands')).data.commands.length >= 30)
    const pair = await j('/api/pair', { method: 'POST', body: { phone: '33612345678' } })
    assert.equal(pair.status, 200)
    assert.equal(pair.data.code, 'ABCD-1234')
    const { id, token } = pair.data
    assert.equal((await j('/api/session/' + id)).status, 404)
    assert.equal((await j('/api/session/' + id, { headers: { 'x-pair-token': token } })).data.status, 'waiting_pair')
    sockets.at(-1).simulateOpen()
    const done = await j('/api/session/' + id, { headers: { 'x-pair-token': token } })
    assert.equal(done.data.status, 'connected')
    assert.ok(done.data.sessionId.startsWith('WAI~'))
    assert.equal((await j('/api/admin/overview')).status, 401)
    assert.equal((await j('/api/admin/login', { method: 'POST', body: { password: 'faux' } })).status, 401)
    assert.equal((await j('/api/admin/login', { method: 'POST', body: { password: 'admin-test' } })).data.ok, true)
    const ov = await j('/api/admin/overview', { headers: { 'x-admin-password': 'admin-test' } })
    assert.equal(ov.data.totals.connected, 1)
    assert.equal(ov.data.active.length, 1)
    assert.ok(ov.data.active[0].phone.includes('\u2022'))
    await j('/api/admin/blacklist', { method: 'POST', headers: { 'x-admin-password': 'admin-test' }, body: { action: 'add', type: 'phone', value: '33612345678' } })
    assert.equal((await j('/api/pair', { method: 'POST', body: { phone: '33612345678' } })).status, 403)
    await j('/api/admin/blacklist', { method: 'POST', headers: { 'x-admin-password': 'admin-test' }, body: { action: 'remove', type: 'phone', value: '33612345678' } })
    assert.equal((await j('/api/admin/kill', { method: 'POST', headers: { 'x-admin-password': 'admin-test' }, body: { id } })).data.ok, true)
    assert.equal((await j('/api/session/' + id, { headers: { 'x-pair-token': token } })).status, 404)
    const p2 = await j('/api/pair', { method: 'POST', body: { phone: '33699999999' } })
    assert.equal((await j('/api/session/' + p2.data.id + '/cancel', { method: 'POST', headers: { 'x-pair-token': p2.data.token } })).data.ok, true)
    assert.equal((await j('/api/session/' + p2.data.id, { headers: { 'x-pair-token': p2.data.token } })).status, 404)
  } finally {
    server.closeAllConnections?.()
    server.close()
    pool.stop()
    await kv.close()
  }
})
console.log(passed + ' tests reussis, ' + failed + ' echecs')
process.exit(failed ? 1 : 0)
