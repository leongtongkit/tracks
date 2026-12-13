import { sha256 } from './src/worker/room-protocol.ts'
export { LiveRoom } from './src/worker/live-room.ts'
export { LiveGate } from './src/worker/live-gate.ts'
import { handleFeedback } from './feedback-api.js'
import { handleCoffeeOrder, handleCoffeeWebhook } from './coffee-api.js'
import { redirectFor } from './site-redirect.js'

// EEA, UK and Switzerland, plus the EU's outermost regions and Åland, which Cloudflare reports under their own codes
export const EUROPE_COUNTRIES = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE GB CH AX GF GP MQ RE YT MF'.split(' '))
// A visitor whose country is unknown (none, XX) or hidden behind Tor (T1) gets the stricter European path
export function isEuropeVisitor(request) {
  const country = request.cf?.country
  return !country || country === 'XX' || country === 'T1' || EUROPE_COUNTRIES.has(country)
}

// Only the small player (/embed) may be framed by other sites; every other
// page may be framed only by freetracks.app itself.
export function pageHeaders(path, contentType) {
  if (path === '/embed' || path === '/embed.html') {
    return { 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': 'frame-ancestors *' }
  }
  if (contentType && contentType.toLowerCase().includes('text/html')) {
    return { 'Content-Security-Policy': "frame-ancestors 'self'", 'X-Frame-Options': 'SAMEORIGIN' }
  }
  return {}
}

// Redirect canonical HTTP and www requests to HTTPS, and old hosts to their
// current sites, tagging eligible direct visits to the old hosts.
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    // Host canonicalisation first (old hosts 301 onward, same path+query), so a
    // live room is only ever served from its canonical host; the ws:// handshake
    // follows the redirect with its query (the token) intact.
    const redirect = redirectFor(request.url, request.headers.get('Referer'), request.headers.get('User-Agent'))
    if (redirect) return new Response(null, { status: redirect.status, headers: { Location: redirect.location, ...redirect.headers } })
    const live = /^\/live\/([0-9A-HJKMNP-TV-Z]{8})$/.exec(url.pathname)
    if (live && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      return env.LIVE_ROOM.get(env.LIVE_ROOM.idFromName(live[1])).fetch(request)
    }
    if (url.pathname === '/api/live/room' && request.method === 'POST') {
      const origin = request.headers.get('Origin')
      if (origin && origin !== url.origin) return new Response('Forbidden', { status: 403 })
      const ipHash = await sha256(request.headers.get('CF-Connecting-IP') || 'unknown')
      const gate = await env.LIVE_GATE.get(env.LIVE_GATE.idFromName(ipHash)).fetch('https://live-gate/check')
      if (!gate.ok) return gate
      const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
      const bytes = crypto.getRandomValues(new Uint8Array(24))
      const code = Array.from(bytes.slice(0, 8), b => alphabet[b & 31]).join('')
      const token = Array.from(bytes.slice(8), b => b.toString(16).padStart(2, '0')).join('')
      const init = await env.LIVE_ROOM.get(env.LIVE_ROOM.idFromName(code)).fetch('https://live-room/init', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenHash: await sha256(token) }),
      })
      if (!init.ok) return new Response('room initialization failed', { status: 503 })
      return Response.json({ code, token }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (live && request.method === 'GET') {
      const assetUrl = new URL(request.url)
      assetUrl.pathname = '/live'
      assetUrl.search = ''
      const response = await env.ASSETS.fetch(new Request(assetUrl, request))
      const rewritten = new HTMLRewriter().on('#live-root', { element(element) { element.setAttribute('data-code', live[1]) } }).transform(response)
      const headers = new Headers(rewritten.headers)
      for (const [name, value] of Object.entries(pageHeaders(url.pathname, headers.get('content-type')))) headers.set(name, value)
      return new Response(rewritten.body, { status: rewritten.status, statusText: rewritten.statusText, headers })
    }
    if (url.pathname === '/api/feedback') return handleFeedback(request, env)
    if (url.pathname === '/api/coffee/webhook') return handleCoffeeWebhook(request, env)
    if (url.pathname === '/api/coffee/order') return handleCoffeeOrder(request, env)
    let response = await env.ASSETS.fetch(request)
    if (response.status === 200 && /text\/html/i.test(response.headers.get('content-type') || '') && isEuropeVisitor(request)) {
      response = new HTMLRewriter().on('html', { element(element) { element.setAttribute('data-eu', '1') } }).transform(response)
    }
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(pageHeaders(url.pathname, headers.get('content-type')))) headers.set(name, value)
    if (url.pathname === '/embed' || url.pathname === '/embed.html') headers.delete('X-Frame-Options')
    if (url.pathname.startsWith('/media/')) {
      if (url.pathname.endsWith('.vtt')) headers.set('Content-Type', 'text/vtt; charset=utf-8')
      if (response.status === 200) {
        headers.set('Accept-Ranges', 'bytes')
        const range = request.headers.get('Range')
        if (request.method === 'HEAD') return new Response(null, { status: response.status, statusText: response.statusText, headers })
        if (range !== null && !range.includes(',')) {
          const body = await response.arrayBuffer()
          const total = body.byteLength
          const match = /^bytes=(\d*)-(\d*)$/.exec(range)
          let start = 0
          let end = total - 1
          let valid = !!match && !!(match[1] || match[2]) && total > 0
          if (valid) {
            const size = BigInt(total)
            if (!match[1]) {
              const suffix = BigInt(match[2])
              valid = suffix > 0n
              start = suffix >= size ? 0 : Number(size - suffix)
            } else {
              const first = BigInt(match[1])
              const last = match[2] ? BigInt(match[2]) : size - 1n
              valid = first < size && first <= last
              if (valid) {
                start = Number(first)
                end = Number(last >= size ? size - 1n : last)
              }
            }
          }
          if (!valid) {
            headers.set('Content-Range', `bytes */${total}`)
            headers.set('Content-Length', '0')
            return new Response(null, { status: 416, headers })
          }
          headers.set('Content-Range', `bytes ${start}-${end}/${total}`)
          headers.set('Content-Length', String(end - start + 1))
          return new Response(body.slice(start, end + 1), { status: 206, headers })
        }
      }
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  },
}
