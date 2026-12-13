import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { EUROPE_COUNTRIES, isEuropeVisitor } from '../../worker.js'

const html = '<!doctype html><html><head></head><body>hello</body></html>'
class Rewriter {
  handler!: { element: (element: { setAttribute: (name: string, value: string) => void }) => void }
  on(selector: string, handler: typeof this.handler) { expect(selector).toBe('html'); this.handler = handler; return this }
  transform(response: Response) {
    let attr = ''
    this.handler.element({ setAttribute: (name, value) => { attr = ` ${name}="${value}"` } })
    const stream = response.body!.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream({ transform(chunk, controller) { controller.enqueue(chunk.replace('<html', `<html${attr}`)) } })).pipeThrough(new TextEncoderStream())
    return new Response(stream, response)
  }
}
afterEach(() => vi.unstubAllGlobals())

describe('European region tag', () => {
  it.each(['DE', 'GB', 'CH', 'AX', 'GF', 'GP', 'MQ', 'RE', 'YT', 'MF'])('tags HTML for %s', async (country) => {
    vi.stubGlobal('HTMLRewriter', Rewriter)
    const req = Object.assign(new Request('https://freetracks.app/'), { cf: { country } })
    const response = await worker.fetch(req, { ASSETS: { fetch: async () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }) } })
    expect(await response.text()).toContain('<html data-eu="1"')
    expect(response.headers.get('X-Frame-Options')).toBe('SAMEORIGIN')
    expect(isEuropeVisitor(req)).toBe(true)
    expect(EUROPE_COUNTRIES.has(country)).toBe(true)
  })
  it.each([undefined, 'XX', 'T1'])('treats an unknown country (%s) as European', async (country) => {
    vi.stubGlobal('HTMLRewriter', Rewriter)
    const req = new Request('https://freetracks.app/')
    if (country) Object.assign(req, { cf: { country } })
    const response = await worker.fetch(req, { ASSETS: { fetch: async () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }) } })
    expect(await response.text()).toContain('<html data-eu="1"')
    expect(isEuropeVisitor(req)).toBe(true)
  })
  it.each([{ country: 'US', type: 'text/html' }, { country: 'JP', type: 'text/html' }, { country: 'DE', type: 'text/css' }, { country: 'DE', type: 'text/html', status: 404 }])('leaves other responses untouched: %o', async ({ country, type, status }) => {
    const rewrite = vi.fn(() => { throw new Error('unexpected rewrite') })
    vi.stubGlobal('HTMLRewriter', rewrite)
    const req = new Request('https://freetracks.app/asset')
    if (country) Object.assign(req, { cf: { country } })
    const response = await worker.fetch(req, { ASSETS: { fetch: async () => new Response(html, { status: status || 200, headers: { 'content-type': type } }) } })
    expect(await response.text()).toBe(html)
    expect(rewrite).not.toHaveBeenCalled()
  })
})
