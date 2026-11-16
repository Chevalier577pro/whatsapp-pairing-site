const TYPES = ['started', 'connected', 'failed', 'expired', 'canceled', 'killed']
const zero = () => Object.fromEntries(TYPES.map((t) => [t, 0]))
const dayKey = (at) => new Date(at).toISOString().slice(0, 10)

/** Stats persistées (MongoDB ou fichier) : compteurs, jours, évènements (numéros MASQUÉS + IP, purgés auto). */
export class Stats {
  constructor(kv) { this.kv = kv }
  totals() { return { ...zero(), ...this.kv.get('stats:totals', {}) } }
  record(ev) {
    if (!TYPES.includes(ev.type)) return
    const t = this.totals(); t[ev.type]++; this.kv.set('stats:totals', t)
    const k = 'stats:day:' + dayKey(ev.at || Date.now())
    const d = { ...zero(), ...this.kv.get(k, {}) }; d[ev.type]++; this.kv.set(k, d)
    const events = this.kv.get('stats:events', [])
    events.push({ type: ev.type, phone: ev.phone || null, ip: ev.ip || null, at: ev.at || Date.now() })
    this.kv.set('stats:events', events.slice(-200))
    const keys = this.kv.keys('stats:day:').sort()
    for (const old of keys.slice(0, Math.max(0, keys.length - 60))) this.kv.del(old)
  }
  days(n = 14) { return this.kv.keys('stats:day:').sort().slice(-n).map((k) => ({ day: k.slice(10), ...zero(), ...this.kv.get(k, {}) })) }
  events(n = 100) { return this.kv.get('stats:events', []).slice(-n).reverse() }
}
