/**
 * Statut du bot du propriétaire pour /admin.
 * Sur GitHub Actions le bot n'a pas d'adresse publique : il écrit un signal de vie dans MongoDB
 * (collection "heartbeat", document "bot") que le site lit ici.
 */
const FRESH_MS = 150_000

export function createOwnerBotProbe({ mongoUri, dbName, log }) {
  let client = null
  let connecting = null
  async function collection() {
    if (!client) {
      connecting ||= (async () => {
        const { MongoClient } = await import('mongodb')
        const c = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 })
        await c.connect()
        client = c
      })().finally(() => { connecting = null })
      await connecting
    }
    return client.db(dbName).collection('heartbeat')
  }
  return {
    enabled: Boolean(mongoUri),
    /** @returns {Promise<null | {fresh:boolean,status:string|null,uptime:number|null,runUrl:string|null,at:number}>} */
    async read() {
      if (!mongoUri) return null
      try {
        const doc = await (await collection()).findOne({ _id: 'bot' })
        if (!doc) return null
        const fresh = Date.now() - Number(doc.at || 0) < FRESH_MS
        return { fresh, status: fresh ? doc.status || null : null, uptime: fresh ? Number(doc.uptime ?? 0) : null, runUrl: doc.runUrl || null, at: Number(doc.at || 0) }
      } catch (err) {
        log?.warn?.({ err: err?.message }, 'Statut du bot illisible (MongoDB)')
        return null
      }
    },
    async close() { try { await client?.close() } catch {} },
  }
}
