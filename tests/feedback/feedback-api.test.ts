// POST /api/feedback against a real SQLite database with the feedback schema, through the same
// worker entry the site runs.
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { ERRORS, HOUR_MS, KEEP_MS, MAX_MESSAGE, RATE_LIMIT, checkFeedback, handleFeedback } from '../../feedback-api.js'
import worker from '../../worker.js'

const SCHEMA = readFileSync(new URL('../../db/feedback.sql', import.meta.url), 'utf8')
const SALT = 'a-test-salt-of-some-length'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140 Safari/537.36'

/** The parts of a D1 binding the route uses, over node:sqlite. */
function d1(sqlite: DatabaseSync) {
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => (sqlite.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined) ?? null,
    run: async () => sqlite.prepare(sql).run(...(args as never[])),
  })
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (list: ReturnType<typeof statement>[]) => {
      sqlite.exec('BEGIN')
      try {
        for (const s of list) await s.run()
        sqlite.exec('COMMIT')
      } catch (e) {
        sqlite.exec('ROLLBACK')
        throw e
      }
    },
  }
}

let sqlite: DatabaseSync
let env: Record<string, unknown>
const rows = () => sqlite.prepare('SELECT * FROM feedback ORDER BY id').all() as Record<string, unknown>[]

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA)
  env = {
    FEEDBACK_DB: d1(sqlite),
    FEEDBACK_SALT: SALT,
    ASSETS: { fetch: async (req: Request) => (new URL(req.url).pathname === '/build.txt' ? new Response('abc123\n') : new Response('page', { headers: { 'content-type': 'text/html' } })) },
  }
})

