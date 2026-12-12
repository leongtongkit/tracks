import { copyFile, mkdir } from 'node:fs/promises'
import type { Page, TestInfo } from '@playwright/test'
import { expect, songState, test, waitForStudio } from './fixtures'

const FIX = 'src/sheet/scan/fixtures'
const ODE = `${FIX}/ode-to-joy.png`
const GRAND = `${FIX}/piano-grand.png`
// SHOTS_DIR=<folder> also copies the walkthrough screenshots there (chromium only)
const SHOTS = process.env.SHOTS_DIR

const text = (page: Page) => page.locator('#se-text')
const scanState = (page: Page) => page.evaluate(() => (window as unknown as { __tracksSheet: { scan: { state: string; kind?: string; notes?: number } } }).__tracksSheet.scan)
const MODEL_REQ = /copista|\.onnx|ort[-.\w]*\.wasm|onnxruntime/i

type Call = { name: string; props?: Record<string, unknown> }
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => ((window as unknown as { __calls?: Call[] }).__calls ?? []).slice())

/** records the tracked events the page sends (consent given, analytics stand-in) */
async function spy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
}

async function openEditor(page: Page): Promise<void> {
  await page.goto('/sheet-music')
  await expect(page.locator('.se-view svg')).toBeVisible()
}

