import { readFileSync } from 'node:fs'
import { createHmac, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { COFFEE_LINK, verifyStripeSignature } from '../../coffee-api.js'
import worker from '../../worker.js'

const schema = readFileSync(new URL('../../db/coffee.sql', import.meta.url), 'utf8')
const secret = `whsec_test_${randomBytes(16).toString('hex')}`
const session = 'cs_test_12345678abcdefgh'
let sqlite: DatabaseSync
let env: Record<string, unknown>

function d1(db: DatabaseSync) {
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
    run: async () => db.prepare(sql).run(...(args as never[])),
  })
  return { prepare: (sql: string) => statement(sql) }
}
const rows = () => sqlite.prepare('SELECT * FROM coffee_orders').all()
const event = () => ({
  id: 'evt_test123', type: 'checkout.session.completed', created: 1700000000, livemode: false,
  data: { object: { id: session, payment_link: COFFEE_LINK, payment_status: 'paid', amount_total: 500, currency: 'usd' } },
})
function signature(body: string, key = secret, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex')}`
}
async function send(body: string, sig: string | null = signature(body), overrides = {}) {
  const headers = new Headers()
  if (sig !== null) headers.set('Stripe-Signature', sig)
  return worker.fetch(new Request('https://freetracks.app/api/coffee/webhook', { method: 'POST', headers, body }), { ...env, ...overrides })
}
const lookup = (id: string) => worker.fetch(new Request(`https://freetracks.app/api/coffee/order?session=${id}`), env)

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(schema)
  env = { FEEDBACK_DB: d1(sqlite), STRIPE_WEBHOOK_SECRET: secret }
})

describe('coffee webhook', () => {
  it('stores the order and ignores a redelivery', async () => {
    const body = JSON.stringify(event())
    expect(await (await send(body)).json()).toEqual({ received: true })
    expect((await send(body)).status).toBe(200)
    expect(rows()).toEqual([{ session_id: session, event_id: 'evt_test123', created_at: '2023-11-14T22:13:20.000Z', amount: 500, currency: 'usd', amount_usd: 500, quantity: 1, livemode: 0 }])
  })
  it('rejects invalid signatures and stale timestamps', async () => {
    const body = JSON.stringify(event())
    for (const [payload, sig] of [[body, signature(body, 'wrong')], [body + ' ', signature(body)], [body, null], [body, signature(body, secret, Math.floor(Date.now() / 1000) - 600)]] as const) {
      expect((await send(payload, sig)).status).toBe(400)
    }
    expect(rows()).toEqual([])
  })
  it('accepts any matching v1 and enforces the tolerance boundary', async () => {
    const body = '{}'
    const timestamp = 1700000000
    const sig = signature(body, secret, timestamp)
    expect(await verifyStripeSignature(body, `${sig},v1=${'0'.repeat(64)},v0=abc`, secret, timestamp + 300)).toBe(true)
    expect(await verifyStripeSignature(body, sig, secret, timestamp + 301)).toBe(false)
  })
  it('acknowledges unrelated events without storing them', async () => {
    const otherLink = event(); otherLink.data.object.payment_link = 'plink_other'
    const unpaid = event(); unpaid.data.object.payment_status = 'unpaid'
    const otherType = event(); otherType.type = 'checkout.session.expired'
    for (const value of [otherLink, unpaid, otherType]) expect((await send(JSON.stringify(value))).status).toBe(200)
    expect(rows()).toEqual([])
  })
  it('records converted USD amounts and serves the order', async () => {
    const value = event()
    const object = { ...value.data.object, currency: 'hkd', amount_total: 7800, currency_conversion: { source_currency: 'usd', amount_total: 1000 } }
    expect((await send(JSON.stringify({ ...value, data: { object } }))).status).toBe(200)
    expect(rows()[0]).toMatchObject({ amount: 7800, currency: 'hkd', amount_usd: 1000, quantity: 2 })
    const response = await lookup(session)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ order: { id: session, quantity: 2, value: 10, currency: 'USD' } })
  })
  it('uses one coffee when the USD amount is unknown', async () => {
    const value = event(); value.data.object.currency = 'hkd'; value.data.object.amount_total = 3900
    await send(JSON.stringify(value))
    expect(rows()[0]).toMatchObject({ amount_usd: null, quantity: 1 })
    expect(await (await lookup(session)).json()).toEqual({ order: { id: session, quantity: 1, value: 5, currency: 'USD' } })
  })
  it('checks lookup IDs and disables caching on errors', async () => {
    const missing = await lookup('cs_live_12345678')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ order: null })
    const bad = await lookup('bad')
    expect(bad.status).toBe(400)
    for (const response of [missing, bad]) expect(response.headers.get('cache-control')).toBe('no-store')
  })
  it('stores no personal data columns', () => {
    const columns = sqlite.prepare('PRAGMA table_info(coffee_orders)').all().map(column => String(column.name))
    expect(columns.some(column => /name|email|customer|card|address/i.test(column))).toBe(false)
  })
  it('handles unavailable services, methods, oversized bodies and database errors', async () => {
    const body = JSON.stringify(event())
    expect((await send(body, signature(body), { STRIPE_WEBHOOK_SECRET: undefined })).status).toBe(503)
    expect((await send(body, signature(body), { FEEDBACK_DB: undefined })).status).toBe(503)
    expect((await send('x'.repeat(256 * 1024 + 1))).status).toBe(413)
    expect((await send(body, signature(body), { FEEDBACK_DB: { prepare: () => { throw new Error('down') } } })).status).toBe(500)
    expect((await worker.fetch(new Request('https://freetracks.app/api/coffee/webhook'), env)).status).toBe(405)
    expect((await worker.fetch(new Request('https://freetracks.app/api/coffee/order', { method: 'POST' }), env)).status).toBe(405)
    expect((await worker.fetch(new Request('https://freetracks.app/api/coffee/order'), {})).status).toBe(503)
  })
})
