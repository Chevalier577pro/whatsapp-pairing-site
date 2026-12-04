import fs from 'node:fs'
import path from 'node:path'

function loadDotEnv(file = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(file)) return
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '')
    let value = line.slice(eq + 1).trim()
    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))
    if (quoted && value.length >= 2) value = value.slice(1, -1)
    else { const h = value.indexOf(' #'); if (h !== -1) value = value.slice(0, h).trim() }
    if (key && process.env[key] === undefined) process.env[key] = value
  }
}
loadDotEnv()
const env = (k, f = '') => { const v = process.env[k]; return v === undefined || v.trim() === '' ? f : v.trim() }
const int = (k, f) => { const n = parseInt(env(k, ''), 10); return Number.isFinite(n) ? n : f }

export const config = Object.freeze({
  port: int('PORT', 3000),
  adminPassword: env('ADMIN_PASSWORD'),
  logLevel: env('LOG_LEVEL', 'info'),
  turnstileSiteKey: env('TURNSTILE_SITE_KEY'),
  turnstileSecret: env('TURNSTILE_SECRET_KEY'),
  repoUrl: env('PUBLIC_REPO_URL', 'https://github.com/Chevalier577pro/WhatsApp-ai-bot'),
  botName: env('BOT_NAME', 'Nova'),
  prefix: env('PREFIX', '.'),
  externalUrl: env('PUBLIC_URL').replace(/\/+$/, ''),
  // Statut du bot dans /admin : lu dans MongoDB (le bot y écrit un signal de vie toutes les minutes).
  // OWNER_BOT_URL reste possible si ton bot est joignable en HTTP (/health).
  ownerBotUrl: env('OWNER_BOT_URL', ''),
  ownerBotDb: env('OWNER_BOT_DB', 'whatsapp_ai_bot'),
  // Captcha obligatoire dès que le site est public (GitHub Actions) ; REQUIRE_CAPTCHA=false pour le désactiver.
  captchaRequired: env('REQUIRE_CAPTCHA') ? !/^(0|false|no|non)$/i.test(env('REQUIRE_CAPTCHA')) : Boolean(process.env.GITHUB_ACTIONS),
  mongoUri: env('MONGODB_URI'),
  mongoDb: env('MONGODB_DB', 'whatsapp_pairing_site'),
  dataDir: path.resolve(env('DATA_DIR', './data')),
  pairTtlMs: Math.max(60_000, int('PAIR_TTL_MS', 4 * 60_000)),
  sessionTtlMs: Math.max(60_000, int('SESSION_TTL_MS', 10 * 60_000)),
  socketGraceMs: Math.max(5_000, int('SOCKET_GRACE_MS', 45_000)),
  memoryGuardMb: Math.max(0, int('MEMORY_GUARD_MB', 430)),
})
