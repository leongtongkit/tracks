import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, TRACKS_URL } from './fixtures'

// The recording and audio clips how-to: a video and a table on the help page in every language, right after the
// drums and patterns section, one usage count per viewing (help.video.recording), and every gesture in the
// table doing in the studio what the table says.

const VIDEO = '/media/recording-howto.mp4'
const CUES = 12
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

// three seconds of decaying clicks, four a second: it is what the fake microphone "hears", and what is imported
// and sliced (the slicer needs sharp starts)
function clicksWav(): Buffer {
  const rate = 48000, n = rate * 3, pcm = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) {
    const t = (i % (rate / 4)) / rate
    pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * t) * Math.exp(-t * 25) * 24000), i * 2)
  }
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
const WAV = clicksWav()
const WAV_FILE = join(tmpdir(), 'tracks-recording-e2e-clicks.wav')
writeFileSync(WAV_FILE, WAV)

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--disable-features=LocalNetworkAccessChecks', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV_FILE}`] },
})

type Call = { name: string; props: Record<string, unknown> }

test('help shows the recording and audio clips video and table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#recording-audio')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#recording-audio video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.recording')
  await expect(video).toHaveAttribute('poster', '/media/recording-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/recording-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/recording-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/recording-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(CUES)

  // every language: the section comes after the saving and backups one, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#recording-audio'), path).toBe(toc.indexOf('#drums-and-patterns') + 1)
    await expect(page.locator('#recording-audio video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#recording-audio table tr'), path).toHaveCount(10)
    expect(await page.locator('#drums-and-patterns + section').getAttribute('id'), path).toBe('recording-audio')
  }
})

test('a viewing of the recording and audio clips video counts once as help.video.recording', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#recording-audio')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#recording-audio video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.recording'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.recording'])
})


