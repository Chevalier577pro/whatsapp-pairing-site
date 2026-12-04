#!/usr/bin/env node
/**
 * Hôte GitHub Actions du site d'appairage (remplace Render).
 *
 * Un job GitHub Actions dure 6 h maximum : ce script fait donc tourner le site pendant ~5 h 45,
 * puis passe le relais à un nouveau run (workflow_dispatch) qui attend que l'ancien soit terminé
 * (jamais deux instances en même temps). Un cron sert de filet de sécurité si la chaîne se casse.
 *
 * Modes :
 *   node scripts/actions-host.mjs --guard   → décide s'il faut démarrer (écrit skip=true|false dans $GITHUB_OUTPUT)
 *   node scripts/actions-host.mjs           → fait tourner le site + le tunnel public
 *
 * Tunnel public (le site doit être joignable depuis Internet) :
 *   1. CLOUDFLARE_TUNNEL_TOKEN + PUBLIC_URL → tunnel Cloudflare nommé (URL fixe, nécessite un domaine Cloudflare)
 *   2. NGROK_AUTHTOKEN (+ NGROK_DOMAIN)     → ngrok (domaine statique gratuit possible)
 *   3. rien                                 → Cloudflare « quick tunnel » (gratuit, sans compte, URL aléatoire ;
 *                                             une redirection fixe est publiée sur GitHub Pages)
 */
import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const env = process.env
const int = (k, f) => { const n = parseInt(env[k] ?? '', 10); return Number.isFinite(n) ? n : f }
const clamp = (n, a, b) => Math.min(b, Math.max(a, n))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

const REPO = env.GITHUB_REPOSITORY || ''
const RUN_ID = Number(env.GITHUB_RUN_ID || 0)
const WORKFLOW = env.WORKFLOW_FILE || 'site.yml'
const REF = env.GITHUB_REF_NAME || 'main'
const ENABLED = String(env.HOST_ENABLED ?? 'true').toLowerCase() !== 'false'
const PORT = int('PORT', 3000)
const RUN_MINUTES = clamp(int('RUN_MINUTES', 345), 2, 350)
const HANDOVER_MINUTES = clamp(int('HANDOVER_MINUTES', 4), 0, 30)
const WAIT_MINUTES = clamp(int('PREDECESSOR_WAIT_MINUTES', 20), 1, 60)
const jobStart = int('JOB_START_EPOCH', 0) * 1000 || Date.now()
const deadline = jobStart + RUN_MINUTES * 60_000
const BIN_DIR = path.resolve('bin')

