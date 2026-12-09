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

for (const viewport of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
  test(`first-visit tip leaves controls usable at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await prepare(page)
    await open(page)
    const tip = page.locator('.first-visit-tip')
    const chip = page.getByRole('button', { name: 'New here? Start a beat' })
    await expect(tip.locator('ol')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start with a beat' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start empty' })).toBeVisible()
    await page.getByRole('button', { name: 'Start with a beat' }).click()
    await expect(chip).toBeVisible()
    await expect(tip.locator('ol')).toBeHidden()
    await page.getByRole('button', { name: 'Instrument', exact: true }).click()
    const overlaps = await tip.evaluate(element => {
      const rect = element.getBoundingClientRect()
      const selector = 'button, input, select, textarea, a[href], [role=slider], [role=button], [role=tab], canvas, [tabindex]:not([tabindex="-1"])'
      return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(control => {
        if (element.contains(control)) return false
        const box = control.getBoundingClientRect()
        const style = getComputedStyle(control)
        return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' &&
          box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top
      }).map(control => control.outerHTML.slice(0, 250))
    })
    expect(overlaps).toEqual([])
    const knob = page.locator('.bottom-panel [role=slider]').first()
    await expect(knob).toBeVisible()
    const before = await knob.getAttribute('aria-valuenow') ?? await knob.getAttribute('aria-valuetext')
    const box = await knob.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await page.mouse.down()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2 - 40, { steps: 10 })
    await page.mouse.up()
    const after = await knob.getAttribute('aria-valuenow') ?? await knob.getAttribute('aria-valuetext')
    expect(after).not.toBe(before)
    await chip.click()
    await expect(chip).toHaveAttribute('aria-expanded', 'true')
    await expect(tip.getByText('Press Space to stop or play.')).toBeVisible()
    await expect(tip.getByText('Click a clip to see its notes below.')).toBeVisible()
    await expect(tip.getByText('Click in the piano roll to add notes; double-click a note to remove it. The loop plays your change.')).toBeVisible()
    await expect(tip.getByText('To build your own: Songs, then New empty song.')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(tip.locator('ol')).toBeHidden()
    await expect(chip).toHaveAttribute('aria-expanded', 'false')
    await chip.click()
    await chip.click()
    await expect(tip.locator('ol')).toBeHidden()
    await chip.click()
    await page.locator('.bottom-tabs').click({ position: { x: 2, y: 2 } })
    await expect(tip.locator('ol')).toBeHidden()
  })
}

test('start empty keeps the original tip steps', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await prepare(page)
  await open(page)
  await page.getByRole('button', { name: 'Start empty' }).click()
  await page.getByRole('button', { name: 'New here? Start a beat' }).click()
  const steps = page.locator('.first-visit-tip ol li')
  await expect(steps).toHaveText([
    'Click + Drums to add a drum track.',
    'Double-click an empty spot in its lane to create a clip, then click the clip to edit it.',
    'Click the Kick and Snare rows in the grid to add notes.',
    'Press Space to play or stop.',
  ])
  await page.locator('.first-visit-card').getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('.first-visit-tip')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('tracks.tip.v1'))).toBe('dismissed')
})

test('a dismissed tip stays absent', async ({ page }) => {
  await prepare(page)
  await page.addInitScript(() => localStorage.setItem('tracks.tip.v1', 'dismissed'))
  await open(page)
  await expect(page.locator('.first-visit-tip')).toHaveCount(0)
  await page.locator('#scrim').click({ position: { x: 5, y: 5 } })
  await expect(page.locator('.first-visit-tip')).toHaveCount(0)
})

test('starter tracks can be cleared and restored in one undo', async ({ page }) => {
  await prepare(page)
  await open(page)
  await page.getByRole('button', { name: 'Start with a beat' }).click()
  const original = await songState(page)
  expect(original.noteCount).toBeGreaterThan(0)
  const hint = page.locator('.starter-hint')
  await expect(hint).toBeVisible()
  await hint.getByRole('button', { name: 'Clear tracks' }).click()
  expect((await songState(page)).noteCount).toBe(0)
  await expect(hint).toHaveCount(0)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'starter_clear' }))
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  expect((await songState(page)).noteCount).toBe(original.noteCount)
})

test('starter hint does not return after reload', async ({ page }) => {
  await prepare(page)
  await open(page)
  await page.getByRole('button', { name: 'Start with a beat' }).click()
  await expect(page.locator('.starter-hint')).toBeVisible()
  await page.reload()
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  await expect(page.locator('.starter-hint')).toHaveCount(0)
})


test('dismissing the starter hint records the dismissal', async ({ page }) => {
  await prepare(page)
  await open(page)
  await page.getByRole('button', { name: 'Start with a beat' }).click()
  const hint = page.locator('.starter-hint')
  await expect(hint).toBeVisible()
  await hint.getByRole('button', { name: 'Hide this tip' }).click()
  await expect(hint).toHaveCount(0)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'starter_hint_dismiss' }))
})

test('editing the song hides the starter hint', async ({ page }) => {
  await prepare(page)
  await open(page)
  await page.getByRole('button', { name: 'Start with a beat' }).click()
  const hint = page.locator('.starter-hint')
  await expect(hint).toBeVisible()
  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: { project: { bpm: number }; setBpm: (bpm: number) => void } }).__tracksApp
    app.setBpm(app.project.bpm + 1)
  })
  await expect(hint).toHaveCount(0)
})

test('a template opened by URL has no starter hint', async ({ page }) => {
  await prepare(page)
  await page.goto(TRACKS_URL + '/studio?template=lofi')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'template_open', props: expect.objectContaining({ template: 'lofi' }) }))
  await expect(page.locator('.starter-hint')).toHaveCount(0)
})