interface Clip { start: number; length: number; audio?: { offsetSec: number; fadeIn: number; fadeOut: number }; takes?: unknown[]; activeTake?: number; comp?: { atBeat: number; take: number }[]; notes: unknown[] }
interface Track { id: string; kind: string; clips: Clip[]; pads: { pads: { sampleId?: string }[] } }
interface App {
  project: { tracks: Track[] }
  armedTrackId: string | null
  transport: { playing: boolean; positionBeat(): number }
  mic?: { recording: boolean }
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>
const clips = (page: Page, i: number) => page.evaluate(n => (window as unknown as { __tracksApp: App }).__tracksApp.project.tracks[n].clips.map(c => ({ start: c.start, length: c.length, offset: c.audio?.offsetSec ?? 0, fadeIn: c.audio?.fadeIn ?? 0, fadeOut: c.audio?.fadeOut ?? 0, takes: c.takes?.length ?? 0, active: c.activeTake ?? 0, comp: c.comp ?? [] })), i)
const armed = (page: Page) => app(page, a => a.project.tracks.findIndex(t => t.id === a.armedTrackId))

test('every gesture in the recording table does in the studio what the table says', async ({ page }) => {
  test.setTimeout(150_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.track-head')).toHaveCount(4)
  const tb = (n: string) => page.locator(`[data-track="${n}"]`)
  const lane = (i: number) => page.locator('.lane').nth(i)

  // + Audio: an audio track, armed
  await tb('track.add.audio').click()
  await expect.poll(() => armed(page)).toBe(4)
  expect(await app(page, a => a.project.tracks[4].kind)).toBe('audio')

  // the dot on a track's header arms that track
  await page.locator('.track-head').nth(0).locator('.track-name, .track-head-top').first().click({ position: { x: 4, y: 4 } })
  await expect.poll(() => armed(page)).toBe(0)
  await page.locator('.track-head').nth(4).locator('.arm-dot').click()
  await expect.poll(() => armed(page)).toBe(4)

  // Rec: the (fake) microphone goes into the armed audio track, and Rec again stops it, leaving a clip with one take
  const record = async (ms: number): Promise<void> => {
    await tb('toolbar.record').click()
    await page.waitForFunction(() => (window as unknown as { __tracksApp: App }).__tracksApp.mic?.recording === true, null, { timeout: 20_000 })
    await page.waitForTimeout(ms)
    await tb('toolbar.record').click()
  }
  await record(2500)
  await expect.poll(async () => (await clips(page, 4)).map(c => c.takes)).toEqual([1])
  await expect(lane(4).locator('canvas.clip-wave')).toHaveCount(1)
  expect(await app(page, a => a.project.tracks[4].clips[0].length)).toBeGreaterThan(2)

  // Rec again with the playhead over the clip: a second take on the same clip, after |< to begin again
  await tb('toolbar.rewind').click()
  await page.waitForTimeout(1300)
  await record(1500)
  await expect.poll(async () => (await clips(page, 4)).map(c => [c.takes, c.active])).toEqual([[2, 1]])

  // Take 1, Take 2 on the Clip tab: choose which take plays
  await app(page, a => { if (a.transport.playing) (a as unknown as { togglePlay(): void }).togglePlay() })
  await page.locator('[data-track="clip.panel.clip"]').click()
  await expect(tb('clip.take_select')).toHaveText(['Take 1', 'Take 2'])
  await tb('clip.take_select').nth(0).click()
  await expect.poll(async () => (await clips(page, 4))[0].active).toBe(0)

  // Click inside a take's strip: that take plays from that point; Clear comp goes back to one take
  const strip = page.locator('.comp-strip').nth(1)
  const sb = (await strip.boundingBox())!
  await page.mouse.click(sb.x + sb.width * 0.6, sb.y + sb.height / 2)
  await expect.poll(async () => (await clips(page, 4))[0].comp.map(p => p.take)).toEqual([1])
  const at = (await clips(page, 4))[0]
  expect(at.comp[0].atBeat).toBeGreaterThan(at.length * 0.5)
  expect(at.comp[0].atBeat).toBeLessThan(at.length * 0.7)
  await tb('clip.comp_clear').click()
  await expect.poll(async () => (await clips(page, 4))[0].comp).toEqual([])

  // Import audio on the Instrument tab: the file lands at the playhead on the armed audio track
  await app(page, a => { (a as unknown as { rewind(): void }).rewind() })
  await tb('track.add.audio').click()
  await expect.poll(() => armed(page)).toBe(5)
  await tb('clip.panel.instrument').click()
  const chooser = page.waitForEvent('filechooser')
  await tb('clip.audio_import').click()
  await (await chooser).setFiles(WAV_FILE)
  await expect.poll(async () => (await clips(page, 5)).map(c => c.start)).toEqual([0])
  const imported = (await clips(page, 5))[0]
  expect(imported.length).toBeGreaterThan(5)

  // dropping a file on an audio lane puts it where you let go
  await page.evaluate(async ({ b64, x, y }) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], 'dropped.wav', { type: 'audio/wav' }))
    const target = document.querySelectorAll('.lane')[4]
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }))
  }, { b64: WAV.toString('base64'), x: ((await lane(4).boundingBox())!.x + 500), y: (await lane(4).boundingBox())!.y + 20 })
  await expect.poll(async () => (await clips(page, 4)).length).toBe(2)
  expect((await clips(page, 4))[1].start).toBeGreaterThan(3)

  // Drag a clip's left edge: the start is trimmed, the end stays, the sound stays where it was
  const clip = lane(5).locator('.clip').first()
  await clip.scrollIntoViewIfNeeded()
  const cb = (await clip.boundingBox())!
  const ppb = cb.width / imported.length
  await page.mouse.move(cb.x + 3, cb.y + cb.height / 2); await page.mouse.down()
  await page.mouse.move(cb.x + 3 + 2 * ppb, cb.y + cb.height / 2, { steps: 10 }); await page.mouse.up()
  await expect.poll(async () => (await clips(page, 5))[0].start).toBeGreaterThan(1)
  const trimmed = (await clips(page, 5))[0]
  expect(trimmed.start + trimmed.length).toBeCloseTo(imported.start + imported.length, 5)
  expect(trimmed.offset).toBeGreaterThan(0.3)

  // Fade in and Fade out on the Clip tab: scroll over the value; double-click sets it back to 0
  await page.locator('[data-track="clip.panel.clip"]').click()
  const fade = async (name: string, dy: number): Promise<void> => {
    const box = (await tb(name).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, dy); await page.waitForTimeout(120) }
  }
  await fade('clip.fade_in', -120)
  await expect.poll(async () => (await clips(page, 5))[0].fadeIn).toBeGreaterThan(1)
  await fade('clip.fade_out', -120)
  await expect.poll(async () => (await clips(page, 5))[0].fadeOut).toBeGreaterThan(1)
  await tb('clip.fade_in').dblclick()
  await expect.poll(async () => (await clips(page, 5))[0].fadeIn).toBe(0)
  expect((await clips(page, 5))[0].fadeOut).toBeGreaterThan(1)

  // Slice to pads: a new pads track, armed, one pad for each piece, and a clip replaying them
  await tb('clip.slice_to_pads').click()
  await expect.poll(() => app(page, a => a.project.tracks.map(t => t.kind))).toContain('pads')
  const pads = await app(page, a => { const t = a.project.tracks.find(x => x.kind === 'pads')!; return { armed: a.armedTrackId === t.id, filled: t.pads.pads.filter(p => p.sampleId).length, notes: t.clips[0].notes.length } })
  expect(pads.armed).toBe(true)
  expect(pads.filled).toBeGreaterThan(3)
  expect(pads.notes).toBe(pads.filled)
})
