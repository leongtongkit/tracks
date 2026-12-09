// Serve the synth page and redirect canonical HTTP, www, and old-host requests
// to their current HTTPS sites, tagging eligible direct visits to old hosts.
import { redirectFor } from './site-redirect.js'

export default {
  async fetch(request, env) {
    const redirect = redirectFor(request.url, request.headers.get('Referer'), request.headers.get('User-Agent'))
    if (redirect) return new Response(null, { status: redirect.status, headers: { Location: redirect.location, ...redirect.headers } })
    const url = new URL(request.url)
    if (url.pathname === '/' || url.pathname === '/index.html') {
      // '/synth' is the canonical asset path (html_handling strips '.html');
      // rewriting straight to it avoids a 307 bounce on the root
      url.pathname = '/synth'
      return env.ASSETS.fetch(new Request(url, request))
    }
    return env.ASSETS.fetch(request)
  },
}
