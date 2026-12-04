import { config } from './config.js'
import { logger } from './logger.js'
import { KVStore } from './storage/kv.js'
import { PairingPool } from './pool.js'
import { createSiteServer } from './server.js'

async function main() {
  logger.info("🚀 Démarrage du site d'appairage…")
  const kv = await KVStore.create({ mongoUri: config.mongoUri, mongoDb: config.mongoDb, dataDir: config.dataDir, log: logger })
  logger.info(`💾 Stockage : ${kv.kind === 'mongodb' ? 'MongoDB' : 'fichier local'} (stats + blacklist — jamais de session)`)
  if (!config.adminPassword) logger.warn('ADMIN_PASSWORD non défini : /admin désactivé.')
  if (!config.turnstileSiteKey || !config.turnstileSecret) logger.warn('Turnstile non configuré (obligatoire quand le site est public : TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY).')
  const pool = new PairingPool({ log: logger, config })
  const server = createSiteServer({ pool, kv, config, log: logger })
  server.listen(config.port, '0.0.0.0', () => logger.info(`🌐 Site en ligne sur le port ${config.port}`))
  // GitHub Actions : le site tourne en continu (relais automatique toutes les ~6 h, voir scripts/actions-host.mjs).
  let stopping = false
  const shutdown = async (signal) => {
    if (stopping) return
    stopping = true
    logger.info({ signal }, 'Arrêt…')
    setTimeout(() => process.exit(0), 8000).unref()
    pool.stop(); server.close()
    try { await kv.flush() } catch {}
    try { await kv.close() } catch {}
    process.exit(0)
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}
process.on('unhandledRejection', (e) => logger.error({ err: e?.message || String(e) }, 'Promesse rejetée non gérée'))
process.on('uncaughtException', (e) => logger.error({ err: e?.message, stack: e?.stack }, 'Exception non gérée'))
main().catch((e) => { logger.error({ err: e?.message, stack: e?.stack }, 'Échec du démarrage'); process.exit(1) })
