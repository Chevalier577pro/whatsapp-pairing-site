import http from 'node:http'
import crypto from 'node:crypto'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { normalizePhone, maskNumber } from './utils/phone.js'
import { verifyTurnstile } from './turnstile.js'
import { Stats } from './stats.js'
import { createOwnerBotProbe } from './ownerBot.js'
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web', 'public')
const ASSETS_DIR = path.join(PUBLIC_DIR, 'assets')
const ASSET_TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8' }
const MAX_BODY = 64 * 1024
const CSP_SITE = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'"
const CSP_ADMIN = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"
const digest = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest()
const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b))
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status } }
function clientIp(req) {
  const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  return f || req.socket?.remoteAddress || '?'
}
async function readJson(req) {
  const chunks = []; let size = 0
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, 'Requête trop volumineuse.'); chunks.push(c) }
  if (!chunks.length) return {}
  try { const d = JSON.parse(Buffer.concat(chunks).toString('utf8')); return d && typeof d === 'object' ? d : {} }
  catch { throw new HttpError(400, 'JSON invalide.') }
}
function send(res, status, body, headers = {}) {
  const isText = typeof body === 'string'
  res.writeHead(status, { 'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...headers })
  res.end(isText ? body : JSON.stringify(body))
}
async function sendAsset(res, rawName, head) {
  let name = ''; try { name = decodeURIComponent(rawName) } catch {}
  const type = ASSET_TYPES[path.extname(name).toLowerCase()]
  if (!type || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) return send(res, 404, { error: 'Page introuvable.' })
  let body
  try { body = await readFile(path.join(ASSETS_DIR, name)) } catch { return send(res, 404, { error: 'Page introuvable.' }) }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' })
  res.end(head ? undefined : body)
}
/** Site PUBLIC multi-visiteurs (illimité) + /admin privé. Sessions en RAM uniquement. */
export function createSiteServer({ pool, kv, config, log }) {
  const stats = new Stats(kv)
  const ownerBot = createOwnerBotProbe({ mongoUri: config.mongoUri, dbName: config.ownerBotDb, log })
  const captchaEnabled = Boolean(config.turnstileSiteKey && config.turnstileSecret)
  const logs = []
  const note = (level, msg) => { logs.push({ at: Date.now(), level, msg }); if (logs.length > 150) logs.shift() }
  pool.on('event', (ev) => { stats.record(ev); note(ev.type === 'failed' ? 'warn' : 'info', ev.type + ' · ' + (ev.phone || 'QR') + ' · ' + ev.ip) })
  // ── Anti force brute renforcé : par IP (exponentiel) + verrou global + journal ──
  const ipHits = new Map()
  let globalFails = []
  let globalLockUntil = 0
  const securityEvents = []
  const secNote = (type, ip, detail) => {
    securityEvents.push({ at: Date.now(), type, ip, detail: detail || '' })
    if (securityEvents.length > 100) securityEvents.shift()
    note('warn', 'sécurité · ' + type + ' · ' + ip + (detail ? ' · ' + detail : ''))
  }
  function ipOf(req) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    const ip = fwd || req.socket?.remoteAddress || '?'
    return /^[0-9a-fA-F:.]+$/.test(ip) ? ip : (req.socket?.remoteAddress || '?')
  }
  function checkLock(ip) {
    const now = Date.now()
    if (globalLockUntil > now) throw new HttpError(429, 'Trop de tentatives sur le site. Réessaie dans ' + Math.ceil((globalLockUntil - now) / 60000) + ' min.')
    const h = ipHits.get(ip)
    if (h && h.lockUntil > now) throw new HttpError(429, 'Trop de tentatives. Réessaie dans ' + Math.ceil((h.lockUntil - now) / 60000) + ' min.')
  }
  function recordFail(ip, why) {
    const now = Date.now()
    const h = ipHits.get(ip) || { count: 0, lockUntil: 0 }
    h.count++
    if (h.count >= 5) h.lockUntil = now + Math.min(60 * 60_000, 60_000 * 2 ** (h.count - 5))
    ipHits.set(ip, h)
    if (ipHits.size > 2000) ipHits.delete(ipHits.keys().next().value)
    globalFails = globalFails.filter((t) => now - t < 10 * 60_000)
    globalFails.push(now)
    if (globalFails.length >= 25) { globalLockUntil = now + 15 * 60_000; secNote('verrou-global', ip, '25 échecs en 10 min') }
    secNote('echec-login', ip, why || '')
  }
  function recordSuccess(ip) { ipHits.delete(ip); globalFails = []; globalLockUntil = 0 }
  function isAdmin(req) {
    if (!config.adminPassword) return false
    let given = String(req.headers['x-admin-password'] || '')
    if (!given) return false
    try { given = decodeURIComponent(given) } catch {}
    const ip = ipOf(req); checkLock(ip)
    if (safeEqual(given, config.adminPassword)) return true
    recordFail(ip, 'entête'); return false
  }
  function requireAdmin(req) {
    if (!config.adminPassword) throw new HttpError(403, 'ADMIN_PASSWORD non défini : page admin désactivée.')
    if (!isAdmin(req)) throw new HttpError(401, 'Mot de passe incorrect.')
  }
  const blacklist = () => ({ ips: [], phones: [], ...kv.get('admin:blacklist', {}) })
  function checkBlacklist(ip, phone) {
    const b = blacklist()
    if (b.ips.includes(ip)) throw new HttpError(403, 'Accès refusé.')
    if (phone && b.phones.includes(phone)) throw new HttpError(403, 'Ce numéro est bloqué sur ce site.')
  }
  function checkMemory() {
    if (!config.memoryGuardMb) return
    if (process.memoryUsage().rss / 1024 / 1024 > config.memoryGuardMb) throw new HttpError(503, 'Serveur momentanément saturé. Réessaie dans une minute (les sessions se libèrent toutes seules).')
  }
  async function checkCaptcha(token, ip) {
    if (!captchaEnabled) {
      if (config.captchaRequired) throw new HttpError(503, 'Captcha non configuré côté serveur (TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY).')
      return
    }
    const res = await verifyTurnstile({ secret: config.turnstileSecret, token, ip })
    if (!res.success) { log.warn({ codes: res.codes }, 'captcha refusé'); throw new HttpError(400, 'Captcha invalide ou expiré : recoche la case et réessaie.') }
  }
  const publicConfig = { captchaEnabled, turnstileSiteKey: config.turnstileSiteKey || null, repoUrl: config.repoUrl, botName: config.botName, prefix: config.prefix, pairTtlMs: config.pairTtlMs, sessionTtlMs: config.sessionTtlMs }
  let catalog = { prefix: config.prefix, categories: [], commands: [] }
  readFile(path.join(ASSETS_DIR, 'catalog.json'), 'utf8').then((t) => { catalog = JSON.parse(t) }).catch(() => log.warn('catalog.json manquant'))
  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost')
    const route = req.method + ' ' + url.pathname
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/assets/')) return sendAsset(res, url.pathname.slice(8), req.method === 'HEAD')
    switch (route) {
      case 'GET /':
      case 'GET /index.html':
        return send(res, 200, await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8'), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP_SITE })
      case 'GET /admin':
      case 'GET /admin/':
        return send(res, 200, await readFile(path.join(PUBLIC_DIR, 'admin.html'), 'utf8'), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP_ADMIN })
      case 'GET /health':
      case 'HEAD /health':
        return send(res, 200, { ok: true, uptime: Math.round(process.uptime()), active: pool.active })
      case 'GET /favicon.ico': res.writeHead(204); return res.end()
      case 'GET /api/config': return send(res, 200, publicConfig)
      case 'GET /api/status': return send(res, 200, { ok: true, active: pool.active, live: pool.sessions.size, uptime: Math.round(process.uptime()) })
      case 'GET /api/commands': return send(res, 200, catalog)
      case 'POST /api/pair': {
        const ip = clientIp(req)
        const { phone, captcha } = await readJson(req)
        if (!phone) throw new HttpError(400, 'Indique ton numéro WhatsApp.')
        const normalized = normalizePhone(phone)
        checkBlacklist(ip, normalized); checkMemory(); await checkCaptcha(captcha, ip)
        const s = await pool.start({ phone: normalized, ip })
        note('info', 'code demandé · ' + maskNumber(normalized) + ' · ' + ip)
        return send(res, 200, { id: s.id, token: s.token, code: s.code, expiresAt: s.codeExpiresAt || s.expiresAt })
      }
      case 'POST /api/qr': {
        const ip = clientIp(req)
        const { captcha } = await readJson(req)
        checkBlacklist(ip, null); checkMemory(); await checkCaptcha(captcha, ip)
        const s = await pool.start({ phone: null, ip })
        note('info', 'QR demandé · ' + ip)
        return send(res, 200, { id: s.id, token: s.token, qr: s.qr, expiresAt: s.expiresAt })
      }
      case 'POST /api/admin/login': {
        if (!config.adminPassword) return send(res, 200, { ok: false, disabled: true })
        const ip = ipOf(req)
        checkLock(ip)
        const { password, captcha } = await readJson(req)
        if (captchaEnabled) {
          const v = await verifyTurnstile({ secret: config.turnstileSecret, token: captcha, ip })
          if (!v.success) { recordFail(ip, 'captcha'); throw new HttpError(400, 'Captcha invalide : recoche la case et réessaie.') }
        }
        if (!password || !safeEqual(password, config.adminPassword)) {
          await new Promise((r) => setTimeout(r, 700))
          recordFail(ip, 'mot de passe')
          throw new HttpError(401, 'Mot de passe incorrect.')
        }
        recordSuccess(ip)
        return send(res, 200, { ok: true })
      }
      case 'GET /api/admin/bot': {
        requireAdmin(req)
        // 1) Signal de vie écrit par le bot dans MongoDB (GitHub Actions : le bot n'a pas d'URL publique)
        const hb = await ownerBot.read()
        if (hb) return send(res, 200, { configured: true, source: 'mongodb', reachable: hb.fresh, status: hb.status, uptime: hb.uptime, connected: hb.fresh && hb.status === 'connected', runUrl: hb.runUrl, lastSeen: hb.at })
        // 2) Sinon : sonde HTTP /health si OWNER_BOT_URL est défini
        if (!config.ownerBotUrl) return send(res, 200, { configured: false, mongo: ownerBot.enabled })
        try {
          const r = await fetch(config.ownerBotUrl.replace(/\/+$/, '') + '/health', { signal: AbortSignal.timeout(8000) })
          const d = await r.json().catch(() => ({}))
          return send(res, 200, { configured: true, source: 'http', reachable: r.ok, status: d.status || null, uptime: d.uptime ?? null, connected: d.status === 'connected' })
        } catch {
          return send(res, 200, { configured: true, source: 'http', reachable: false, status: null, uptime: null, connected: false })
        }
      }
      case 'GET /api/admin/overview': {
        requireAdmin(req)
        return send(res, 200, {
          uptime: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
          memoryGuardMb: config.memoryGuardMb, captchaEnabled, storage: kv.kind,
          active: pool.adminList(), totals: stats.totals(), days: stats.days(14), events: stats.events(100),
          blacklist: blacklist(), logs: logs.slice(-120).reverse(),
          ownerBotUrl: config.ownerBotUrl || null,
          security: { globalLocked: globalLockUntil > Date.now(), globalLockUntil, recentFails: globalFails.length, events: securityEvents.slice(-50).reverse() },
          ttls: { pairTtlMs: config.pairTtlMs, sessionTtlMs: config.sessionTtlMs, socketGraceMs: config.socketGraceMs },
        })
      }
      case 'POST /api/admin/kill': {
        requireAdmin(req)
        const { id } = await readJson(req)
        if (!id || !pool.kill(String(id))) throw new HttpError(404, 'Session introuvable (déjà expirée ?).')
        return send(res, 200, { ok: true })
      }
      case 'POST /api/admin/blacklist': {
        requireAdmin(req)
        const { action, type, value } = await readJson(req)
        if (!['add', 'remove'].includes(action) || !['ip', 'phone'].includes(type) || !value) throw new HttpError(400, 'Paramètres : action (add/remove), type (ip/phone), value.')
        const v = type === 'phone' ? normalizePhone(value) : String(value).trim()
        const b = blacklist(); const list = type === 'phone' ? b.phones : b.ips
        if (action === 'add' && !list.includes(v)) list.push(v)
        if (action === 'remove') { const i = list.indexOf(v); if (i !== -1) list.splice(i, 1) }
        kv.set('admin:blacklist', { ips: b.ips.slice(-500), phones: b.phones.slice(-500) })
        await kv.flush()
        note('warn', 'blacklist ' + action + ' ' + type + ' ' + (type === 'phone' ? maskNumber(v) : v))
        return send(res, 200, { ok: true, blacklist: blacklist() })
      }
      default: {
        const m = url.pathname.match(/^\/api\/session\/([A-Za-z0-9_-]+)(\/cancel)?$/)
        if (m && req.method === 'GET' && !m[2]) {
          const token = req.headers['x-pair-token'] || url.searchParams.get('token') || ''
          const view = pool.statusFor(m[1], String(token))
          if (!view) throw new HttpError(404, 'Session introuvable ou expirée. Recommence, c\'est illimité.')
          return send(res, 200, view)
        }
        if (m && req.method === 'POST' && m[2]) {
          const body = await readJson(req)
          const token = req.headers['x-pair-token'] || body.token || url.searchParams.get('token') || ''
          if (!pool.cancel(m[1], String(token))) throw new HttpError(404, 'Session introuvable ou expirée.')
          return send(res, 200, { ok: true })
        }
        return send(res, 404, { error: 'Page introuvable.' })
      }
    }
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 400
      if (!(err instanceof HttpError)) { log.warn({ err: err?.message }, 'Erreur API'); note('error', err?.message || 'Erreur inconnue') }
      if (!res.headersSent) send(res, status, { error: err?.message || 'Erreur inconnue.' }); else res.end()
    })
  })
  server.requestTimeout = 90_000
  return server
}
