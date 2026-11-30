import type { Page } from '@playwright/test'
import { TRACKS_URL, expect, openStudio, test } from './fixtures'

type Call = { method: string; name: string; props: Record<string, any> }
async function setup(page: Page, allow = true) {
  await page.addInitScript(analytics => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: unknown[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = {
      track: (name: string, props: unknown) => w.__calls.push({ method: 'track', name, props }),
      ecommerce: (name: string, props: unknown) => w.__calls.push({ method: 'ecommerce', name, props }),
      consent: { APIReady: true },
    }
  }, allow)
}
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls)
const id = 'cs_test_abc12345'

test('coffee click starts checkout', async ({ page }) => {
  await setup(page)
  await openStudio(page)
  await page.getByRole('link', { name: /^Buy (the creator|me) a coffee$/ }).first().click()
  await expect.poll(async () => (await calls(page)).filter(c => c.name === 'Checkout Started')).toHaveLength(1)
  expect((await calls(page)).find(c => c.name === 'Checkout Started')).toMatchObject({ method: 'ecommerce', props: { value: 5, currency: 'USD', products: [{ product_id: 'coffee' }] } })
})

test('records a confirmed order once across reloads', async ({ page }) => {
  await setup(page)
  let requests = 0
  await page.route('**/api/coffee/order?*', route => {
    requests++
    return route.fulfill(requests === 1 ? { status: 404, json: { order: null } } : { status: 200, json: { order: { id, quantity: 2, value: 10, currency: 'USD' } } })
  })
  await page.goto(`${TRACKS_URL}/thanks?session_id=${id}`)
  await expect.poll(async () => (await calls(page)).filter(c => c.name === 'Order Completed'), { timeout: 8000 }).toHaveLength(1)
  expect((await calls(page)).find(c => c.name === 'Order Completed')).toMatchObject({ method: 'ecommerce', props: { order_id: id, revenue: 10, products: [{ quantity: 2 }] } })
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tracks.coffee.v1') || '[]'))).toContain(id)
  await page.reload()
  await expect.poll(() => requests).toBeGreaterThanOrEqual(3)
  expect(await calls(page)).toEqual([])
})

test('declined analytics sends no calls', async ({ page }) => {
  await setup(page, false)
  await page.route('**/api/coffee/order?*', route => route.fulfill({ status: 200, json: { order: { id, quantity: 2, value: 10, currency: 'USD' } } }))
  await page.goto(`${TRACKS_URL}/thanks?session_id=${id}`)
  await expect(page.getByRole('heading', { name: 'Thank you for the coffee!' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tracks.coffee.v1'))).not.toBeNull()
  expect(await calls(page)).toEqual([])
})

test('thank-you without a session does not look up an order', async ({ page }) => {
  await setup(page)
  let requests = 0
  await page.route('**/api/coffee/order?*', route => { requests++; return route.fulfill({ status: 500 }) })
  await page.goto(`${TRACKS_URL}/thanks`)
  await expect(page.getByRole('heading', { name: 'Thank you for the coffee!' })).toBeVisible()
  expect(requests).toBe(0)
})
