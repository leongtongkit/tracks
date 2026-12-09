import { handleFeedback } from './feedback-api.js'
import { handleCoffeeOrder, handleCoffeeWebhook } from './coffee-api.js'
import { redirectFor } from './site-redirect.js'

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
    const redirect = redirectFor(request.url, request.headers.get('Referer'), request.headers.get('User-Agent'))
    if (redirect) return new Response(null, { status: redirect.status, headers: { Location: redirect.location, ...redirect.headers } })
    const url = new URL(request.url)
    if (url.pathname === '/api/feedback') return handleFeedback(request, env)
    if (url.pathname === '/api/coffee/webhook') return handleCoffeeWebhook(request, env)
    if (url.pathname === '/api/coffee/order') return handleCoffeeOrder(request, env)
    const response = await env.ASSETS.fetch(request)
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
