// POST /api/feedback: a message from the Feedback button, the feedback page or the leaving
// prompt, kept in the FEEDBACK_DB database (db/feedback.sql) for 12 months. No email is sent and
// no cookie is set. The visitor's IP address is never stored: an hourly rate-limit key made from
// it with a secret salt (FEEDBACK_SALT) is kept with the row for an hour, then cleared.

export const MAX_MESSAGE = 2000
export const MAX_EMAIL = 254
export const RATE_LIMIT = 5 // messages per visitor per hour
export const HOUR_MS = 3600_000
export const KEEP_MS = 365 * 24 * HOUR_MS
const MAX_BODY = 16_384
const RATINGS = ['bad', 'ok', 'good']
const SOURCES = ['button', 'page', 'leave']
const FIELDS = new Set(['source', 'rating', 'message', 'email', 'path', 'screen', 'website', 'topic', 'response'])
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const ERRORS = {
  method: 'Feedback is sent with POST.',
  origin: 'Feedback can only be sent from Tracks.',
  type: 'Feedback must be sent as JSON.',
  invalid: 'That message could not be read. Please try again.',
  honeypot: 'That message could not be sent.',
  message: 'Please write a message.',
  long: `Please keep your message under ${MAX_MESSAGE} characters.`,
  email: "That email address doesn't look right.",
  rating: 'Please pick a face.',
  limit: "You've sent a lot of feedback in the last hour. Please try again later.",
  down: "Feedback isn't available right now. Please try again later.",
}

const plain = (status, text, extra = {}) =>
  new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra } })

/** Check a submission. Returns { value } ready to store, or { error } (a key of ERRORS). */
export function checkFeedback(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid' }
  for (const key of Object.keys(body)) if (!FIELDS.has(key)) return { error: 'invalid' }
  if (body.website) return { error: 'honeypot' }
  const source = body.source ?? 'button'
  if (!SOURCES.includes(source)) return { error: 'invalid' }
  const rating = body.rating ?? null
  if (rating !== null && !RATINGS.includes(rating)) return { error: 'invalid' }
  if (body.message !== undefined && typeof body.message !== 'string') return { error: 'invalid' }
  const message = (body.message ?? '').trim()
  if (message.length > MAX_MESSAGE) return { error: 'long' }
  // the leaving prompt asks for a face, with an optional comment; everywhere else the message is the point
  if (source === 'leave' ? !rating : !message) return { error: source === 'leave' ? 'rating' : 'message' }
  if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') return { error: 'invalid' }
  const email = (body.email ?? '').trim()
  if (email && (email.length > MAX_EMAIL || !EMAIL.test(email))) return { error: 'email' }
  const topic = body.topic === undefined ? null : body.topic
  if (topic !== null && !['broken', 'feature', 'easier', 'other'].includes(topic)) return { error: 'invalid' }
  if (body.topic === null) return { error: 'invalid' }
  const response = body.response === undefined ? null : body.response
  if (response !== null && (typeof response !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(response))) return { error: 'invalid' }
  if (body.response === null) return { error: 'invalid' }
  const rawPath = typeof body.path === 'string' ? body.path.split(/[?#]/, 1)[0] : ''
  const path = /^\/[\w\-./]{0,200}$/.test(rawPath) ? rawPath : '/'
  const screen = typeof body.screen === 'string' && /^\d{2,5}x\d{2,5}$/.test(body.screen) ? body.screen : ''
  return { value: { source, rating, message, email: email || null, path, screen, topic, response } }
}

/** The rate-limit key: a salted hash of the visitor's address and browser. */
export async function visitorKey(salt, ip, userAgent) {
  const bytes = new TextEncoder().encode(`${salt}|${ip}|${userAgent}`)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return [...hash.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('')
}

let build = null
async function liveBuild(request, env) {
  if (build) return build
  try {
    const res = await env.ASSETS.fetch(new Request(new URL('/build.txt', request.url)))
    const text = res.ok ? (await res.text()).trim() : ''
    if (/^[\w.-]{1,64}$/.test(text)) build = text
  } catch { /* recorded as unknown */ }
  return build ?? 'unknown'
}

export async function handleFeedback(request, env, now = Date.now()) {
  if (request.method !== 'POST') return plain(405, ERRORS.method, { Allow: 'POST' })
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) return plain(403, ERRORS.origin)
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return plain(415, ERRORS.type)
  const db = env.FEEDBACK_DB
  const salt = env.FEEDBACK_SALT
  if (!db || typeof salt !== 'string' || salt.length < 16) return plain(503, ERRORS.down)

  const text = await request.text()
  if (text.length > MAX_BODY) return plain(413, ERRORS.long)
  let body
  try { body = JSON.parse(text) } catch { return plain(400, ERRORS.invalid) }
  const checked = checkFeedback(body)
  if (checked.error) return plain(400, ERRORS[checked.error])

  const userAgent = (request.headers.get('User-Agent') || '').slice(0, 400)
  const visitor = await visitorKey(salt, request.headers.get('CF-Connecting-IP') || '', userAgent)
  const hourAgo = new Date(now - HOUR_MS).toISOString()
  try {
    const v = checked.value
    if (v.source === 'leave' && v.response && v.message) {
      const match = await db.prepare("SELECT id FROM feedback WHERE response = ? AND visitor = ? AND source = 'leave' AND message = '' AND created_at >= ? AND created_at <= ? ORDER BY id DESC LIMIT 1").bind(v.response, visitor, new Date(now - 30 * 60_000).toISOString(), new Date(now).toISOString()).first()
      if (match) {
        await db.prepare("UPDATE feedback SET message = ?, topic = ?, email = ?, rating = ? WHERE id = ? AND message = ''").bind(v.message, v.topic, v.email, v.rating, match.id).run()
        return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
      }
    }
    const recent = await db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE visitor = ? AND created_at > ?').bind(visitor, hourAgo).first()
    if ((recent?.n ?? 0) >= RATE_LIMIT) return plain(429, ERRORS.limit, { 'Retry-After': '3600' })
    await db.batch([
      db.prepare('UPDATE feedback SET visitor = NULL WHERE visitor IS NOT NULL AND created_at <= ?').bind(hourAgo),
      db.prepare('DELETE FROM feedback WHERE created_at < ?').bind(new Date(now - KEEP_MS).toISOString()),
      db.prepare('INSERT INTO feedback (created_at, source, rating, message, email, path, build, user_agent, screen, visitor, topic, response) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(new Date(now).toISOString(), v.source, v.rating, v.message, v.email, v.path, await liveBuild(request, env), userAgent, v.screen, visitor, v.topic, v.response),
    ])
  } catch {
    return plain(503, ERRORS.down)
  }
  return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}