/** a screenshot attached to the report, and copied into SHOTS_DIR when it is set */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${testInfo.project.name}-${name}`)
  await page.screenshot({ path, fullPage: true })
  await testInfo.attach(name, { path, contentType: 'image/png' })
  if (SHOTS && testInfo.project.name === 'chromium-1280') {
    await mkdir(SHOTS, { recursive: true })
    await copyFile(path, `${SHOTS}/${name}`)
  }
}

const requests = (page: Page): string[] => {
  const urls: string[] = []
  page.on('request', r => urls.push(r.url()))
  return urls
}

test('scans a printed page into the editor, then edits, plays and sends it to the studio', async ({ page, diag }, testInfo) => {
  test.setTimeout(150_000)
  await spy(page)
  const urls = requests(page)
  await openEditor(page)
  const before = await text(page).inputValue()
  await expect(page.getByRole('button', { name: 'Scan a page' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(urls.filter(u => MODEL_REQ.test(u))).toEqual([])
  await shot(page, testInfo, 'desktop-1-before.png')

  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Scan a page' }).click()
  await (await chooser).setFiles(ODE)
  await expect.poll(async () => (await scanState(page)).state, { timeout: 90_000 }).toBe('done')
  await expect(page.locator('.se-picked')).toContainText(/^Read \d+ notes from ode-to-joy\.abc\./)
  expect(urls.some(u => /\.onnx/i.test(u))).toBe(true)
  expect(urls.filter(u => MODEL_REQ.test(u)).length).toBeGreaterThan(0)
  const st = await scanState(page)
  expect(st.state).toBe('done')
  expect(st.notes).toBeGreaterThanOrEqual(60)

  const abc = await text(page).inputValue()
  expect(abc).not.toBe(before)
  expect(abc).toMatch(/^K:D\b/m)
  expect(abc).toMatch(/^Q:1\/4=100$/m) // the tempo printed on the page, not the editor's 96
  const heads = page.locator('.se-view .abcjs-note')
  expect(await heads.count()).toBeGreaterThanOrEqual(60)
  // the opening F# F# G A of Ode to Joy in D major: the first four heads sit on the pitches the key makes F#4 F#4 G4 A4
  await heads.first().click({ force: true })
  await expect(page.locator('.se-picked')).toContainText('F#4')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.se-picked')).toContainText('F#4')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.se-picked')).toContainText('G4')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.se-picked')).toContainText('A4')
  await shot(page, testInfo, 'desktop-2-scanned.png')

  // edit one note
  await heads.first().click({ force: true })
  const picked = await page.locator('.se-picked').textContent()
  await page.getByRole('toolbar', { name: 'Note tools' }).getByRole('button', { name: 'Up', exact: true }).click()
  await expect(page.locator('.se-picked')).not.toHaveText(picked!)
  await expect(page.locator('.se-picked')).toContainText('G4')
  expect(await text(page).inputValue()).not.toBe(abc)
  await shot(page, testInfo, 'desktop-3-edited.png')

  // play
  const play = page.locator('.se-files [data-act=play]')
  await play.click()
  await expect(play).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
  await expect(play).toHaveText('Stop')
  await play.click()
  await expect(play).toHaveAttribute('aria-pressed', 'false')

  // events
  const ev = await calls(page)
  expect(ev).toContainEqual({ name: 'sheet_scan', props: { notes: expect.any(Number) } })
  expect(ev.find(c => c.name === 'sheet_scan')!.props!.notes as number).toBeGreaterThan(0)

  // studio
  await page.getByRole('button', { name: 'Send to studio' }).click()
  await page.waitForURL(url => url.pathname === '/studio' && !url.search)
  await waitForStudio(page)
  // the studio opens on its demo song (112 BPM, many notes) and the scanned one lands a moment later: wait for it by name
  await expect.poll(async () => (await songState(page)).name, { timeout: 30_000 }).toBe('ode-to-joy')
  const song = await songState(page)
  expect(song.bpm).toBe(100)
  expect(song.noteCount).toBeGreaterThanOrEqual(60)
  expect(song.tracks.length).toBeGreaterThan(0)
  await shot(page, testInfo, 'desktop-4-studio.png')
  expect(diag.pageErrors).toEqual([])
})

test('a page with two staves played together is refused in plain words and the score stays', async ({ page, diag }, testInfo) => {
  test.setTimeout(150_000)
  await spy(page)
  await openEditor(page)
  const before = await text(page).inputValue()
  const barsBefore = await page.locator('.se-view .abcjs-note').count()
  await page.locator('.se-scan-input').setInputFiles(GRAND)
  await expect.poll(async () => (await scanState(page)).state, { timeout: 90_000 }).toBe('failed')
  await expect(page.locator('.se-picked')).toHaveText('This page has more than one staff played together (like piano music). The scanner reads one line of melody at a time, such as a song or a hymn tune.', { timeout: 90_000 })
  expect(await scanState(page)).toMatchObject({ state: 'failed', kind: 'multi_staff' })
  await expect(text(page)).toHaveValue(before)
  expect(await page.locator('.se-view .abcjs-note').count()).toBe(barsBefore)
  expect(await calls(page)).toContainEqual({ name: 'sheet_scan_fail', props: { kind: 'multi_staff' } })
  expect((await calls(page)).some(c => c.name === 'sheet_scan')).toBe(false)
  await shot(page, testInfo, 'desktop-5-grand-staff.png')
  // the refusal stays past the editor's 6-second flash, until the visitor does something next
  await page.waitForTimeout(6_500)
  await expect(page.locator('.se-picked')).toHaveText(/more than one staff played together/)
  await page.getByRole('button', { name: 'Up', exact: true }).click()
  await expect(page.locator('.se-picked')).toHaveText('Pick a note first: click one in the sheet music.')
  // other words keep the flash
  await expect(page.locator('.se-picked')).toHaveText('Click a note in the sheet music to pick it.', { timeout: 8_000 })
  expect(diag.pageErrors).toEqual([])
})

test('Cancel while the page reader is loading stops the scan and leaves the score', async ({ page, diag }) => {
  await spy(page)
  await page.route(/\.onnx/i, async route => {
    await new Promise(r => setTimeout(r, 15_000))
    await route.continue().catch(() => {})
  })
  await openEditor(page)
  const before = await text(page).inputValue()
  await page.locator('.se-scan-input').setInputFiles(ODE)
  const btn = page.locator('[data-act=scan]')
  await expect(btn).toHaveText('Cancel')
  await expect.poll(async () => (await scanState(page)).state).toBe('loading')
  await btn.click()
  await expect(page.locator('.se-picked')).toHaveText('Stopped reading the page.')
  await expect(btn).toHaveText('Scan a page')
  expect((await scanState(page)).state).toBe('idle')
  await expect(text(page)).toHaveValue(before)
  expect((await calls(page)).some(c => c.name === 'sheet_scan' || c.name === 'sheet_scan_fail')).toBe(false)
  expect(diag.pageErrors).toEqual([])
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })

  test('scans a page; the studio button stays hidden', async ({ page, diag }, testInfo) => {
    test.setTimeout(150_000)
    await openEditor(page)
    const before = await text(page).inputValue()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Scan a page' }).click()
    await (await chooser).setFiles(ODE)
    await expect.poll(async () => (await scanState(page)).state, { timeout: 90_000 }).toBe('done')
  await expect(page.locator('.se-picked')).toContainText(/^Read \d+ notes from ode-to-joy\.abc\./)
    expect(await page.locator('.se-view .abcjs-note').count()).toBeGreaterThanOrEqual(60)
    expect(await text(page).inputValue()).not.toBe(before)
    await shot(page, testInfo, 'phone-1-scanned.png')
    const scanned = await text(page).inputValue()
    // a tap that lands while the sheet is still redrawing after the scan is lost, so tap until the note is picked
    await expect(async () => {
      await page.locator('.se-view .abcjs-note').first().tap({ force: true })
      await expect(page.locator('.se-picked')).toContainText('bar 1', { timeout: 1_000 })
    }).toPass({ timeout: 15_000 })
    const picked = await page.locator('.se-picked').textContent()
    await page.getByRole('toolbar', { name: 'Note tools' }).getByRole('button', { name: 'Up', exact: true }).tap()
    await expect(page.locator('.se-picked')).not.toHaveText(picked!)
    expect(await text(page).inputValue()).not.toBe(scanned)
    await shot(page, testInfo, 'phone-2-edited.png')
    const play = page.locator('.se-files [data-act=play]')
    await play.tap()
    await expect(play).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await play.tap()
    await expect(play).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByRole('button', { name: 'Send to studio' })).toBeHidden()
    expect(diag.pageErrors).toEqual([])
  })
})
