// Loads the live /about page as a European visitor (the worker marks such a page <html data-eu="1">
// from the visitor's country; this runner is not in Europe, so the script adds the mark itself) with
// Google's real AdSense tag, and records whether Google's consent message appears, what the page does
// before a choice, and whether declining in Google's message leads to any ad request.
// Writes screenshots, network logs and report.json to consent-check/.
import { chromium } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'

const PAGE = 'https://freetracks.app/about?fc=alwaysshow&fctype=gdpr'
const OUT = 'consent-check'
const AD_REQUEST = /\/pagead\/ads\?|googleads\.g\.doubleclick\.net\/pagead\/|\/pagead\/adview|securepubads\.g\.doubleclick\.net/
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch()
const report = {}
for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  const t0 = Date.now()
  const log = []
  page.on('request', r => log.push({ t: Date.now() - t0, method: r.method(), url: r.url() }))
  page.on('response', r => { const e = log.findLast(x => x.url === r.url()); if (e) e.status = r.status() })
  await page.route(url => url.href.startsWith('https://freetracks.app/about'), async route => {
    const res = await route.fetch()
    const body = (await res.text()).replace(/<html([^>]*)>/, (m, a) => (a.includes('data-eu') ? m : `<html${a} data-eu="1">`))
    await route.fulfill({ response: res, body })
  })
  await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
  const r = { viewport: name }
  r.dataEu = await page.evaluate(() => document.documentElement.getAttribute('data-eu'))
  r.tcfapi = await page.waitForFunction(() => typeof window.__tcfapi === 'function', null, { timeout: 15000 }).then(() => true, () => false)
  r.googleMessage = await page.locator('.fc-consent-root').first().waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)
  r.ourPanel = await page.locator('#consent-mod').isVisible()
  r.pauseBeforeChoice = await page.evaluate(() => window.adsbygoogle && window.adsbygoogle.pauseAdRequests)
  r.adRequestsBeforeChoice = log.filter(e => AD_REQUEST.test(e.url)).map(e => e.url.slice(0, 160))
  await page.screenshot({ path: `${OUT}/${name}-before-choice.png` })
  if (r.googleMessage) {
    const decline = page.locator('.fc-cta-do-not-consent').first()
    r.declineButton = await decline.isVisible()
    if (r.declineButton) {
      const clickedAt = Date.now() - t0
      await decline.click()
      await page.waitForTimeout(10000)
      r.messageGoneAfterDecline = !(await page.locator('.fc-consent-root .fc-dialog').first().isVisible().catch(() => false))
      r.adRequestsAfterDecline = log.filter(e => e.t >= clickedAt && AD_REQUEST.test(e.url)).map(e => e.url.slice(0, 160))
      r.pauseAfterDecline = await page.evaluate(() => window.adsbygoogle && window.adsbygoogle.pauseAdRequests)
      r.ourPanelAfterDecline = await page.locator('#consent-mod').isVisible()
      await page.screenshot({ path: `${OUT}/${name}-after-decline.png` })
    }
  }
  r.googleHosts = [...new Set(log.map(e => new URL(e.url).hostname).filter(h => /google|doubleclick|gstatic/.test(h)))]
  r.consentMessageRequests = log.filter(e => /fundingchoicesmessages\.google\.com/.test(e.url)).map(e => `${e.status ?? '-'} ${e.url.slice(0, 160)}`)
  writeFileSync(`${OUT}/${name}-network.json`, JSON.stringify(log, null, 1))
  report[name] = r
  await context.close()
}
await browser.close()
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))

const runs = Object.values(report)
const shown = runs.filter(r => r.googleMessage)
const good = r => r.tcfapi && !r.ourPanel && r.pauseBeforeChoice === 1 && r.adRequestsBeforeChoice.length === 0 &&
  r.declineButton && r.adRequestsAfterDecline.length === 0 && r.pauseAfterDecline === 1 && !r.ourPanelAfterDecline
if (shown.length === 0) {
  console.log('RESULT: Google served no consent message to this site (see consentMessageRequests and the network logs)')
} else {
  console.log(shown.every(good) && shown.length === runs.length ? 'RESULT: PASS: Google message shown on desktop and phone; declining sent no ad request' : 'RESULT: FAIL')
  if (!(shown.every(good) && shown.length === runs.length)) process.exitCode = 1
}
