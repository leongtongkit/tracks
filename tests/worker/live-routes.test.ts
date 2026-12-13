import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from '../../worker.js'

function bindings(gateResponse = new Response('ok'), initResponse = new Response(null, { status: 201 })) {
  const names: string[] = []
  const requests: (Request | string)[] = []
  const upgradeResponse = new Response('upgraded')
  return {
    names, requests, upgradeResponse,
    env: {
      LIVE_GATE: { idFromName: (name: string) => name, get: () => ({ fetch: async () => gateResponse }) },
      LIVE_ROOM: {
        idFromName: (name: string) => { names.push(name); return name },
        get: () => ({ fetch: async (request: Request | string) => { requests.push(request); return typeof request === 'string' ? initResponse : upgradeResponse } }),
      },
      ASSETS: { fetch: async () => new Response('<div id="live-root"></div>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) },
    },
  }
}

// a visitor outside Europe, so plain pages pass through untouched (an unknown country takes the European path)
const request = (path: string, init?: RequestInit) => Object.assign(new Request(`https://freetracks.app${path}`, init), { cf: { country: 'US' } })

afterEach(() => vi.unstubAllGlobals())

describe('live routes', () => {
  it('passes valid websocket upgrades to the named room only', async () => {
    const { env, names, requests, upgradeResponse } = bindings()
    const upgrade = { headers: { Upgrade: 'websocket' } }
    const req = request('/live/01234567', upgrade)
    expect(await worker.fetch(req, env)).toBe(upgradeResponse)
    expect(names).toEqual(['01234567'])
    expect(requests).toEqual([req])
    await worker.fetch(request('/live/012345678', upgrade), env)
    await worker.fetch(request('/live/abcdefgh', upgrade), env)
    expect(names).toEqual(['01234567'])
  })

  it('creates a room with a private token and no-store response', async () => {
    const { env, names, requests } = bindings()
    const response = await worker.fetch(request('/api/live/room', { method: 'POST', headers: { Origin: 'https://freetracks.app' } }), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = await response.json() as { code: string; token: string }
    expect(body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    expect(body.token).toMatch(/^[0-9a-f]{32}$/)
    expect(names).toEqual([body.code])
    expect(requests).toEqual(['https://live-room/init'])
  })

  it('passes through the gate response and reports initialization failure', async () => {
    const limited = new Response('limited', { status: 429 })
    const gate = bindings(limited)
    expect(await worker.fetch(request('/api/live/room', { method: 'POST' }), gate.env)).toBe(limited)
    expect(gate.names).toEqual([])
    const failed = bindings(new Response('ok'), new Response('failed', { status: 500 }))
    expect((await worker.fetch(request('/api/live/room', { method: 'POST' }), failed.env)).status).toBe(503)
  })

  it('rejects cross-origin creation before reaching the gate', async () => {
    const { env, names } = bindings()
    const response = await worker.fetch(request('/api/live/room', { method: 'POST', headers: { Origin: 'https://evil.example' } }), env)
    expect(response.status).toBe(403)
    expect(names).toEqual([])
  })

  it('injects the room code into the HTML and applies page security headers', async () => {
    class Rewriter {
      private handler!: { element: (element: { setAttribute: (name: string, value: string) => void }) => void }
      on(_selector: string, handler: typeof this.handler) { this.handler = handler; return this }
      transform(response: Response) {
        let attribute = ''
        this.handler.element({ setAttribute: (name, value) => { attribute = ` ${name}="${value}"` } })
        const stream = response.body!.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream({ transform(chunk, controller) { controller.enqueue(chunk.replace('<div id="live-root"', `<div id="live-root"${attribute}`)) } })).pipeThrough(new TextEncoderStream())
        return new Response(stream, response)
      }
    }
    vi.stubGlobal('HTMLRewriter', Rewriter)
    const response = await worker.fetch(request('/live/01234567'), bindings().env)
    expect(await response.text()).toContain('data-code="01234567"')
    expect(response.headers.get('X-Frame-Options')).toBe('SAMEORIGIN')
    expect(response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'self'")
  })
})
