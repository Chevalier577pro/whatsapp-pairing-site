import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import QRCode from 'qrcode'
import { makeWASocket, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, jidNormalizedUser, defaultBrowser, DisconnectReason } from './whatsapp/baileys.js'
import { useKVAuthState } from './storage/authState.js'
import { encodeSession, hasValidSession } from './session.js'
import { maskNumber } from './utils/phone.js'
import { baileysLogger } from './logger.js'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Stockage 100 % RAM par visiteur : rien sur disque ni en base. */
export class MemoryKV {
  constructor() { this.m = new Map(); this.kind = 'memory' }
  get(k, f = undefined) { return this.m.has(k) ? this.m.get(k) : f }
  has(k) { return this.m.has(k) }
  set(k, v) { this.m.set(k, v) }
  del(k) { this.m.delete(k) }
  keys(p = '') { return [...this.m.keys()].filter((k) => k.startsWith(p)) }
  deletePrefix(p) { for (const k of this.keys(p)) this.m.delete(k) }
  wipe() { this.m.clear() }
  async flush() {}
  async close() {}
}
const statusCodeOf = (e) => e?.output?.statusCode ?? e?.output?.payload?.statusCode ?? e?.data?.statusCode ?? e?.statusCode ?? e?.status

/**
 * Pool d'appairages multi-visiteurs, SANS limite de nombre.
 * Socket WhatsApp éphémère + identifiants isolés en RAM par visiteur.
 * connecting → waiting_pair/waiting_qr → connected (SESSION_ID copiable),
 * socket fermé peu après (RAM libérée), SESSION_ID effacé après quelques minutes.
 * Évènement 'event' : { type, phone (masqué), ip, at }.
 */
