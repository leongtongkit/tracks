import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, TRACKS_URL } from './fixtures'

// The sound design and knobs how-to: a video and a table on the help page in every language, right after the
// basic controls section, one usage count per viewing (help.video.sound_design), and every gesture in the
// table doing in the studio what the table says.

const VIDEO = '/media/sound-design-howto.mp4'
const CUES = 12
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

test('help shows the sound design and knobs video and table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#sound-design')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#sound-design video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.sound_design')
  await expect(video).toHaveAttribute('poster', '/media/sound-design-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/sound-design-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/sound-design-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/sound-design-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(CUES)

  // every language: the section comes right after the basic controls one, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#sound-design'), path).toBe(toc.indexOf('#controls') + 1)
    await expect(page.locator('#sound-design video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#sound-design table tr'), path).toHaveCount(9)
    expect(await page.locator('#controls + section').getAttribute('id'), path).toBe('sound-design')
  }
})

test('a viewing of the sound design and knobs video counts once as help.video.sound_design', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: { name: string; props: Record<string, unknown> }[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#sound-design')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: { name: string; props: Record<string, unknown> }[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#sound-design video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.sound_design'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.sound_design'])
})

interface App {
  project: { tracks: { id: string; kind: string }[] }
  armedTrackId: string | null
  liveNoteOn(n: number): void
  liveNoteOff(n: number): void
  liveBend(s: number): void
}
type Call = [number, number] | ['bend', number] | ['off', number]

const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

async function spyNotes(page: Page): Promise<void> {
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const w = window as unknown as { __noteCalls: Call[] }
    w.__noteCalls = []
    const on = a.liveNoteOn.bind(a), off = a.liveNoteOff.bind(a), bend = a.liveBend.bind(a)
    a.liveNoteOn = n => { w.__noteCalls.push(['on', n]); on(n) }
    a.liveNoteOff = n => { w.__noteCalls.push(['off', n]); off(n) }
    a.liveBend = s => { w.__noteCalls.push(['bend', s]); bend(s) }
  })
}
const noteCalls = (page: Page): Promise<Call[]> => page.evaluate(() => (window as unknown as { __noteCalls: Call[] }).__noteCalls)

test('every gesture in the sound design table does in the studio what the table says', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.track-head')).toHaveCount(4)
  const tb = (n: string) => page.locator(`[data-track="${n}"]`)
  await spyNotes(page)

  // clicking a track name arms the track and opens its instrument: the knobs are there
  await page.locator('.track-name').nth(0).click()
  await expect.poll(() => app(page, a => a.project.tracks.findIndex(t => t.id === a.armedTrackId))).toBe(0)
  const cutoff = page.locator('.knob-dial[data-track="instrument.filter_cutoff"]')
  const readout = () => page.locator('.knob:has(.knob-dial[data-track="instrument.filter_cutoff"]) .knob-readout').textContent()
  await cutoff.scrollIntoViewIfNeeded()
  const hz = async (): Promise<number> => { const t = await readout(); return /k/i.test(t) ? parseFloat(t) * 1000 : parseFloat(t) }

  // drag a knob up: the value rises; the readout shows the number
  const box = (await cutoff.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 7 * i, { steps: 1 })
  await page.mouse.up()
  const dragged = await hz()
  expect(dragged).toBeGreaterThan(1100)

  // Shift + drag: the same distance moves about six times less
  const before = await hz()
  await page.keyboard.down('Shift')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 7 * i, { steps: 1 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  const fine = await hz()
  expect(fine).toBeGreaterThan(before)
  // the taper is logarithmic, so compare ratios: the fine drag moves far less than the plain drag did
  expect(fine / before).toBeLessThan(2)
  expect(dragged / 950).toBeGreaterThan(4)

  // the wheel over the knob: the value moves again
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(100) }
  const wheeled = await hz()
  expect(wheeled).toBeGreaterThan(fine)

  // double-click: back to the default (4 kHz; the new-song preset starts lower)
  await cutoff.dblclick()
  await expect.poll(readout).toBe('4.0k')

  // click a dial, then the arrow keys: the tempo steps, Home resets it, and it takes a typed number
  const bpm = tb('toolbar.tempo')
  await bpm.click()
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-track'))).toBe('toolbar.tempo')
  const bpmText = async (): Promise<string> => bpm.textContent() ?? ''
  const bpmBefore = parseInt(await bpmText(), 10)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  expect(parseInt(await bpmText(), 10)).toBe(bpmBefore + 8)
  await page.keyboard.press('Home')
  await expect.poll(bpmText).toBe('120')
  await page.keyboard.press('9')
  await page.keyboard.press('6')
  await page.keyboard.press('Enter')
  await expect.poll(bpmText).toBe('96')

  // the letter rows play the armed track: Z is one note, Q exactly an octave higher
  const lit = () => page.evaluate(() => { const k = document.querySelector('.piano-shell .key-down'); return k ? Number((k as HTMLElement).dataset.semi) : null })
  await page.keyboard.down('KeyZ')
  await page.waitForTimeout(250)
  expect(await lit()).toBe(0)
  await page.keyboard.up('KeyZ')
  await page.keyboard.down('KeyQ')
  await page.waitForTimeout(250)
  expect(await lit()).toBe(12)
  await page.keyboard.up('KeyQ')

  // arrow up moves the octave: the same key now plays twelve semitones higher
  // (the dial keeps its arrow keys, so it must not be focused here)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.down('KeyZ')
  await page.waitForTimeout(200)
  await page.keyboard.up('KeyZ')
  const zBefore = (await noteCalls(page)).filter(c => c[0] === 'on').at(-1)![1]
  await page.keyboard.press('ArrowUp')
  await page.keyboard.down('KeyZ')
  await page.waitForTimeout(250)
  await page.keyboard.up('KeyZ')
  const zAfter = (await noteCalls(page)).filter(c => c[0] === 'on').at(-1)![1]
  expect(zAfter - zBefore).toBe(12)
  await page.keyboard.press('ArrowDown')

  // hold Tab to bend up by two semitones, hold left Shift to bend down
  await page.keyboard.down('KeyZ')
  await page.waitForTimeout(200)
  await page.keyboard.down('Tab')
  await page.waitForTimeout(300)
  expect((await noteCalls(page)).filter(c => c[0] === 'bend').at(-1)).toEqual(['bend', 2])
  await page.keyboard.up('Tab')
  await page.keyboard.down('Shift')
  await page.waitForTimeout(300)
  expect((await noteCalls(page)).filter(c => c[0] === 'bend').at(-1)).toEqual(['bend', -2])
  await page.keyboard.up('Shift')

  // Escape stops every sounding note
  await page.keyboard.down('KeyQ')
  await page.waitForTimeout(200)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  expect(await page.evaluate(() => document.querySelectorAll('.piano-shell .key-down').length)).toBe(0)
  await page.keyboard.up('KeyZ')
  await page.keyboard.up('KeyQ')
})
