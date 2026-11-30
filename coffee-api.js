export const COFFEE_LINK = 'plink_1UhLtACagBDY32xChGehy0QR'
export const COFFEE_CENTS = 500
const MAX_BODY = 256 * 1024
const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
const json = (status, body) => new Response(JSON.stringify(body), { status, headers })
const plain = (status, message, extra = {}) => new Response(message, { status, headers: { 'Cache-Control': 'no-store', ...extra } })

export async function verifyStripeSignature(payload, header, secret, nowSeconds, tolerance = 300) {
  if (!header || !secret) return false
  const parts = header.split(',').map(part => part.trim().split('='))
  const timestamps = parts.filter(([key]) => key === 't').map(([, value]) => value)
  if (timestamps.length !== 1 || !/^\d+$/.test(timestamps[0])) return false
  const timestamp = Number(timestamps[0])
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > tolerance) return false
  const signatures = parts.filter(([key, value]) => key === 'v1' && /^[a-f\d]{64}$/i.test(value || '')).map(([, value]) => value.toLowerCase())
  if (!signatures.length) return false
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamps[0]}.${payload}`)))
  const expected = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  let matched = 0
  for (const signature of signatures) {
    let difference = 0
    for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
    matched |= Number(difference === 0)
  }
  return matched !== 0
}

export function orderFromEvent(event) {
  const object = event?.data?.object
  if (event?.type !== 'checkout.session.completed' || object?.payment_link !== COFFEE_LINK || object?.payment_status !== 'paid') return null
  const amount_usd = object.currency_conversion?.source_currency === 'usd' ? object.currency_conversion.amount_total : object.currency === 'usd' ? object.amount_total : null
  return {
    session_id: object.id, event_id: event.id, created_at: new Date(event.created * 1000).toISOString(),
    amount: object.amount_total, currency: object.currency, amount_usd,
    quantity: amount_usd ? Math.max(1, Math.round(amount_usd / COFFEE_CENTS)) : 1,
    livemode: event.livemode ? 1 : 0,
  }
}

async function readBody(request) {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return body + decoder.decode()
    size += value.byteLength
    if (size > MAX_BODY) { await reader.cancel(); return null }
    body += decoder.decode(value, { stream: true })
  }
}

export async function handleCoffeeWebhook(request, env) {
  if (request.method !== 'POST') return plain(405, 'Use POST.', { Allow: 'POST' })
  if (!env.STRIPE_WEBHOOK_SECRET || !env.FEEDBACK_DB) return plain(503, 'Coffee orders are unavailable.')
  const payload = await readBody(request)
  if (payload === null) return plain(413, 'Body too large.')
  if (!await verifyStripeSignature(payload, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET, Date.now() / 1000)) return plain(400, 'Invalid signature.')
  let event
  try { event = JSON.parse(payload) } catch { return plain(400, 'Invalid event.') }
  try {
    const order = orderFromEvent(event)
    if (order) await env.FEEDBACK_DB.prepare('INSERT OR IGNORE INTO coffee_orders (session_id, event_id, created_at, amount, currency, amount_usd, quantity, livemode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(order.session_id, order.event_id, order.created_at, order.amount, order.currency, order.amount_usd, order.quantity, order.livemode).run()
  } catch { return plain(500, 'Could not store order.') }
  return json(200, { received: true })
}

export async function handleCoffeeOrder(request, env) {
  if (request.method !== 'GET') return plain(405, 'Use GET.', { Allow: 'GET' })
  if (!env.FEEDBACK_DB) return plain(503, 'Coffee orders are unavailable.')
  const id = new URL(request.url).searchParams.get('session') || ''
  if (!/^cs_(live|test)_[A-Za-z0-9]{8,250}$/.test(id)) return plain(400, 'Invalid session.')
  try {
    const row = await env.FEEDBACK_DB.prepare('SELECT session_id, quantity, amount_usd FROM coffee_orders WHERE session_id = ?').bind(id).first()
    if (!row) return json(404, { order: null })
    return json(200, { order: { id: row.session_id, quantity: row.quantity, value: (row.amount_usd ?? row.quantity * COFFEE_CENTS) / 100, currency: 'USD' } })
  } catch { return plain(500, 'Could not find order.') }
}
