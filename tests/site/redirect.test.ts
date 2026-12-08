import { describe, expect, it } from 'vitest'
import { redirectFor } from '../../site-redirect.js'
import worker from '../../worker.js'
import synthWorker from '../../synth-worker.js'

const oldHosts = [
  ['tracks.ocari.co', 'freetracks.app'],
  ['tracks.jfound.net', 'freetracks.app'],
  ['synth.ocari.co', 'synth.freetracks.app'],
  ['synth.jfound.net', 'synth.freetracks.app'],
]
const oldHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Referer, User-Agent' }

describe('site redirects', () => {
  it('upgrades canonical HTTP and leaves canonical HTTPS alone', () => {
    expect(redirectFor('http://freetracks.app/studio?x=1')).toEqual({ location: 'https://freetracks.app/studio?x=1', status: 301, headers: {} })
    expect(redirectFor('http://synth.freetracks.app/')).toEqual({ location: 'https://synth.freetracks.app/', status: 301, headers: {} })
    expect(redirectFor('https://freetracks.app/studio')).toBeNull()
    expect(redirectFor('https://synth.freetracks.app/')).toBeNull()
  })

  it('leaves local, staging, and unrelated hosts alone', () => {
    for (const url of ['http://localhost:8787/', 'http://127.0.0.1:8788/', 'https://tracks-jfound-staging.leongtongkit.workers.dev/', 'http://example.com/']) expect(redirectFor(url)).toBeNull()
  })

  it('redirects www without tagging', () => {
    for (const protocol of ['http', 'https']) expect(redirectFor(`${protocol}://www.freetracks.app/blog?x=1`)).toEqual({ location: 'https://freetracks.app/blog?x=1', status: 301, headers: {} })
  })

  it('tags direct visits to each old host and preserves query order', () => {
    for (const [host, target] of oldHosts) {
      for (const protocol of ['http', 'https']) {
        expect(redirectFor(`${protocol}://${host}/blog/x?lang=fr&x=a%20b`)).toEqual({ location: `https://${target}/blog/x?lang=fr&x=a%20b&utm_source=${host}&utm_medium=redirect`, status: 301, headers: oldHeaders })
      }
      expect(redirectFor(`https://${host}/`, `https://${host}/previous`)?.location).toBe(`https://${target}/?utm_source=${host}&utm_medium=redirect`)
    }
  })

  it('keeps outside referrals, existing UTM parameters, and crawler requests clean', () => {
    const url = 'https://tracks.jfound.net/blog/x?lang=fr'
    for (const referer of ['https://www.google.com/', 'https://chatgpt.com/', 'https://freetracks.app/', 'https://synth.freetracks.app/', 'invalid']) {
      expect(redirectFor(url, referer)?.location).toBe('https://freetracks.app/blog/x?lang=fr')
    }
    expect(redirectFor('https://tracks.jfound.net/blog/x?x=a%20b&utm_campaign=x&y=2')?.location).toBe('https://freetracks.app/blog/x?x=a%20b&utm_campaign=x&y=2')
    expect(redirectFor(url, null, 'Googlebot')?.location).toBe('https://freetracks.app/blog/x?lang=fr')
  })

  it('returns redirects through both workers before accessing assets', async () => {
    const tagged = await worker.fetch(new Request('https://tracks.ocari.co/blog?lang=fr'), {})
    expect(tagged.status).toBe(301)
    expect(tagged.headers.get('Location')).toBe('https://freetracks.app/blog?lang=fr&utm_source=tracks.ocari.co&utm_medium=redirect')
    expect(tagged.headers.get('Cache-Control')).toBe('private, no-store')
    expect(tagged.headers.get('Vary')).toBe('Referer, User-Agent')
    const clean = await synthWorker.fetch(new Request('https://synth.ocari.co/', { headers: { Referer: 'https://www.google.com/' } }), {})
    expect(clean.status).toBe(301)
    expect(clean.headers.get('Location')).toBe('https://synth.freetracks.app/')
    expect(clean.headers.get('Vary')).toBe('Referer, User-Agent')
  })
})
