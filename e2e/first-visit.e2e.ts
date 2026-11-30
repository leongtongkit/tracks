import { test, expect, type Page } from '@playwright/test'
import { TRACKS_URL, songState, transportState } from './fixtures'

type Call = { name: string; props: Record<string, unknown> }

async function prepare(page: Page): Promise<void> {
  await page.route(url => url.origin !== new URL(TRACKS_URL).origin, route => route.fulfill({ status: 200, body: '' }))
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown; __analyser?: AnalyserNode }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (...args: Parameters<typeof connect>): AudioNode {
      const destination = args[0]
      if (destination instanceof AudioNode && destination === this.context.destination) {
        const analyser = w.__analyser ?? this.context.createAnalyser()
        w.__analyser = analyser
        connect.call(this, analyser)
      }
      return connect.apply(this, args) as AudioNode
    } as typeof connect
  })
}

async function open(page: Page): Promise<void> {
  await page.goto(TRACKS_URL + '/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
}

const calls = (page: Page): Promise<Call[]> => page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls)

test('a fresh visit starts an audible beat', async ({ page }) => {
  await prepare(page)
  await open(page)
  await expect(page.getByText('Fastest: press Start with a beat for a song that plays straight away.')).toBeVisible()
  await page.getByRole('button', { name: 'Start with a beat' }).click()
  expect((await songState(page)).noteCount).toBeGreaterThan(0)
  await expect.poll(async () => (await transportState(page)).playing).toBe(true)
  const peak = await page.evaluate(async () => {
    const analyser = (window as unknown as { __analyser: AnalyserNode }).__analyser
    const samples = new Float32Array(analyser.fftSize)
    let max = 0
    const until = performance.now() + 2000
    while (performance.now() < until) {
      analyser.getFloatTimeDomainData(samples)
      max = Math.max(max, Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length))
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }
    return max
  })
  expect(peak).toBeGreaterThan(0.01)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'ui_click', props: expect.objectContaining({ control: 'scrim.start_beat' }) }))
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'template_open', props: expect.objectContaining({ template: 'lofi', from: 'first-visit' }) }))
})

test('start empty clears the song and a corner click keeps the demo', async ({ page, browser }) => {
  await prepare(page)
  await open(page)
  await page.getByRole('button', { name: 'Start empty' }).click()
  expect((await songState(page)).noteCount).toBe(0)
  expect((await transportState(page)).playing).toBe(false)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'ui_click', props: expect.objectContaining({ control: 'scrim.start_empty' }) }))
  expect((await calls(page)).filter(c => c.name === 'template_open')).toEqual([])
  const context = await browser.newContext()
  try {
    const other = await context.newPage()
    await prepare(other)
    await open(other)
    await other.locator('#scrim').click({ position: { x: 5, y: 5 } })
    expect((await songState(other)).name).toBe('First Light (demo)')
  } finally { await context.close() }
})

test('returning visitors keep the existing start screen and song', async ({ page, browser }) => {
  await prepare(page)
  await page.addInitScript(() => localStorage.setItem('tracks.tip.v1', 'dismissed'))
  await open(page)
  await expect(page.locator('#scrim button')).toHaveCount(0)
  const before = await songState(page)
  const project = await page.evaluate(() => (window as unknown as { __tracksApp: { project: unknown } }).__tracksApp.project)
  await page.locator('#scrim').click({ position: { x: 5, y: 5 } })
  expect(await songState(page)).toEqual(before)
  const context = await browser.newContext()
  try {
    const other = await context.newPage()
    await prepare(other)
    await other.addInitScript(project => localStorage.setItem('tracks.songs.v1', JSON.stringify({ current: null, songs: [{ id: 'kept', name: 'Kept', updatedAt: 1, project }] })), project)
    await open(other)
    await expect(other.locator('#scrim button')).toHaveCount(0)
    const original = await songState(other)
    await other.locator('#scrim').click({ position: { x: 5, y: 5 } })
    expect(await songState(other)).toEqual(original)
  } finally { await context.close() }
})