function post(body: unknown, { ip = '203.0.113.7', origin = 'https://freetracks.app', type = 'application/json', ua = UA } = {}) {
  const headers: Record<string, string> = { 'Content-Type': type, 'CF-Connecting-IP': ip, 'User-Agent': ua }
  if (origin) headers.Origin = origin
  return new Request('https://freetracks.app/api/feedback', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
}

const send = (body: unknown, opts?: Parameters<typeof post>[1], now?: number) => (now === undefined ? worker.fetch(post(body, opts), env) : handleFeedback(post(body, opts), env, now))

describe('POST /api/feedback stores a message', () => {
  it('keeps the message, rating, email, page, build, browser, screen and time, and never the IP address', async () => {
    const res = await send({ source: 'button', rating: 'good', message: '  TEST love the drums  ', email: 'me@example.com', path: '/studio?x=1#song', screen: '1280x800', website: '' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    const [row] = rows()
    expect(row).toMatchObject({ source: 'button', rating: 'good', message: 'TEST love the drums', email: 'me@example.com', path: '/studio', build: 'abc123', user_agent: UA, screen: '1280x800' })
    expect(Date.now() - Date.parse(String(row.created_at))).toBeLessThan(5000)
    expect(String(row.visitor)).toMatch(/^[0-9a-f]{32}$/)
    expect(JSON.stringify(rows())).not.toContain('203.0.113.7')
  })

  it('a leaving-prompt answer needs only a face', async () => {
    expect((await send({ source: 'leave', rating: 'ok', path: '/studio', screen: '1440x900' })).status).toBe(200)
    expect(rows()[0]).toMatchObject({ source: 'leave', rating: 'ok', message: '', email: null })
  })

  it('sets no cookie', async () => {
    const res = await send({ message: 'TEST hello' })
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})

describe('form validation (server side)', () => {
  const cases: [string, unknown, keyof typeof ERRORS][] = [
    ['an empty message', { message: '   ' }, 'message'],
    ['no message at all', { rating: 'good' }, 'message'],
    ['a message over 2000 characters', { message: 'x'.repeat(MAX_MESSAGE + 1) }, 'long'],
    ['a bad email', { message: 'hi', email: 'not-an-email' }, 'email'],
    ['an unknown rating', { message: 'hi', rating: 'great' }, 'invalid'],
    ['an unknown source', { message: 'hi', source: 'popup' }, 'invalid'],
    ['an extra field', { message: 'hi', ip: '1.2.3.4' }, 'invalid'],
    ['a leaving answer with no face', { source: 'leave', message: 'bye' }, 'rating'],
    ['a list instead of an object', [], 'invalid'],
  ]
  for (const [name, body, error] of cases) {
    it(`refuses ${name} with a plain error`, async () => {
      const res = await send(body)
      expect(res.status).toBe(400)
      expect(res.headers.get('content-type')).toMatch(/^text\/plain/)
      expect(await res.text()).toBe(ERRORS[error])
      expect(rows()).toEqual([])
    })
  }

  it('accepts exactly 2000 characters', async () => {
    expect((await send({ message: 'x'.repeat(MAX_MESSAGE) })).status).toBe(200)
  })

  it('refuses a body that is not JSON', async () => {
    const res = await send('message=hi')
    expect(res.status).toBe(400)
    expect(await res.text()).toBe(ERRORS.invalid)
  })

  it('refuses another content type, another site, and other methods', async () => {
    expect((await send({ message: 'hi' }, { type: 'text/plain' })).status).toBe(415)
    const cross = await send({ message: 'hi' }, { origin: 'https://evil.example' })
    expect(cross.status).toBe(403)
    expect(await cross.text()).toBe(ERRORS.origin)
    const get = await worker.fetch(new Request('https://freetracks.app/api/feedback'), env)
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect(rows()).toEqual([])
  })

  it('cleans the page path and screen size it is given', () => {
    expect(checkFeedback({ message: 'hi', path: 'https://evil.example/x', screen: '<b>' }).value).toMatchObject({ path: '/', screen: '' })
    expect(checkFeedback({ message: 'hi', path: '/blog/808-vs-909-drum-machine', screen: '390x844' }).value).toMatchObject({ path: '/blog/808-vs-909-drum-machine', screen: '390x844' })
  })
})

describe('honeypot', () => {
  it('refuses a submission whose hidden field is filled in, and stores nothing', async () => {
    const res = await send({ message: 'Buy cheap things', website: 'https://spam.example' })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe(ERRORS.honeypot)
    expect(rows()).toEqual([])
  })
})

describe('rate limit', () => {
  it(`takes ${RATE_LIMIT} an hour from one visitor, then answers with the plain error`, async () => {
    for (let i = 0; i < RATE_LIMIT; i++) expect((await send({ message: `TEST ${i}` })).status).toBe(200)
    const res = await send({ message: 'TEST one too many' })
    expect(res.status).toBe(429)
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/)
    expect(await res.text()).toBe(ERRORS.limit)
    expect(rows()).toHaveLength(RATE_LIMIT)
    // someone else is not held back
    expect((await send({ message: 'TEST another visitor' }, { ip: '198.51.100.9' })).status).toBe(200)
  })

  it('lets the visitor send again an hour later, and clears their key from rows over an hour old', async () => {
    const start = Date.now()
    for (let i = 0; i < RATE_LIMIT; i++) await send({ message: `TEST ${i}` }, undefined, start)
    expect((await send({ message: 'TEST blocked' }, undefined, start + 60_000)).status).toBe(429)
    expect((await send({ message: 'TEST later' }, undefined, start + HOUR_MS + 1000)).status).toBe(200)
    const all = rows()
    expect(all.slice(0, RATE_LIMIT).every(r => r.visitor === null)).toBe(true)
    expect(all[RATE_LIMIT].visitor).not.toBeNull()
  })
})

describe('retention and set-up', () => {
  it('drops rows older than 12 months when a new one arrives', async () => {
    const start = Date.now()
    await send({ message: 'TEST old' }, undefined, start)
    await send({ message: 'TEST new' }, undefined, start + KEEP_MS + 1000)
    expect(rows().map(r => r.message)).toEqual(['TEST new'])
  })

  it('refuses to run without the store or a real salt', async () => {
    for (const missing of [{ FEEDBACK_DB: undefined }, { FEEDBACK_SALT: undefined }, { FEEDBACK_SALT: 'short' }]) {
      const res = await worker.fetch(post({ message: 'hi' }), { ...env, ...missing })
      expect(res.status).toBe(503)
      expect(await res.text()).toBe(ERRORS.down)
    }
  })

  it('leaves every other path to the site', async () => {
    const visitor = Object.assign(new Request('https://freetracks.app/studio'), { cf: { country: 'US' } })
    const res = await worker.fetch(visitor, env)
    expect(await res.text()).toBe('page')
  })
})

describe('topics and response pairing', () => {
  const response = 'b1f9eb19-c3f5-4c95-92c5-fc75155c1c10'
  const face = { source: 'leave', rating: 'good', message: '', response }
  it('accepts topics and UUID v4 response ids, and refuses invalid values', async () => {
    for (const topic of ['broken', 'feature', 'easier', 'other']) expect(checkFeedback({ message: 'hi', topic, response }).value?.topic).toBe(topic)
    for (const topic of ['unknown', null, 1]) expect(checkFeedback({ message: 'hi', topic }).error).toBe('invalid')
    for (const id of ['not-a-uuid', 'b1f9eb19-c3f5-1c95-92c5-fc75155c1c10', null]) expect(checkFeedback({ message: 'hi', response: id }).error).toBe('invalid')
  })
  it('updates a recent empty response even when the visitor is at the rate limit', async () => {
    const now = Date.now()
    await send(face, undefined, now)
    for (let i = 0; i < RATE_LIMIT - 1; i++) await send({ message: `test ${i}` }, undefined, now)
    expect((await send({ ...face, message: 'Idea', topic: 'feature', email: 'test@example.com', rating: 'ok' }, undefined, now + 1000)).status).toBe(200)
    expect(rows()).toHaveLength(RATE_LIMIT)
    expect(rows()[0]).toMatchObject({ message: 'Idea', topic: 'feature', email: 'test@example.com', rating: 'ok', response })
    expect((await send({ message: 'extra' }, undefined, now + 1000)).status).toBe(429)
  })
  it.each(['different visitor', 'old response', 'message already set'])('inserts for %s', async reason => {
    const now = Date.now()
    await send(reason === 'message already set' ? { ...face, message: 'first' } : face, undefined, now)
    const opts = reason === 'different visitor' ? { ip: '198.51.100.9' } : undefined
    const later = now + (reason === 'old response' ? 30 * 60_000 + 1 : 1000)
    expect((await send({ ...face, message: 'second' }, opts, later)).status).toBe(200)
    expect(rows()).toHaveLength(2)
  })
})