export class PairingPool extends EventEmitter {
  constructor({ log, config, createSocket = null }) {
    super()
    this.setMaxListeners(100)
    this.log = log
    this.config = config
    this.createSocket = createSocket || ((o) => makeWASocket(o))
    this.sessions = new Map()
    this.version = null
    this.sweepTimer = setInterval(() => this.sweep(), 20_000)
    this.sweepTimer.unref?.()
  }
  get active() { return [...this.sessions.values()].filter((s) => ['connecting', 'waiting_pair', 'waiting_qr', 'linking'].includes(s.status)).length }
  async #ensureVersion() {
    if (this.version || typeof fetchLatestBaileysVersion !== 'function') return
    try { const r = await Promise.race([fetchLatestBaileysVersion(), sleep(8000).then(() => null)]); if (r?.version) this.version = r.version } catch {}
  }
  async start({ phone = null, ip = '?' }) {
    await this.#ensureVersion()
    const s = {
      id: crypto.randomBytes(9).toString('base64url'), token: crypto.randomBytes(24).toString('base64url'),
      phone, ip, createdAt: Date.now(), expiresAt: Date.now() + this.config.pairTtlMs,
      status: 'connecting', code: null, codeExpiresAt: null, qr: null,
      me: null, sessionId: null, error: null, sock: null, kv: new MemoryKV(), connectedAt: null,
    }
    this.sessions.set(s.id, s)
    this.emit('event', { type: 'started', phone: phone ? maskNumber(phone) : null, ip, at: Date.now() })
    const { state, saveCreds } = useKVAuthState(s.kv)
    s.state = state; s.saveCreds = saveCreds; s.paired = false; s.restarts = 0
    try {
      this.#spawn(s)
    } catch (err) {
      this.#fail(s, 'Impossible de créer la connexion : ' + (err?.message || err))
      throw new Error(s.error)
    }
    const ready = await this.#waitReady(s, 45_000)
    if (!ready) {
      if (s.status === 'connecting') this.#fail(s, "WhatsApp n'a pas répondu à temps. Réessaie, c'est illimité.")
      throw new Error(s.error || "WhatsApp n'a pas répondu à temps. Réessaie.")
    }
    return s
  }
  /**
   * Crée (ou recrée) le socket WhatsApp d'une session, avec les MÊMES identifiants.
   * Après un appairage réussi, WhatsApp coupe volontairement la connexion (code 515
   * "restartRequired") : il FAUT rouvrir un socket avec les creds mis à jour, sinon le
   * téléphone affiche une erreur et la liaison n'est jamais finalisée.
   */
  #spawn(s) {
    const sock = this.createSocket({
      ...(this.version ? { version: this.version } : {}),
      auth: { creds: s.state.creds, keys: makeCacheableSignalKeyStore(s.state.keys, baileysLogger) },
      logger: baileysLogger, browser: defaultBrowser(), markOnlineOnConnect: false,
      syncFullHistory: false, shouldSyncHistoryMessage: () => false, generateHighQualityLinkPreview: false,
      connectTimeoutMs: 60_000, defaultQueryTimeoutMs: 60_000, keepAliveIntervalMs: 25_000,
      getMessage: async () => undefined, shouldIgnoreJid: () => true,
    })
    s.sock = sock
    let codeRequested = false
    sock.ev.on('creds.update', s.saveCreds)
    sock.ev.on('connection.update', async (update) => {
      if (s.sock !== sock) return
      try {
        const { connection, lastDisconnect, qr, isNewLogin } = update
        if (isNewLogin && s.status !== 'connected') {
          s.paired = true // le téléphone a validé : ne plus toucher aux creds, ne plus afficher de QR/code
          s.status = 'linking'
          s.expiresAt = Math.max(s.expiresAt, Date.now() + 2 * 60_000)
          this.log.info({}, 'appairage validé par le téléphone, finalisation…')
        }
        if (qr && s.status !== 'connected' && !s.paired) {
          if (s.phone) { if (!codeRequested) { codeRequested = true; await this.#requestCode(s, sock) } }
          else {
            const img = await QRCode.toDataURL(qr, { margin: 2, width: 300 }).catch(() => null)
            if (s.sock !== sock || s.paired) return
            s.qr = img; s.status = 'waiting_qr'
          }
        }
        if (connection === 'open') this.#onOpen(s, sock)
        if (connection === 'close') this.#onClose(s, sock, lastDisconnect)
      } catch (err) { this.log.warn({ err: err?.message }, 'pool : erreur connection.update') }
    })
    return sock
  }
  #waitReady(s, timeoutMs) {
    return new Promise((resolve) => {
      const t0 = Date.now()
      const iv = setInterval(() => {
        if (['waiting_pair', 'waiting_qr', 'connected'].includes(s.status)) { clearInterval(iv); resolve(true) }
        else if (['failed', 'expired'].includes(s.status)) { clearInterval(iv); resolve(false) }
        else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); resolve(false) }
      }, 120)
    })
  }
  async #requestCode(s, sock) {
    try {
      const raw = await sock.requestPairingCode(s.phone)
      if (s.sock !== sock) return
      const code = String(raw || '').replace(/[^A-Z0-9]/gi, '').toUpperCase()
      if (!code) throw new Error('code vide')
      s.code = code.length === 8 ? code.slice(0, 4) + '-' + code.slice(4) : code
      s.codeExpiresAt = Date.now() + 3 * 60_000
      s.status = 'waiting_pair'
      this.log.info({ phone: maskNumber(s.phone) }, "code d'appairage généré")
    } catch (err) { this.#fail(s, "Impossible d'obtenir le code : " + (err?.message || err) + '. Réessaie.') }
  }
  #onOpen(s, sock) {
    const user = sock.user || {}
    const id = jidNormalizedUser(user.id)
    s.me = { number: (id || '').split('@')[0], name: user.name || user.verifiedName || user.notify || '' }
    s.sessionId = encodeSession(sock.authState?.creds || s.kv.get('auth:creds'))
    s.status = 'connected'; s.connectedAt = Date.now()
    s.expiresAt = Date.now() + this.config.sessionTtlMs; s.error = null
    this.emit('event', { type: 'connected', phone: maskNumber(s.me.number), ip: s.ip, at: Date.now() })
    this.log.info({ phone: maskNumber(s.me.number) }, 'appairage réussi ✅')
    setTimeout(() => this.#closeSock(s), this.config.socketGraceMs).unref?.()
  }
  #onClose(s, sock, lastDisconnect) {
    if (s.sock === sock) s.sock = null
    if (s.status === 'connected') return
    const code = statusCodeOf(lastDisconnect?.error)
    const R = DisconnectReason
    const refused = code === R.loggedOut || code === R.forbidden || code === R.multideviceMismatch
    // Appairage validé sur le téléphone -> WhatsApp ferme la connexion (515) : on rouvre avec les mêmes creds.
    if ((s.paired || code === R.restartRequired) && !refused) {
      if (s.restarts >= 5) { this.#fail(s, "La finalisation de l'appairage a échoué après plusieurs essais. Recommence, c'est illimité."); return }
      s.restarts++
      this.log.info({ code, essai: s.restarts }, 'redémarrage du socket après appairage')
      const t = setTimeout(() => {
        if (this.sessions.get(s.id) !== s || s.status === 'failed' || s.status === 'connected' || s.sock) return
        try { this.#spawn(s) } catch (err) { this.#fail(s, 'Impossible de rouvrir la connexion : ' + (err?.message || err)) }
      }, 600)
      t.unref?.()
      return
    }
    if (refused) {
      this.#fail(s, 'WhatsApp a refusé la connexion. Réessaie dans quelques minutes.'); return
    }
    this.#fail(s, "Le code (ou le QR) a expiré, ou la connexion a été coupée avant la fin de l'appairage. Recommence, c'est illimité.")
  }
  #closeSock(s) {
    const sock = s.sock
    if (!sock) { s.kv.wipe(); return }
    s.sock = null
    try {
      if (s.status === 'connected') {
        const creds = sock.authState?.creds || s.kv.get('auth:creds')
        if (hasValidSession(creds)) s.sessionId = encodeSession(creds)
      }
    } catch {}
    try { sock.ev?.removeAllListeners?.() } catch {}
    try { sock.end?.(undefined) } catch {}
    try { sock.ws?.close?.() } catch {}
    s.kv.wipe()
  }
  #fail(s, msg) {
    if (s.status === 'connected') return
    s.status = 'failed'; s.error = msg; s.expiresAt = Date.now() + 2 * 60_000
    this.#closeSock(s)
    this.emit('event', { type: 'failed', phone: s.phone ? maskNumber(s.phone) : null, ip: s.ip, at: Date.now() })
  }
  statusFor(id, token) {
    const s = this.sessions.get(id)
    if (!s || !token || s.token !== token) return null
    return {
      status: s.status, code: s.status === 'waiting_pair' ? s.code : null, codeExpiresAt: s.codeExpiresAt,
      qr: s.status === 'waiting_qr' ? s.qr : null, sessionId: s.status === 'connected' ? s.sessionId : null,
      me: s.me ? { number: maskNumber(s.me.number), name: s.me.name || null } : null,
      expiresAt: s.expiresAt, error: s.error,
    }
  }
  cancel(id, token) {
    const s = this.sessions.get(id)
    if (!s || !token || s.token !== token) return false
    this.#closeSock(s); this.sessions.delete(id)
    this.emit('event', { type: 'canceled', phone: s.phone ? maskNumber(s.phone) : (s.me ? maskNumber(s.me.number) : null), ip: s.ip, at: Date.now() })
    return true
  }
  kill(id) {
    const s = this.sessions.get(id)
    if (!s) return false
    this.#closeSock(s); this.sessions.delete(id)
    this.emit('event', { type: 'killed', phone: s.phone ? maskNumber(s.phone) : (s.me ? maskNumber(s.me.number) : null), ip: s.ip, at: Date.now() })
    return true
  }
  sweep() {
    const now = Date.now()
    for (const [id, s] of this.sessions) {
      if (now <= s.expiresAt) continue
      const was = s.status
      this.#closeSock(s); this.sessions.delete(id)
      if (['connecting', 'waiting_pair', 'waiting_qr', 'linking'].includes(was)) this.emit('event', { type: 'expired', phone: s.phone ? maskNumber(s.phone) : null, ip: s.ip, at: now })
    }
  }
  adminList() {
    return [...this.sessions.values()].map((s) => ({
      id: s.id, phone: s.phone ? maskNumber(s.phone) : s.me ? maskNumber(s.me.number) : null,
      ip: s.ip, status: s.status, createdAt: s.createdAt, connectedAt: s.connectedAt, expiresAt: s.expiresAt,
    }))
  }
  stop() { clearInterval(this.sweepTimer); for (const s of this.sessions.values()) this.#closeSock(s); this.sessions.clear() }
}