// ───────────── Aides GitHub (CLI gh, préinstallée sur les runners) ─────────────
const run = (cmd, args, { timeout = 60_000, cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { env, timeout, cwd, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) reject(new Error(String(stderr || err.message).trim().slice(0, 400)))
    else resolve(String(stdout))
  })
})
const gh = (args, o) => run('gh', args, o)
async function listRuns(status) {
  const out = await gh(['api', `repos/${REPO}/actions/workflows/${WORKFLOW}/runs?status=${status}&per_page=50`, '--jq', '[.workflow_runs[] | {id: .id, event: .event}]'])
  return JSON.parse(out || '[]')
}
function setOutput(key, value) {
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`)
  log(`output ${key}=${value}`)
}
function summary(md) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + '\n')
}

// ───────────── Mode --guard ─────────────
async function guard() {
  if (!ENABLED) { log('⏹️ Désactivé (variable HOST_ENABLED=false) : on ne démarre pas.'); return setOutput('skip', 'true') }
  if (env.GITHUB_EVENT_NAME === 'schedule' && REPO) {
    try {
      const [a, b] = await Promise.all([listRuns('in_progress'), listRuns('queued')])
      const others = [...a, ...b].filter((r) => r.id !== RUN_ID)
      if (others.length) { log(`✅ Déjà en cours (run ${others[0].id}) : le cron ne fait rien.`); return setOutput('skip', 'true') }
      log('⚠️ Aucun run actif : le cron relance le site.')
    } catch (e) { log('Vérification impossible, on démarre quand même :', e.message) }
  }
  setOutput('skip', 'false')
}

// ───────────── Relais entre deux runs ─────────────
async function waitForPredecessor() {
  if (!REPO || !RUN_ID) return true
  const t0 = Date.now(); let errors = 0; let announced = false
  while (true) {
    try {
      const older = (await listRuns('in_progress')).filter((r) => r.id < RUN_ID)
      errors = 0
      if (!older.length) return true
      if (!announced) { log(`⏳ Attente de la fin du run précédent (${older.map((r) => r.id).join(', ')})…`); announced = true }
    } catch (e) {
      if (++errors >= 3) { log('API GitHub injoignable, on démarre sans attendre :', e.message); return true }
    }
    if (Date.now() - t0 > WAIT_MINUTES * 60_000) return false
    await sleep(8000)
  }
}
async function dispatchSuccessor() {
  if (!ENABLED || !REPO) return
  try {
    await gh(['workflow', 'run', WORKFLOW, '--repo', REPO, '--ref', REF])
    log('🔁 Relais lancé : le prochain run démarre et attend la fin de celui-ci.')
  } catch (e) { log('⚠️ Relais impossible (le cron prendra le relais) :', e.message) }
}

// ───────────── Processus supervisés ─────────────
const children = new Set()
let stopping = false
let stopResolve
const stopped = new Promise((r) => { stopResolve = r })
function stop(reason) {
  if (stopping) return
  stopping = true
  log(`🛑 Arrêt (${reason})…`)
  for (const c of children) { try { c.kill('SIGTERM') } catch {} }
  setTimeout(() => { for (const c of children) { try { c.kill('SIGKILL') } catch {} } stopResolve() }, 12_000).unref()
  const check = setInterval(() => { if (!children.size) { clearInterval(check); stopResolve() } }, 300)
}
function supervise(name, cmd, args, { onLine, extraEnv } = {}) {
  let fails = 0
  const loop = async () => {
    while (!stopping) {
      const started = Date.now()
      const proc = spawn(cmd, args, { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] })
      children.add(proc)
      const feed = (buf) => {
        for (const line of String(buf).split(/\r?\n/)) {
          if (!line.trim()) continue
          if (onLine) onLine(line)
          console.log(`[${name}] ${line}`)
        }
      }
      proc.stdout.on('data', feed); proc.stderr.on('data', feed)
      const code = await new Promise((r) => { proc.on('exit', (c, s) => r(c ?? s)); proc.on('error', () => r('error')) })
      children.delete(proc)
      if (stopping) return
      fails = Date.now() - started > 90_000 ? 0 : fails + 1
      log(`⚠️ ${name} s'est arrêté (${code}).`)
      if (fails >= 8) { log(`❌ ${name} plante en boucle, abandon.`); process.exitCode = 1; stop('crash'); return }
      await sleep(Math.min(30_000, 2000 * 2 ** fails))
    }
  }
  loop()
}

// ───────────── Téléchargement des binaires de tunnel ─────────────
async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`Téléchargement ${url} : HTTP ${res.status}`)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()))
}
async function ensureCloudflared() {
  try { await run('cloudflared', ['--version']); return 'cloudflared' } catch {}
  const bin = path.join(BIN_DIR, 'cloudflared')
  if (!fs.existsSync(bin)) {
    const arch = os.arch() === 'arm64' ? 'arm64' : 'amd64'
    log('⬇️ Téléchargement de cloudflared…')
    await download(`https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`, bin)
    fs.chmodSync(bin, 0o755)
  }
  return bin
}
async function ensureNgrok() {
  try { await run('ngrok', ['version']); return 'ngrok' } catch {}
  const bin = path.join(BIN_DIR, 'ngrok')
  if (!fs.existsSync(bin)) {
    const arch = os.arch() === 'arm64' ? 'arm64' : 'amd64'
    log('⬇️ Téléchargement de ngrok…')
    const tgz = path.join(BIN_DIR, 'ngrok.tgz')
    await download(`https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-${arch}.tgz`, tgz)
    await run('tar', ['-xzf', tgz, '-C', BIN_DIR])
    fs.rmSync(tgz, { force: true })
    fs.chmodSync(bin, 0o755)
  }
  return bin
}

