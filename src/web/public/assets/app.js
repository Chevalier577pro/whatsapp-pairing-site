/* Site d'appairage public : code / QR â SESSION_ID, tuto, catalogue des commandes. */
;(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
  const state = { cfg: null, catalog: null, cmdCat: 'all', cmdQuery: '', pair: null, poll: null, tickIv: null, codeExpires: 0, doneExpires: 0, wiped: false, captcha: { code: '', qr: '' }, widgets: {} }

  function toast(text, ok = true) {
    const el = document.createElement('div')
    el.className = 'toast ' + (ok ? 'ok' : 'err')
    el.textContent = text
    $('toasts').appendChild(el)
    setTimeout(() => el.classList.add('show'), 10)
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400) }, 3200)
  }
  async function copy(text, label = 'CopiÃ© !') {
    try { await navigator.clipboard.writeText(text); toast('ð ' + label) }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select()
      try { document.execCommand('copy'); toast('ð ' + label) } catch { toast('Copie impossible ð', false) }
      ta.remove()
    }
  }
  function msg(id, text, kind = '') {
    const el = $(id)
    el.textContent = text || ''
    el.className = 'msg' + (text ? ' show' : '') + (kind ? ' ' + kind : '')
  }
  async function api(path, { method = 'GET', body, token } = {}) {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { 'x-pair-token': token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { const e = new Error(data.error || 'Erreur ' + res.status); e.status = res.status; throw e }
    return data
  }
  const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }

  $('themeToggle').addEventListener('click', () => {
    const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
    document.documentElement.dataset.theme = t
    try { localStorage.setItem('theme', t) } catch {}
  })
  $('menuBtn').addEventListener('click', () => {
    const open = $('navLinks').classList.toggle('open')
    $('menuBtn').setAttribute('aria-expanded', String(open))
  })
  $('navLinks').addEventListener('click', (e) => { if (e.target.tagName === 'A') $('navLinks').classList.remove('open') })
  addEventListener('scroll', () => {
    const h = document.documentElement
    const p = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)
    $('progress').style.transform = 'scaleX(' + p + ')'
    $('nav').classList.toggle('scrolled', h.scrollTop > 10)
    $('toTop').classList.toggle('show', h.scrollTop > 600)
  }, { passive: true })
  $('toTop').addEventListener('click', () => scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }))
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) } }), { threshold: 0.12 })
  document.querySelectorAll('[data-reveal]').forEach((el) => io.observe(el))
  const cio = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return
    cio.unobserve(e.target)
    const target = parseInt(e.target.dataset.count || '0', 10)
    if (reduceMotion || !target) { e.target.textContent = String(target); return }
    const t0 = performance.now()
    const step = (t) => { const k = Math.min(1, (t - t0) / 900); e.target.textContent = String(Math.round(target * (1 - Math.pow(1 - k, 3)))); if (k < 1) requestAnimationFrame(step) }
    requestAnimationFrame(step)
  }), { threshold: 0.4 })
  document.querySelectorAll('.counter').forEach((el) => cio.observe(el))
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy-from]')
    if (b) copy($(b.dataset.copyFrom).textContent, 'CopiÃ© !')
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $('cmdSearch').focus() }
  })

  async function refreshStatus() {
    try {
      const s = await api('/api/status')
      $('navStatusText').textContent = 'En ligne' + (s.active ? ' Â· ' + s.active + ' en cours' : '')
      $('navStatus').classList.add('ok')
    } catch { $('navStatusText').textContent = 'Hors ligne'; $('navStatus').classList.remove('ok') }
  }

  const COUNTRIES = [
    ['FR', 'ð«ð·', 'France', '33', 1], ['BE', 'ð§ðª', 'Belgique', '32', 1], ['CH', 'ð¨ð­', 'Suisse', '41', 1],
    ['CA', 'ð¨ð¦', 'Canada', '1', 0], ['US', 'ðºð¸', 'Ãtats-Unis', '1', 0], ['LU', 'ð±ðº', 'Luxembourg', '352', 0],
    ['MC', 'ð²ð¨', 'Monaco', '377', 0], ['RE', 'ð·ðª', 'La RÃ©union / Mayotte', '262', 1], ['GP', 'ð¬ðµ', 'Guadeloupe', '590', 1],
    ['MQ', 'ð²ð¶', 'Martinique', '596', 1], ['GF', 'ð¬ð«', 'Guyane', '594', 1], ['NC', 'ð³ð¨', 'Nouvelle-CalÃ©donie', '687', 0],
    ['PF', 'ðµð«', 'PolynÃ©sie franÃ§aise', '689', 0], ['MA', 'ð²ð¦', 'Maroc', '212', 1], ['DZ', 'ð©ð¿', 'AlgÃ©rie', '213', 1],
    ['TN', 'ð¹ð³', 'Tunisie', '216', 0], ['SN', 'ð¸ð³', 'SÃ©nÃ©gal', '221', 0], ['CI', 'ð¨ð®', "CÃ´te d'Ivoire", '225', 0],
    ['CM', 'ð¨ð²', 'Cameroun', '237', 0], ['ML', 'ð²ð±', 'Mali', '223', 0], ['BF', 'ð§ð«', 'Burkina Faso', '226', 0],
    ['BJ', 'ð§ð¯', 'BÃ©nin', '229', 0], ['TG', 'ð¹ð¬', 'Togo', '228', 0], ['GN', 'ð¬ð³', 'GuinÃ©e', '224', 0],
    ['GA', 'ð¬ð¦', 'Gabon', '241', 0], ['CG', 'ð¨ð¬', 'Congo', '242', 0], ['CD', 'ð¨ð©', 'RD Congo', '243', 1],
    ['MG', 'ð²ð¬', 'Madagascar', '261', 1], ['HT', 'ð­ð¹', 'HaÃ¯ti', '509', 0], ['DE', 'ð©ðª', 'Allemagne', '49', 1],
    ['ES', 'ðªð¸', 'Espagne', '34', 0], ['IT', 'ð®ð¹', 'Italie', '39', 0], ['PT', 'ðµð¹', 'Portugal', '351', 0],
    ['GB', 'ð¬ð§', 'Royaume-Uni', '44', 1], ['NL', 'ð³ð±', 'Pays-Bas', '31', 1], ['XX', 'ð', 'Autre (indicatif inclus)', '', 0],
  ]
  $('country').innerHTML = COUNTRIES.map(([iso, flag, name, code]) => '<option value="' + iso + '">' + flag + ' +' + (code || 'â¦') + ' ' + esc(name) + '</option>').join('')
  function fullNumber() {
    const c = COUNTRIES.find((x) => x[0] === $('country').value) || COUNTRIES[0]
    let n = $('phone').value.replace(/\D/g, '')
    if (c[4] && n.startsWith('0')) n = n.slice(1)
    return c[3] ? c[3] + n : n
  }
  function updatePhonePreview() {
    const n = fullNumber()
    $('phonePreview').textContent = n.length >= 8 ? 'NumÃ©ro envoyÃ© : +' + n : 'Choisis ton pays puis tape ton numÃ©ro (le 0 du dÃ©but est retirÃ© tout seul).'
  }
  $('country').addEventListener('change', updatePhonePreview)
  $('phone').addEventListener('input', updatePhonePreview)

  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]')
    if (!b) return
    document.querySelectorAll('#tabs [data-tab]').forEach((x) => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', String(x === b)) })
    $('tab-code').classList.toggle('hidden', b.dataset.tab !== 'code')
    $('tab-qr').classList.toggle('hidden', b.dataset.tab !== 'qr')
    const ind = document.querySelector('.seg-ind')
    if (ind) ind.style.transform = b.dataset.tab === 'qr' ? 'translateX(100%)' : 'translateX(0)'
  })

  window.onTurnstileLoad = () => {
    if (!state.cfg?.turnstileSiteKey) return
    for (const k of ['code', 'qr']) {
      const el = $('captcha' + (k === 'code' ? 'Code' : 'Qr'))
      if (!el || state.widgets[k] !== undefined) continue
      state.widgets[k] = turnstile.render(el, {
        sitekey: state.cfg.turnstileSiteKey,
        theme: 'auto',
        callback: (t) => { state.captcha[k] = t },
        'expired-callback': () => { state.captcha[k] = '' },
        'error-callback': () => { state.captcha[k] = '' },
      })
    }
  }
  function resetCaptcha() {
    for (const k of ['code', 'qr']) {
      state.captcha[k] = ''
      if (state.widgets[k] !== undefined && window.turnstile) { try { turnstile.reset(state.widgets[k]) } catch {} }
    }
  }
  function loadTurnstile() {
    if (!state.cfg?.captchaEnabled) { document.querySelectorAll('.captcha-box').forEach((el) => el.remove()); return }
    const s = document.createElement('script')
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad'
    s.async = true; s.defer = true
    document.head.appendChild(s)
  }

  function pane(name) {
    for (const p of ['startPane', 'waitPane', 'donePane', 'failPane', 'panelLoading']) $(p).classList.toggle('hidden', p !== name)
    const step = name === 'donePane' ? 3 : name === 'waitPane' ? 2 : 1
    document.querySelectorAll('#steps li').forEach((li) => li.classList.toggle('current', parseInt(li.dataset.step, 10) === step))
  }
  function setSteps(done) {
    document.querySelectorAll('#steps li').forEach((li) => li.classList.toggle('done', parseInt(li.dataset.step, 10) < done))
  }

  const RING = 2 * Math.PI * 19
  $('timerRing').style.strokeDasharray = String(RING)
  function renderTiles(code) {
    $('code').innerHTML = [...code].map((ch, i) => '<span class="tile' + (ch === '-' ? ' sep' : '') + '" style="--i:' + i + '">' + (ch === '-' ? 'â' : esc(ch)) + '</span>').join('')
    $('code').setAttribute('aria-label', "Code d'appairage : " + code)
  }
  function stopPoll() { clearInterval(state.poll); state.poll = null }
  function stopTick() { clearInterval(state.tickIv); state.tickIv = null }
  function savePair() { try { sessionStorage.setItem('pair', JSON.stringify(state.pair || null)) } catch {} }
  function startTick() {
    stopTick()
    state.tickIv = setInterval(() => {
      if (state.pair?.mode === 'code' && !$('waitPane').classList.contains('hidden')) {
        const left = state.codeExpires - Date.now()
        $('timer').textContent = left > 0 ? 'Code valable encore ' + mmss(left) : 'Code expirÃ© : annule et recommence.'
        $('timerShort').textContent = mmss(left)
        $('timerRing').style.strokeDashoffset = String(RING * (1 - Math.max(0, Math.min(1, left / 180000))))
        $('timerRing').closest('.ring').classList.toggle('low', left < 30000)
      }
      if (!$('donePane').classList.contains('hidden') && !state.wiped) {
        const left = state.doneExpires - Date.now()
        $('doneCountdown').textContent = left > 0
          ? 'ð§¹ Ce SESSION_ID sera effacÃ© du serveur dans ' + mmss(left) + '. Copie-le maintenant et garde-le prÃ©cieusement.'
          : 'ð§¹ Session effacÃ©e du serveur. Ta copie reste valable.'
        if (left <= 0) { stopTick(); stopPoll(); state.pair = null; savePair() }
      }
    }, 1000)
  }
  async function pollOnce() {
    if (!state.pair) return
    let v
    try { v = await api('/api/session/' + state.pair.id, { token: state.pair.token }) }
    catch (err) {
      if (err.status === 404) { stopPoll(); showFail('Session expirÃ©e ou effacÃ©e du serveur. Recommence, câest illimitÃ©.') }
      return
    }
    if (v.status === 'waiting_pair' && v.code) {
      if ($('code').dataset.code !== v.code) { $('code').dataset.code = v.code; renderTiles(v.code) }
      state.codeExpires = v.codeExpiresAt || state.codeExpires
    }
    if (v.status === 'waiting_qr' && v.qr && $('qrImg').src !== v.qr) $('qrImg').src = v.qr
    if (v.status === 'connected') {
      stopPoll()
      state.wiped = false
      $('who').textContent = (v.me?.name ? v.me.name + ' Â· ' : '') + (v.me?.number ? '+' + v.me.number : '')
      $('sessionId').value = v.sessionId
      $('secretWrap').classList.add('veiled')
      $('wipeBtn').disabled = false
      msg('doneMsg', '')
      state.doneExpires = v.expiresAt
      setSteps(3); pane('donePane'); startTick()
      updateEnv()
      toast('â WhatsApp connectÃ© ! Copie ton SESSION_ID.')
    }
    if (v.status === 'failed') { stopPoll(); showFail(v.error || 'Appairage interrompu. Recommence.') }
  }
  function startPoll() { stopPoll(); state.poll = setInterval(pollOnce, 2500); pollOnce() }
  function showFail(text) {
    stopTick()
    $('failMsg').textContent = text
    pane('failPane')
    state.pair = null; savePair()
    resetCaptcha()
  }
  async function beginPair(mode) {
    const btn = mode === 'code' ? $('pairBtn') : $('qrBtn')
    const msgId = mode === 'code' ? 'pairMsg' : 'qrMsg'
    if (state.cfg?.captchaEnabled && !state.captcha[mode]) { msg(msgId, 'Valide dâabord le captcha anti-robot âï¸', 'err'); return }
    const phone = mode === 'code' ? fullNumber() : null
    if (mode === 'code' && (!phone || phone.length < 8)) { msg(msgId, 'NumÃ©ro invalide : choisis ton pays et tape ton numÃ©ro.', 'err'); return }
    btn.disabled = true; btn.classList.add('loading')
    msg(msgId, 'Connexion Ã  WhatsAppâ¦ (jusquâÃ  45 s)', '')
    try {
      const r = await api(mode === 'code' ? '/api/pair' : '/api/qr', { method: 'POST', body: { phone, captcha: state.captcha[mode] } })
      state.pair = { id: r.id, token: r.token, mode }; savePair()
      msg(msgId, '')
      $('waitTitle').textContent = mode === 'code' ? 'Saisis le code dans WhatsApp' : 'Scanne le QR avec WhatsApp'
      $('waitSub').textContent = 'En attente de la validation sur ton tÃ©lÃ©phoneâ¦'
      $('codeWrap').classList.toggle('hidden', mode !== 'code')
      $('qrWrap').classList.toggle('hidden', mode !== 'qr')
      msg('waitMsg', '')
      if (mode === 'code' && r.code) { $('code').dataset.code = r.code; renderTiles(r.code); state.codeExpires = r.expiresAt }
      if (mode === 'qr' && r.qr) $('qrImg').src = r.qr
      setSteps(2); pane('waitPane'); startTick(); startPoll()
    } catch (err) {
      msg(msgId, err.message, 'err')
      resetCaptcha()
    } finally { btn.disabled = false; btn.classList.remove('loading') }
  }
  $('pairBtn').addEventListener('click', () => beginPair('code'))
  $('qrBtn').addEventListener('click', () => beginPair('qr'))
  $('phone').addEventListener('keydown', (e) => { if (e.key === 'Enter') beginPair('code') })
  $('copyCode').addEventListener('click', () => copy(($('code').dataset.code || '').replace('-', ''), 'Code copiÃ© !'))
  async function cancelPair(silent = false) {
    stopPoll(); stopTick()
    if (state.pair) { try { await api('/api/session/' + state.pair.id + '/cancel', { method: 'POST', token: state.pair.token }) } catch {} }
    state.pair = null; savePair()
    resetCaptcha()
    setSteps(1); pane('startPane')
    if (!silent) toast('Appairage annulÃ©.')
  }
  $('cancelWait').addEventListener('click', () => cancelPair())
  $('retryBtn').addEventListener('click', () => { setSteps(1); pane('startPane'); resetCaptcha() })
  $('revealSession').addEventListener('click', () => $('secretWrap').classList.remove('veiled'))
  $('hideSession').addEventListener('click', () => $('secretWrap').classList.add('veiled'))
  $('copySession').addEventListener('click', () => {
    copy($('sessionId').value, 'SESSION_ID copiÃ© ! Garde-le secret.')
    $('secretWrap').classList.remove('veiled')
  })
  $('wipeBtn').addEventListener('click', async () => {
    if (!state.pair) return
    try { await api('/api/session/' + state.pair.id + '/cancel', { method: 'POST', token: state.pair.token }) } catch {}
    stopPoll(); stopTick()
    state.wiped = true
    $('wipeBtn').disabled = true
    $('doneCountdown').textContent = 'ð§¹ EffacÃ© du serveur. Ta copie reste valable : colle-la dans SESSION_ID sur Render.'
    msg('doneMsg', 'â Plus aucune trace de ta session sur ce serveur.', 'ok')
    state.pair = null; savePair()
  })

  const CAT_EMOJI = { ia: 'ð¤', modele: 'ð§ ', perso: 'ð¨', reglages: 'âï¸', media: 'ðµ', compte: 'ð' }
  function renderCats() {
    const { categories, commands } = state.catalog
    const count = (id) => commands.filter((c) => id === 'all' || c.cat === id).length
    const chips = [{ id: 'all', title: 'â¨ Toutes' }, ...categories]
    $('cmdCats').innerHTML = chips.map((c) => '<button class="chip' + (state.cmdCat === c.id ? ' active' : '') + '" type="button" data-cat="' + esc(c.id) + '">' + esc(c.title) + '<span>' + count(c.id) + '</span></button>').join('')
  }
  function matches(c, q) {
    if (!q) return true
    const hay = norm([c.cmd, c.args, c.short, c.detail, ...(c.aliases || []), ...(c.examples || [])].join(' '))
    return q.split(/\s+/).filter(Boolean).every((w) => hay.includes(w.replace(/^\./, '')))
  }
  function renderCommands() {
    const { commands } = state.catalog
    const q = norm(state.cmdQuery.trim())
    const list = commands.filter((c) => (state.cmdCat === 'all' || c.cat === state.cmdCat) && matches(c, q))
    const p = esc(state.catalog.prefix || '.')
    $('cmdList').innerHTML = list.map((c, i) => {
      const detail = c.detail || (c.short ? c.short.charAt(0).toUpperCase() + c.short.slice(1) + '.' : '')
      return '<article class="cmd" style="--i:' + Math.min(i, 20) + '" data-cmd="' + esc(c.cmd) + '">' +
        '<button class="cmd-head" type="button" aria-expanded="false">' +
        '<span class="cmd-emoji" aria-hidden="true">' + (CAT_EMOJI[c.cat] || 'â¢') + '</span>' +
        '<span><span class="cmd-name">' + p + esc(c.cmd) + '</span><span class="cmd-args">' + esc(c.args) + '</span>' + (c.cat === 'media' ? '<span class="badge-public">ouvert Ã  tous</span>' : '') + '<span class="cmd-short">' + esc(c.short) + '</span></span>' +
        '<svg class="cmd-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>' +
        '<div class="cmd-body"><div class="cmd-body-inner"><p>' + esc(detail) + '</p>' +
        (c.examples?.length ? '<div class="cmd-ex">' + c.examples.map((x) => '<button class="ex" type="button" data-copy="' + esc(p + x) + '">' + esc(p + x) + '</button>').join('') + '</div>' : '') +
        (c.aliases?.length ? '<p class="cmd-alias">Autres noms : ' + c.aliases.map((a) => '<code>' + p + esc(a) + '</code>').join(' ') + '</p>' : '') +
        '</div></div></article>'
    }).join('')
    $('cmdCount').textContent = list.length + ' commande' + (list.length > 1 ? 's' : '')
    $('cmdEmpty').classList.toggle('hidden', list.length > 0)
  }
  $('cmdList').addEventListener('click', (e) => {
    const ex = e.target.closest('.ex')
    if (ex) return copy(ex.dataset.copy)
    const head = e.target.closest('.cmd-head')
    if (!head) return
    const card = head.closest('.cmd')
    const open = card.classList.toggle('open')
    head.setAttribute('aria-expanded', String(open))
  })
  $('cmdCats').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip')
    if (!chip) return
    state.cmdCat = chip.dataset.cat
    renderCats(); renderCommands()
  })
  let searchTimer
  $('cmdSearch').addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { state.cmdQuery = $('cmdSearch').value; if (state.catalog) renderCommands() }, 90)
  })

  function updateEnv() {
    const sid = $('sessionId').value || ''
    $('envOut').textContent = [
      '# Render â Environment (ou fichier .env)',
      'NVIDIA_API_KEY=nvapi-ta-cle-ici',
      'SESSION_ID=' + sid,
      'BOT_NAME=' + ($('envBot').value || 'Nova'),
      'OWNER_NAME=' + ($('envOwner').value || ''),
      'TIME_ZONE=' + ($('envTz').value || 'Europe/Paris'),
      '# Facultatif (mÃ©moire persistante) :',
      'MONGODB_URI=',
    ].join('\n')
  }
  for (const id of ['envBot', 'envOwner', 'envTz']) $(id).addEventListener('input', updateEnv)

  async function init() {
    try { state.cfg = await api('/api/config') } catch { state.cfg = {} }
    const bn = state.cfg.botName || 'Nova'
    document.querySelectorAll('.js-botname').forEach((el) => { el.textContent = bn })
    document.querySelectorAll('.js-prefix').forEach((el) => { el.textContent = state.cfg.prefix || '.' })
    $('envBot').value = bn
    if (state.cfg.repoUrl) { $('repoLink').href = state.cfg.repoUrl; $('repoLink2').href = state.cfg.repoUrl }
    $('gitCmds').textContent = 'git clone ' + (state.cfg.repoUrl || 'https://github.com/Chevalier577pro/WhatsApp-ai-bot') + '.git\ncd WhatsApp-ai-bot'
    updateEnv()
    loadTurnstile()
    refreshStatus(); setInterval(refreshStatus, 30000)
    try {
      state.catalog = await api('/api/commands')
      renderCats(); renderCommands()
    } catch { $('cmdCount').textContent = 'Catalogue indisponible.' }
    try { state.pair = JSON.parse(sessionStorage.getItem('pair') || 'null') } catch { state.pair = null }
    if (state.pair) {
      $('codeWrap').classList.toggle('hidden', state.pair.mode !== 'code')
      $('qrWrap').classList.toggle('hidden', state.pair.mode !== 'qr')
      $('waitTitle').textContent = state.pair.mode === 'code' ? 'Saisis le code dans WhatsApp' : 'Scanne le QR avec WhatsApp'
      pane('waitPane'); startTick(); startPoll()
    } else pane('startPane')
  }
  init()


  // ───────────── Wizard interactif ─────────────
  const WIZ_KEY = 'wizard-progress-v1'
  const wizard = { step: 1, total: 5, tasks: {}, nvKey: '', sessionId: '' }
  function saveWizard() { try { localStorage.setItem(WIZ_KEY, JSON.stringify(wizard)) } catch {} }
  function loadWizard() { try { const r = localStorage.getItem(WIZ_KEY); if (r) Object.assign(wizard, JSON.parse(r)) } catch {} }
  function updateWizard() {
    document.querySelectorAll('.wizard-panel').forEach((p) => p.classList.toggle('active', parseInt(p.dataset.step, 10) === wizard.step))
    const done = Object.values(wizard.tasks).filter(Boolean).length
    const total = document.querySelectorAll('.task input').length
    $('wizardBar').style.width = Math.round((done / total) * 100) + '%'
    $('wizardStep').textContent = 'Étape ' + wizard.step + '/' + wizard.total
    $('wizardCheck').textContent = done + '/' + total + ' ✓'
    $('wizardPrev').classList.toggle('hidden', wizard.step === 1)
    $('wizardNext').classList.toggle('hidden', wizard.step === wizard.total)
    $('wizardReset').classList.toggle('hidden', wizard.step !== wizard.total)
    updateEnv(); saveWizard()
  }
  function restoreTasks() {
    document.querySelectorAll('.task input').forEach((cb) => { if (wizard.tasks[cb.dataset.task]) cb.checked = true })
    if (wizard.nvKey) $('nvKey').value = wizard.nvKey
    if (wizard.sessionId) $('sessionId').value = wizard.sessionId
    validateNvKey(); validateSession()
  }
  function validateNvKey() {
    const v = $('nvKey').value.trim(); wizard.nvKey = v
    const ok = /^nvapi-[A-Za-z0-9_-]{20,}$/.test(v)
    $('nvStatus').textContent = v ? (ok ? '✅' : '❌') : ''
    $('nvStatus').title = v ? (ok ? 'Format valide' : 'Doit commencer par nvapi-') : ''
    updateEnv(); saveWizard()
  }
  function validateSession() {
    const v = $('sessionId').value.trim(); wizard.sessionId = v
    const ok = /^WAI~[A-Za-z0-9_-]{20,}$/.test(v)
    $('sessionStatus').textContent = v ? (ok ? '✅' : '❌') : ''
    $('sessionStatus').title = v ? (ok ? 'Format valide' : 'Doit commencer par WAI~') : ''
    updateEnv(); saveWizard()
  }
  function updateEnv() {
    const lines = ['# Render → Environment', 'NVIDIA_API_KEY=' + (wizard.nvKey || ''), 'SESSION_ID=' + (wizard.sessionId || ''), 'BOT_NAME=' + ($('envBot')?.value || 'Nova'), 'OWNER_NAME=' + ($('envOwner')?.value || '')]
    const el = $('envOut'); if (el) el.textContent = lines.join('\n')
  }
  const wiz = document.querySelector('.wizard')
  if (wiz) {
    loadWizard(); restoreTasks(); updateWizard()
    document.addEventListener('change', (e) => { const cb = e.target.closest('.task input'); if (cb) { wizard.tasks[cb.dataset.task] = cb.checked; updateWizard() } })
    $('nvKey')?.addEventListener('input', validateNvKey)
    $('sessionId')?.addEventListener('input', validateSession)
    for (const id of ['envBot', 'envOwner', 'envTz']) $(id)?.addEventListener('input', updateEnv)
    $('wizardPrev').addEventListener('click', () => { if (wizard.step > 1) { wizard.step--; updateWizard() } })
    $('wizardNext').addEventListener('click', () => { if (wizard.step < wizard.total) { wizard.step++; updateWizard() } })
    $('wizardReset').addEventListener('click', () => {
      if (!confirm('Recommencer le tutoriel ? Ta progression sera effacée.')) return
      wizard.step = 1; wizard.tasks = {}; wizard.nvKey = ''; wizard.sessionId = ''
      document.querySelectorAll('.task input').forEach((cb) => cb.checked = false)
      $('nvKey').value = ''; $('sessionId').value = ''
      validateNvKey(); validateSession(); updateWizard()
    })
  }
})()
