import { readFileSync } from 'node:fs'
import type { Browser, BrowserContext, Page, Route } from '@playwright/test'
import { TRACKS_URL, expect, test } from './fixtures'

// Visitors in the EEA, the UK and Switzerland get Google's own consent message (served by the AdSense
// tag) instead of ours, and it decides ads and analytics there; everyone else keeps our notice. A
// decline anywhere means no ad request. The worker marks a European visitor's page <html data-eu="1">
// from the visitor's country; here the test marks it itself and stands in for Google's message with a
// fake consent tool on the AdSense address, so the whole path runs on any host (staging strips the
// AdSense meta and ads.js, so the test puts them back the way the live page has them).

const PAGE = '/about'
const ADS_JS = readFileSync(new URL('../public/ads.js', import.meta.url), 'utf8')
const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
]

// Google's consent tool, reduced to what the page talks to: __tcfapi listeners and the revocation entry.
const FAKE_CMP = `
  (function () {
    var cbs = [];
    window.__tcfapi = function (cmd, version, cb) { if (cmd === 'addEventListener') cbs.push(cb) };
    window.__cmpListeners = function () { return cbs.length };
    window.__cmp = function (status, consent, gdprApplies) {
      cbs.forEach(function (cb) { cb({ gdprApplies: gdprApplies !== false, eventStatus: status, purpose: { consents: { 1: consent } } }, true) });
    };
    window.googlefc = { showRevocationMessage: function () { window.__revocations = (window.__revocations || 0) + 1 } };
  })();`

async function visitor(browser: Browser, viewport: { width: number; height: number }, europe: boolean): Promise<{ context: BrowserContext; page: Page; adsense: string[]; errors: string[] }> {
  const context = await browser.newContext({ viewport })
  const adsense: string[] = []
  await context.addInitScript(() => {
    // Zaraz is stripped on staging and absent locally: record what consent.js grants it
    const w = window as unknown as Record<string, unknown>
    w.zaraz = { consent: { APIReady: true, purposes: { a1: { name: 'Analytics' } }, set: (p: Record<string, boolean>) => { w.__zaraz = p }, sendQueuedEvents() {} } }
  })
  // Playwright tries the most recently added route first: the catch-all goes in before the AdSense one
  await context.route(url => url.hostname !== new URL(TRACKS_URL).hostname && url.protocol.startsWith('http'), route => route.fulfill({ status: 200, body: '' }))
  await context.route(url => url.hostname.endsWith('googlesyndication.com'), route => {
    adsense.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_CMP })
  })
  // Firefox asks for zstd, which the test runner cannot decode: fetch the real files uncompressed
  const plain = (route: Route) => route.fetch({ headers: { ...route.request().headers(), 'accept-encoding': 'identity' } })
  await context.route(`${TRACKS_URL}/ads.js`, async route => {
    const real = await plain(route)
    return real.ok() ? route.fulfill({ response: real }) : route.fulfill({ status: 200, contentType: 'application/javascript', body: ADS_JS })
  })
  await context.route(`${TRACKS_URL}${PAGE}`, async route => {
    const real = await plain(route)
    let body = await real.text()
    if (!body.includes('google-adsense-account')) body = body.replace('<head>', '<head>\n    <meta name="google-adsense-account" content="ca-pub-4201800488909351" />')
    if (!body.includes('/ads.js')) body = body.replace('<script src="/consent.js" defer></script>', '<script src="/consent.js" defer></script>\n    <script src="/ads.js" defer></script>')
    if (europe) body = body.replace('<html lang="en">', '<html lang="en" data-eu="1">')
    return route.fulfill({ response: real, body })
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(PAGE)
  return { context, page, adsense, errors }
}

/** ocari-style consent-mode string from the page's own dataLayer: G1<ads><analytics>, 1 = granted. */
const consentString = (page: Page): Promise<string> => page.evaluate(() => {
  const state: Record<string, string> = {}
  for (const e of ((window as unknown as { dataLayer?: unknown[] }).dataLayer || []) as ArrayLike<unknown>[]) {
    if (e && e[0] === 'consent' && typeof e[2] === 'object') Object.assign(state, e[2])
  }
  if (!state.ad_storage) return 'none'
  return `G1${state.ad_storage === 'granted' ? 1 : 0}${state.analytics_storage === 'granted' ? 1 : 0}`
})
const paused = (page: Page): Promise<unknown> => page.evaluate(() => (window as unknown as { adsbygoogle?: { pauseAdRequests?: number } }).adsbygoogle?.pauseAdRequests)
const zaraz = (page: Page): Promise<unknown> => page.evaluate(() => (window as unknown as { __zaraz?: Record<string, boolean> }).__zaraz?.a1)

for (const size of SIZES) {
  test.describe(`consent, ${size.name}`, () => {
    test('a European visitor gets Google\'s message, never ours, and consent there turns ads and analytics on', async ({ browser }) => {
      const { context, page, adsense, errors } = await visitor(browser, size.viewport, true)
      await expect.poll(() => adsense.length).toBe(1)
      await expect.poll(() => page.evaluate(() => (window as unknown as { __cmpListeners?: () => number }).__cmpListeners?.() ?? 0)).toBe(1)
      expect(await consentString(page)).toBe('G100')
      expect(await paused(page)).toBe(1)
      await page.evaluate(() => (window as unknown as { __cmp: (s: string, c: boolean) => void }).__cmp('useractioncomplete', true))
      await expect.poll(() => consentString(page)).toBe('G111')
      await expect.poll(() => paused(page)).toBe(0)
      expect(await zaraz(page)).toBe(true)
      await page.waitForTimeout(1500)
      await expect(page.locator('#consent-mod')).toHaveCount(0)
      expect(errors).toEqual([])
      await context.close()
    })

    test('a European decline requests no ad, keeps analytics off, and Cookie settings opens Google\'s message', async ({ browser }) => {
      const { context, page, errors } = await visitor(browser, size.viewport, true)
      await expect.poll(() => page.evaluate(() => (window as unknown as { __cmpListeners?: () => number }).__cmpListeners?.() ?? 0)).toBe(1)
      await page.evaluate(() => (window as unknown as { __cmp: (s: string, c: boolean) => void }).__cmp('useractioncomplete', false))
      await expect.poll(() => zaraz(page)).toBe(false)
      expect(await consentString(page)).toBe('G100')
      expect(await paused(page)).toBe(1)
      await page.locator('footer [data-cookie-settings]').click()
      await expect.poll(() => page.evaluate(() => (window as unknown as { __revocations?: number }).__revocations ?? 0)).toBe(1)
      await expect(page.locator('#consent-mod')).toHaveCount(0)
      expect(errors).toEqual([])
      await context.close()
    })

    test('everyone else gets our notice; decline contacts no ad network, allow loads ads unpaused', async ({ browser }) => {
      const { context, page, adsense, errors } = await visitor(browser, size.viewport, false)
      await expect(page.locator('#consent-mod')).toBeVisible()
      expect(adsense).toEqual([])
      await page.locator('#consent-mod .cm-no').click()
      await page.waitForTimeout(1000)
      expect(adsense).toEqual([])
      expect(await zaraz(page)).toBe(false)
      await page.locator('footer [data-cookie-settings]').click()
      await page.locator('#consent-mod .cm-yes').click()
      await expect.poll(() => adsense.length).toBe(1)
      expect(await paused(page)).toBeUndefined()
      expect(await zaraz(page)).toBe(true)
      expect(errors).toEqual([])
      await context.close()
    })
  })
}