// ───────────── Publication de l'URL ─────────────
let currentUrl = ''
async function waitReachable(url) {
  for (let i = 0; i < 40 && !stopping; i++) {
    try { const r = await fetch(url + '/health', { signal: AbortSignal.timeout(6000) }); if (r.ok) return true } catch {}
    await sleep(3000)
  }
  return false
}
function redirectPage(url) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Redirection…</title>
<meta http-equiv="refresh" content="0;url=${url}"><style>body{font:16px system-ui;background:#0b1020;color:#e8ecf8;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}a{color:#7cf}</style></head>
<body><div><p>Redirection vers le site d'appairage…</p><p><a href="${url}">${url}</a></p></div>
<script>location.replace(${JSON.stringify(url)}+location.hash)</script></body></html>`
}
async function publishRedirect(url) {
  if (!env.GITHUB_TOKEN || !REPO) return log('Pas de GITHUB_TOKEN : redirection GitHub Pages ignorée.')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-'))
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), redirectPage(url))
    fs.writeFileSync(path.join(dir, '404.html'), redirectPage(url))
    fs.writeFileSync(path.join(dir, 'url.json'), JSON.stringify({ url, updatedAt: new Date().toISOString() }))
    fs.writeFileSync(path.join(dir, '.nojekyll'), '')
    const g = (...a) => run('git', a, { cwd: dir })
    await g('init', '-q', '-b', 'gh-pages')
    await g('config', 'user.name', 'github-actions[bot]')
    await g('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
    await g('add', '-A')
    await g('commit', '-q', '-m', `Site d'appairage : ${url}`)
    await g('push', '-f', `https://x-access-token:${env.GITHUB_TOKEN}@github.com/${REPO}.git`, 'gh-pages')
    const [owner, name] = REPO.split('/')
    log(`📌 Adresse fixe mise à jour : https://${owner.toLowerCase()}.github.io/${name}/`)
  } catch (e) {
    log('⚠️ Publication GitHub Pages impossible :', String(e.message).split(env.GITHUB_TOKEN).join('***'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
async function publish(url, { redirect }) {
  url = url.replace(/\/+$/, '')
  if (url === currentUrl) return
  currentUrl = url
  log(`🌍 Site public : ${url}`)
  if (!(await waitReachable(url))) log('⚠️ Le tunnel ne répond pas encore sur /health (on continue).')
  console.log(`::notice title=Site d'appairage en ligne::${url}`)
  const [owner, name] = REPO ? REPO.split('/') : ['', '']
  summary(`### 🌍 Site d'appairage en ligne\n\n**Adresse directe :** ${url}\n` + (redirect && REPO ? `\n**Adresse fixe (GitHub Pages) :** https://${owner.toLowerCase()}.github.io/${name}/\n` : '') + `\n_Run démarré le ${new Date(jobStart).toISOString()} · relais prévu vers ${new Date(deadline).toISOString()}_`)
  if (redirect) await publishRedirect(url)
}

// ───────────── Tunnel ─────────────
async function startTunnel() {
  if (env.TUNNEL === 'none') return log('Tunnel désactivé (TUNNEL=none).')
  if (env.CLOUDFLARE_TUNNEL_TOKEN) {
    const bin = await ensureCloudflared()
    const pub = (env.PUBLIC_URL || '').trim()
    if (!pub) log("⚠️ PUBLIC_URL non défini : indique l'adresse publique du tunnel Cloudflare nommé.")
    supervise('cloudflared', bin, ['tunnel', '--no-autoupdate', 'run', '--token', env.CLOUDFLARE_TUNNEL_TOKEN])
    if (pub) publish(pub, { redirect: false })
    return
  }
  if (env.NGROK_AUTHTOKEN) {
    const bin = await ensureNgrok()
    const domain = (env.NGROK_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/+$/, '')
    supervise('ngrok', bin, ['http', String(PORT), '--log=stdout', ...(domain ? [`--url=https://${domain}`] : [])])
    if (domain) publish('https://' + domain, { redirect: false })
    else (async () => {
      for (let i = 0; i < 40 && !stopping; i++) {
        await sleep(2000)
        try {
          const j = await (await fetch('http://127.0.0.1:4040/api/tunnels')).json()
          const u = j.tunnels?.find((t) => t.public_url?.startsWith('https'))?.public_url
          if (u) return publish(u, { redirect: true })
        } catch {}
      }
    })()
    return
  }
  const bin = await ensureCloudflared()
  supervise('cloudflared', bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], {
    onLine(line) {
      const m = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)
      if (m) publish(m[0], { redirect: env.PUBLISH_REDIRECT !== 'false' })
    },
  })
}

// ───────────── Programme principal ─────────────
async function main() {
  if (process.argv.includes('--guard')) return guard()
  log(`🚀 Hôte GitHub Actions · run ${RUN_ID || 'local'} · durée prévue ${RUN_MINUTES} min`)
  if (!(await waitForPredecessor())) {
    log('Une autre instance est toujours active : ce run se retire (elle assure la suite).')
    return setOutput('handover', 'false')
  }
  const handoverAt = deadline - HANDOVER_MINUTES * 60_000
  setTimeout(() => { if (!stopping) dispatchSuccessor() }, Math.max(0, handoverAt - Date.now())).unref()
  setTimeout(() => stop('fin de la durée du run (relais)'), Math.max(0, deadline - Date.now())).unref()
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))

  supervise('site', process.execPath, ['src/index.js'], { extraEnv: { PORT: String(PORT) } })
  await sleep(2500)
  await startTunnel()
  await stopped
  setOutput('handover', Date.now() >= deadline - 5000 ? 'true' : 'false')
  log('👋 Terminé.')
}
main().then(() => process.exit(process.exitCode || 0)).catch((e) => { console.error(e); process.exit(1) })
