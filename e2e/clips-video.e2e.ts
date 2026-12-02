import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, TRACKS_URL } from './fixtures'

// The editing clips how-to: a video and a gesture table on the help page in every language, right after
// the exporting and sharing section, one usage count per viewing (help.video.clips), and every gesture in the table
// doing in the studio what the table says.

const VIDEO = '/media/clips-howto.mp4'
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

type Call = { name: string; props: Record<string, unknown> }

test('help shows the editing clips video and gesture table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#clips')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#clips video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.clips')
  await expect(video).toHaveAttribute('poster', '/media/clips-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/clips-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/clips-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/clips-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(10)

  // every language: the section comes after the exporting and sharing one, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#clips'), path).toBe(toc.indexOf('#export-share') + 1)
    await expect(page.locator('#clips video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#clips table tr'), path).toHaveCount(10)
    expect(await page.locator('#export-share + section').getAttribute('id'), path).toBe('clips')
  }
})

test('a viewing of the editing clips video counts once as help.video.clips', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#clips')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#clips video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.clips'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.clips'])
})

interface App {
  project: { tracks: { id: string; clips: { start: number; length: number }[] }[]; loop: { on: boolean; start: number; end: number }; markers: { beat: number; name: string }[]; tempoMap: { beat: number; bpm: number }[] }
  transport: { positionBeat(): number }
  addClip(trackId: string, start: number, length: number): { notes: unknown[] } | null
  selectedClip: unknown
  emit(...what: string[]): void
}
const app = (page: Page) => page.evaluate(() => {
  const a = (window as unknown as { __tracksApp: App }).__tracksApp
  return {
    clips: a.project.tracks[1].clips.map(c => [c.start, c.length]).sort((x, y) => x[0] - y[0]),
    pos: a.transport.positionBeat(), loop: { ...a.project.loop },
    markers: a.project.markers.map(m => ({ ...m })), tempo: a.project.tempoMap.map(e => ({ ...e })),
  }
})

test('every gesture in the clips table does in the studio what the table says', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const clip = a.addClip(a.project.tracks[1].id, 0, 4)!
    clip.notes = [0, 1, 2, 3].map(start => ({ start, dur: 1, pitch: 60 + start * 2, vel: 0.8 }))
    a.selectedClip = null; a.emit('clips', 'selection')
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  const lanes = (await page.locator('.lanes').boundingBox())!
  const first = (await page.locator('.clip').first().boundingBox())!
  const ppb = first.width / 4, y = first.y + first.height / 2
  const ruler = (await page.locator('.ruler').boundingBox())!
  const x = (beat: number): number => lanes.x + beat * ppb
  const rulerY = ruler.y + ruler.height / 2
  const drag = async (x1: number, y1: number, x2: number, y2: number): Promise<void> => {
    await page.mouse.move(x1, y1); await page.mouse.down()
    await page.mouse.move(x2, y2, { steps: 12 }); await page.mouse.up()
  }
  const pick = (beat: number): Promise<void> => page.mouse.click(x(beat) + ppb / 2, y)
  let answer = ''
  page.on('dialog', d => void d.accept(answer))

  // Drag a clip: it moves along its track, snapping to the Clip snap setting (a beat)
  await drag(x(1), y, x(3), y)
  await expect.poll(async () => (await app(page)).clips).toEqual([[2, 4]])
  // Drag a clip's right edge: longer
  await drag(x(6) - 3, y, x(8) - 3, y)
  await expect.poll(async () => (await app(page)).clips).toEqual([[2, 6]])
  // Click the ruler: the playhead moves there
  await page.mouse.click(x(5), rulerY)
  await expect.poll(async () => (await app(page)).pos).toBe(5)
  // Click a clip, then Ctrl E: split at the playhead
  await pick(2)
  await page.keyboard.press('ControlOrMeta+E')
  await expect.poll(async () => (await app(page)).clips).toEqual([[2, 3], [5, 3]])
  // Ctrl C, click the ruler, Ctrl V: a copy at the playhead, on the same track
  await pick(2)
  await page.keyboard.press('ControlOrMeta+C')
  await page.mouse.click(x(10), rulerY)
  await page.keyboard.press('ControlOrMeta+V')
  await expect.poll(async () => (await app(page)).clips).toEqual([[2, 3], [5, 3], [10, 3]])
  // Click a clip, then Ctrl D: a copy straight after it
  await pick(10)
  await page.keyboard.press('ControlOrMeta+D')
  await expect.poll(async () => (await app(page)).clips).toEqual([[2, 3], [5, 3], [10, 3], [13, 3]])
  // Drag across the ruler: the loop region, and Loop turns on
  await drag(x(2), rulerY, x(5), rulerY)
  await expect.poll(async () => (await app(page)).loop).toEqual({ on: true, start: 2, end: 5 })
  // Double-click the ruler: a marker with the name typed
  answer = 'Verse'
  await page.mouse.dblclick(x(8), rulerY)
  await expect.poll(async () => (await app(page)).markers).toEqual([{ beat: 8, name: 'Verse' }])
  // Shift double-click the ruler: a tempo change with the BPM typed
  answer = '90'
  await page.keyboard.down('Shift')
  await page.mouse.dblclick(x(12), rulerY)
  await page.keyboard.up('Shift')
  await expect.poll(async () => (await app(page)).tempo).toEqual([{ beat: 12, bpm: 90 }])
  // Alt click a marker or tempo flag: removed
  await page.keyboard.down('Alt')
  await page.locator('.ruler-marker').first().click()
  await expect.poll(async () => (await app(page)).markers).toEqual([])
  await page.locator('.ruler-tempo').first().click()
  await page.keyboard.up('Alt')
  await expect.poll(async () => (await app(page)).tempo).toEqual([])
})
