/** Vérification serveur du captcha Cloudflare Turnstile (gratuit). */
export async function verifyTurnstile({ secret, token, ip, fetchImpl = fetch, timeoutMs = 8000 }) {
  if (!secret) return { success: true, skipped: true }
  if (!token) return { success: false, codes: ['missing-input-response'] }
  try {
    const body = new URLSearchParams({ secret, response: String(token) })
    if (ip && ip !== '?') body.set('remoteip', ip)
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(timeoutMs) })
    const data = await res.json()
    return { success: Boolean(data.success), codes: data['error-codes'] || [] }
  } catch { return { success: false, codes: ['verify-error'] } }
}
