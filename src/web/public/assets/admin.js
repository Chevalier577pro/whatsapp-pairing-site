/* Page admin : login mot de passe, overview auto-refresh, kill, blacklist. */
;(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  let pwd = null
  let timer = null
  try { pwd = sessionStorage.getItem('admPwd') || null } catch {}
  try {
    const t = localStorage.getItem('theme')
    document.documentElement.dataset.theme = t || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
  } catch {}

  function toast(text, ok = true) {
    const el = document.createElement('div')
    el.className = 'toast ' + (ok ? 'ok' : 'err')
    el.textContent = text
    $('toasts').appendChild(el)
    setTimeout(() => el.classList.add('show'), 10)
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400) }, 3000)
  }
  function msg(text, kind = '') {
    $('admMsg').textContent = text || ''
    $('admMsg').className = 'msg' + (text ? ' show' : '') + (kind ? ' ' + kind : '')
  }
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(pwd ? { 'x-admin-password': encodeURIComponent(pwd) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { const e = new Error(data.error || 'Erreur ' + res.status); e.status = res.status; throw e }
    return data
  }
  const ago = (ts) => {
    if (!ts) return '–'
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
    if (s < 60) return s + ' s'
    if (s < 3600) return Math.floor(s / 60) + ' min'
    return Math.floor(s / 3600) + ' h'
  }
  const inMs = (ts) => {
    const s = Math.max(0, Math.round((ts - Date.now()) / 1000))
    return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min'
  }
  const hhmm = (ts) => new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const ST = { connecting: 'connexion…', waiting_pair: 'code affiché', waiting_qr: 'QR affiché', connected: 'SESSION_ID prêt', failed: 'échec' }

  function showDash() {
    $('loginPane').style.display = 'none'
    $('dashPane').classList.remove('hidden')
    $('dashPane').style.display = 'grid'
    $('refreshBtn').classList.remove('hidden')
    $('logoutAdm').classList.remove('hidden')
  }
  function showLogin() {
    clearInterval(timer); timer = null
    $('dashPane').style.display = 'none'
    $('loginPane').style.display = ''
    $('refreshBtn').classList.add('hidden')
    $('logoutAdm').classList.add('hidden')
  }

  function render(o) {
    $('admStatusText').textContent = 'En ligne · ' + ago(Date.now() - o.uptime * 1000)
    $('admStatus').classList.add('ok')
    const today = o.days[o.days.length - 1]
    const started = o.totals.started || 0
    const connected = o.totals.connected || 0
    $('kActive').textContent = String(o.active.filter((s) => s.status !== 'connected' && s.status !== 'failed').length)
    $('kLive').textContent = String(o.active.length)
    $('kToday').textContent = String(today && today.day === new Date().toISOString().slice(0, 10) ? today.connected : 0)
    $('kTotal').textContent = String(connected)
    $('kRate').textContent = started ? Math.round((connected / started) * 100) + ' %' : '–'
    $('kRam').textContent = o.rssMb + (o.memoryGuardMb ? ' / ' + o.memoryGuardMb : '')

    $('sessBody').innerHTML = o.active.length
      ? o.active.map((s) => '<tr><td class="mono">' + esc(s.phone || 'QR') + '</td><td class="mono">' + esc(s.ip) + '</td>' +
          '<td><span class="tag-st st-' + esc(s.status) + '">' + (ST[s.status] || esc(s.status)) + '</span></td>' +
          '<td>' + ago(s.createdAt) + '</td><td>' + inMs(s.expiresAt) + '</td>' +
          '<td><button class="btn btn-danger btn-sm" data-kill="' + esc(s.id) + '" type="button">Tuer</button></td></tr>').join('')
      : '<tr><td colspan="6" class="muted">Aucune session en cours.</td></tr>'

    const max = Math.max(1, ...o.days.map((d) => d.connected))
    $('daysBars').innerHTML = o.days.map((d) =>
      '<div class="bar" title="' + esc(d.day) + ' : ' + d.connected + ' créés, ' + d.started + ' tentatives"><i style="height:' + Math.round((d.connected / max) * 70) + 'px"></i><span>' + esc(d.day.slice(5)) + '</span></div>').join('') || '<p class="muted">Pas encore de données.</p>'
    $('totalsLine').textContent = 'Total : ' + started + ' tentatives · ' + connected + ' réussites · ' + (o.totals.failed || 0) + ' échecs · ' + (o.totals.expired || 0) + ' expirés · ' + (o.totals.canceled || 0) + ' effacés par le visiteur · ' + (o.totals.killed || 0) + ' tués par toi'

    $('evBody').innerHTML = o.events.map((e) =>
      '<tr><td class="mono">' + hhmm(e.at) + '</td><td>' + esc(e.type) + '</td><td class="mono">' + esc(e.phone || 'QR') + '</td><td class="mono">' + esc(e.ip || '–') + '</td></tr>').join('') || '<tr><td colspan="4" class="muted">Rien pour l’instant.</td></tr>'

    $('logsPre').textContent = o.logs.map((l) => hhmm(l.at) + ' [' + l.level + '] ' + l.msg).join('\n') || 'Aucun log.'
  async function loadFailures() {
    try {
      const list = await api('/api/admin/failures')
      $('failBody').innerHTML = list.length
        ? list.map((f) => '<tr><td class="mono">' + esc(f.ip) + '</td><td>' + f.attempts + '</td><td>' +
            (f.locked ? '<span class="tag-st st-failed">Verrouillée</span>' : '<span class="tag-st st-connected">OK</span>') + '</td><td>' +
            (f.locked ? '<button class="btn btn-ghost btn-sm" data-unlock="' + esc(f.ip) + '" type="button">Déverrouiller</button>' : '') + '</td></tr>').join('')
        : '<tr><td colspan="4" class="muted">Aucune tentative récente.</td></tr>'
    } catch {}
  }
  loadFailures()

  $('cfgLine').textContent = 'Stockage : ' + o.storage + ' · captcha : ' + (o.captchaEnabled ? '✅ actif' : '⛔ désactivé') +
      ' · fenêtre code/QR : ' + Math.round(o.ttls.pairTtlMs / 60000) + ' min · SESSION_ID copiable : ' + Math.round(o.ttls.sessionTtlMs / 60000) + ' min · socket fermé après : ' + Math.round(o.ttls.socketGraceMs / 1000) + ' s'

    const bl = o.blacklist
    $('blList').innerHTML =
      bl.ips.map((v) => '<span class="blchip">🌐 ' + esc(v) + '<button data-bl="ip" data-v="' + esc(v) + '" title="Débloquer">✕</button></span>').join('') +
      bl.phones.map((v) => '<span class="blchip">📱 +' + esc(v) + '<button data-bl="phone" data-v="' + esc(v) + '" title="Débloquer">✕</button></span>').join('') || '<p class="muted">Blacklist vide.</p>'
  }

  async function refresh() {
    try { render(await api('/api/admin/overview')) }
    catch (err) {
      if (err.status === 401 || err.status === 403) { pwd = null; try { sessionStorage.removeItem('admPwd') } catch {}; showLogin(); msg(err.message, 'err') }
      else { $('admStatusText').textContent = 'Hors ligne'; $('admStatus').classList.remove('ok') }
    }
  }
  async function login(p) {
    pwd = p
    try {
      const r = await api('/api/admin/login', { method: 'POST', body: { password: p } })
      if (r.disabled) { pwd = null; msg('ADMIN_PASSWORD n’est pas défini sur le serveur : admin désactivé.', 'err'); return }
      try { sessionStorage.setItem('admPwd', p) } catch {}
      msg('')
      showDash()
      await refresh()
      clearInterval(timer)
      timer = setInterval(refresh, 5000)
    } catch (err) { pwd = null; msg(err.message, 'err') }
  }
  $('admLogin').addEventListener('click', () => { if ($('admPwd').value) login($('admPwd').value) })
  $('admPwd').addEventListener('keydown', (e) => { if (e.key === 'Enter' && $('admPwd').value) login($('admPwd').value) })
  $('admEye').addEventListener('click', () => { $('admPwd').type = $('admPwd').type === 'password' ? 'text' : 'password' })
  $('refreshBtn').addEventListener('click', refresh)
  $('logoutAdm').addEventListener('click', () => { pwd = null; try { sessionStorage.removeItem('admPwd') } catch {}; showLogin() })
  $('sessBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-kill]')
    if (!b) return
    if (!confirm('Tuer cette session ? Le visiteur devra recommencer.')) return
    try { await api('/api/admin/kill', { method: 'POST', body: { id: b.dataset.kill } }); toast('Session tuée.'); refresh() }
    catch (err) { toast(err.message, false) }
  })
  $('failBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-unlock]')
    if (!b) return
    try { await api('/api/admin/unlock', { method: 'POST', body: { ip: b.dataset.unlock } }); toast('IP déverrouillée.'); loadFailures() }
    catch (err) { toast(err.message, false) }
  })
  $('blAdd').addEventListener('click', async () => {
    const value = $('blValue').value.trim()
    if (!value) return
    try { await api('/api/admin/blacklist', { method: 'POST', body: { action: 'add', type: $('blType').value, value } }); $('blValue').value = ''; toast('Bloqué.'); refresh() }
    catch (err) { toast(err.message, false) }
  })
  $('failBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-unlock]')
    if (!b) return
    try { await api('/api/admin/unlock', { method: 'POST', body: { ip: b.dataset.unlock } }); toast('IP déverrouillée.'); loadFailures() }
    catch (err) { toast(err.message, false) }
  })
  $('blList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-bl]')
    if (!b) return
    try { await api('/api/admin/blacklist', { method: 'POST', body: { action: 'remove', type: b.dataset.bl, value: b.dataset.v } }); toast('Débloqué.'); refresh() }
    catch (err) { toast(err.message, false) }
  })
  $('failBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-unlock]')
    if (!b) return
    try { await api('/api/admin/unlock', { method: 'POST', body: { ip: b.dataset.unlock } }); toast('IP déverrouillée.'); loadFailures() }
    catch (err) { toast(err.message, false) }
  })

  if (pwd) login(pwd)
})()
