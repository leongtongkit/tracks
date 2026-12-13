// Control for the consent check: the live About URL served as a bare page that holds only
// Google's standard ad tag (no pause, none of the site's consent or ad scripts). If Google's
// consent message shows here, the site's own code is what keeps it from showing.
import { chromium } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'

const out = 'consent-check'
mkdirSync(out, { recursive: true })
const url = 'https://freetracks.app/about?fc=alwaysshow&fctype=gdpr'
const bare = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>About</title>
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-4201800488909351" crossorigin="anonymous"></script>
</head><body><h1>About</h1></body></html>`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const requests = []
page.on('request', r => requests.push({ t: Date.now(), method: r.method(), url: r.url() }))
page.on('response', r => { const q = requests.find(x => x.url === r.url() && x.status === undefined); if (q) q.status = r.status() })
page.on('requestfailed', r => { const q = requests.find(x => x.url === r.url() && x.status === undefined); if (q) q.failure = r.failure()?.errorText })
await page.route(u => u.href.startsWith('https://freetracks.app/about'), route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: bare }))
await page.goto(url)
const started = Date.now()
let tcfapi = false, dialog = false
while (Date.now() - started < 20000 && !dialog) {
  tcfapi = await page.evaluate(() => typeof window.__tcfapi === 'function')
  dialog = await page.locator('.fc-consent-root, .fc-dialog-container').first().isVisible().catch(() => false)
  await page.waitForTimeout(500)
}
await page.waitForTimeout(2000)
await page.screenshot({ path: `${out}/control-desktop.png` })
const fc = requests.filter(r => /fundingchoicesmessages\.google\.com/.test(r.url))
const report = { url, tcfapi, dialogVisible: dialog, secondsWaited: Math.round((Date.now() - started) / 1000), fundingChoicesRequests: fc.length, googleRequests: requests.filter(r => /google|doubleclick|gstatic/.test(r.url)).map(r => `${r.status ?? r.failure ?? '-'} ${r.url.slice(0, 160)}`) }
writeFileSync(`${out}/control-report.json`, JSON.stringify(report, null, 1))
writeFileSync(`${out}/control-network.json`, JSON.stringify(requests, null, 1))
console.log(`RESULT control: dialog=${dialog} tcfapi=${tcfapi} fundingchoices=${fc.length}`)
for (const line of report.googleRequests) console.log(line)
await browser.close()
