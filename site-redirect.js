// Shared by worker.js and synth-worker.js: decides which requests get a 301 and where to.
// Old addresses redirect to the current sites; a visit typed or bookmarked there (no outside
// Referer, no utm_ already, not a crawler) gets utm_source=<old host>&utm_medium=redirect so
// analytics can tell it apart from a direct visit. http on the current sites is upgraded to https.
export const oldHosts = new Map([
  ['tracks.ocari.co', 'freetracks.app'],
  ['tracks.jfound.net', 'freetracks.app'],
  ['synth.ocari.co', 'synth.freetracks.app'],
  ['synth.jfound.net', 'synth.freetracks.app'],
])

// Search engines and link previews get the clean address, so they never index a tagged URL.
const CRAWLER = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|whatsapp|telegram|discord|slack/i

export function redirectFor(requestUrl, referer, userAgent) {
  const url = new URL(requestUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  const oldHost = url.hostname
  const target = oldHosts.get(oldHost)
  if (target) {
    let internalReferer = !referer
    if (referer) {
      try { internalReferer = new URL(referer).hostname === oldHost } catch { internalReferer = false }
    }
    const hasUtm = [...url.searchParams.keys()].some(name => name.startsWith('utm_'))
    const crawler = CRAWLER.test(userAgent || '')
    url.protocol = 'https:'
    url.hostname = target
    if (internalReferer && !hasUtm && !crawler) {
      url.search += `${url.search ? '&' : '?'}utm_source=${oldHost}&utm_medium=redirect`
    }
    return { location: url.toString(), status: 301, headers: { 'Cache-Control': 'private, no-store', Vary: 'Referer, User-Agent' } }
  }

  if (url.hostname === 'www.freetracks.app') {
    url.protocol = 'https:'
    url.hostname = 'freetracks.app'
  } else if (url.protocol === 'http:' && ['freetracks.app', 'synth.freetracks.app'].includes(url.hostname)) {
    url.protocol = 'https:'
  } else {
    return null
  }
  return { location: url.toString(), status: 301, headers: {} }
}
