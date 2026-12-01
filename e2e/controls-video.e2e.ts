import type { Page } from '@playwright/test'
import { expect, openStudio, test, TRACKS_URL } from './fixtures'

// The basic controls how-to: a video and a gesture table on the help page, a link from the studio's
// shortcut sheet, and one usage count per viewing (help.video.controls).

const VIDEO = '/media/controls-howto.mp4'

type Call = { name: string; props: Record<string, unknown> }

async function allowAnalytics(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = {
      track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }),
      ecommerce: () => {},
      consent: { APIReady: true },
    }
  })
}

test('help shows the controls video and gesture table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#controls')
  await page.waitForLoadState('networkidle')
  await expect(page.locator('#help-toc-nav a[href="#controls"]')).toHaveCount(1)
  const video = page.locator('#controls video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.controls')
  await expect(video).toHaveAttribute('poster', '/media/controls-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/controls-howto.en.vtt')
  await expect(captions).toHaveAttribute('srclang', 'en')
  await expect(captions).toHaveAttribute('default', '')
  // the table reads on its own, video or not
  const rows = page.locator('#controls table tr')
  expect(await rows.count()).toBeGreaterThanOrEqual(8)
  await expect(page.locator('#controls table')).toContainText('Double-click')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  const poster = await request.get(TRACKS_URL + '/media/controls-howto-poster.jpg')
  expect(poster.status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/controls-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
})

test('a viewing of a help video counts once, a replay after the end counts again', async ({ page }) => {
  await allowAnalytics(page)
  await page.goto(TRACKS_URL + '/help/#controls')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (selector: string, type: string): Promise<void> =>
    page.locator(selector).evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('#controls video', 'play')
  await expect.poll(plays).toEqual(['help.video.controls'])
  // a resume after a pause is the same viewing
  await fire('#controls video', 'pause')
  await page.waitForTimeout(1100)
  await fire('#controls video', 'play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.controls'])
  // watched to the end, then played again
  await fire('#controls video', 'ended')
  await page.waitForTimeout(1100)
  await fire('#controls video', 'play')
  await expect.poll(plays).toEqual(['help.video.controls', 'help.video.controls'])
  await fire('#singing video', 'play')
  await expect.poll(plays).toEqual(['help.video.controls', 'help.video.controls', 'help.video.singing'])
})

test('the studio shortcut sheet links to the controls video', async ({ page }) => {
  await openStudio(page)
  await page.locator('[data-track="toolbar.help"]').click()
  const link = page.locator('.help-card a[href="/help/#controls"]')
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('data-track', 'help.open_controls')
  await expect(link).toHaveAttribute('target', '_blank')
})
