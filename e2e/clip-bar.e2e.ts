import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, waitForStudio } from './fixtures'

// The audio tools in sight: when an import or a recording ends, the clip that got the audio shows a
// small bar with Turn into notes, Show chords, Clean up voice, Match tempo, Fix notes and Autotune. Each
// runs the same tool as the clip editor; × hides the bar for good.

// a sung-ish line: three steady tones, half a second each, then the same again
function toneWav(): Buffer {
  const rate = 48000, n = rate * 3, pcm = Buffer.alloc(n * 2)
  const freqs = [220, 247, 262]
  for (let i = 0; i < n; i++) {
    const f = freqs[Math.floor(i / (rate / 2)) % 3]
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * f * i) / rate) * 16000), i * 2)
  }
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
const WAV_FILE = join(tmpdir(), 'tracks-clip-bar-tones.wav')
writeFileSync(WAV_FILE, toneWav())

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV_FILE}`] },
})

type Call = { name: string; props?: Record<string, unknown> }
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => ((window as unknown as { __calls?: Call[] }).__calls ?? []).slice())
const tb = (page: Page, n: string) => page.locator(`[data-track="${n}"]`)

async function emptySong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
}

async function importClip(page: Page): Promise<void> {
  await tb(page, 'track.add.audio').click()
  await tb(page, 'clip.panel.instrument').click()
  const chooser = page.waitForEvent('filechooser')
  await tb(page, 'clip.audio_import').click()
  await (await chooser).setFiles(WAV_FILE)
}

const bar = (page: Page) => page.locator('.clip-bar')
// the bar stays inside the lanes' visible box: it never covers the clip panel's tabs below them
const expectInsideLanes = async (page: Page): Promise<void> => {
  await expect.poll(() => page.evaluate(() => {
    const b = document.querySelector('.clip-bar')!.getBoundingClientRect()
    const l = document.querySelector('.lane-scroll')!.getBoundingClientRect()
    return b.top >= l.top - 0.5 && b.bottom <= l.bottom + 0.5 && b.left >= l.left - 0.5 && b.right <= l.right + 0.5
  })).toBe(true)
  await tb(page, 'clip.panel.instrument').click({ trial: true, timeout: 5_000 })
}
const tool = async (page: Page, id: string): Promise<void> => {
  await expect(bar(page)).toBeVisible({ timeout: 15_000 })
  await expect(bar(page)).toBeInViewport({ ratio: 1 })
  await expectInsideLanes(page)
  await tb(page, `clip.bar_${id}`).click()
  await expect(bar(page)).toHaveCount(0)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'clip_tool', props: expect.objectContaining({ tool: id, from: 'clip-bar' }) }))
}

test('an imported clip shows the tool bar, and each of its four buttons runs its tool', async ({ page }) => {
  test.setTimeout(180_000)
  await emptySong(page)
  const app = <T>(fn: string): Promise<T> => page.evaluate(fn) as Promise<T>

  // Turn into notes: a new note track
  await importClip(page)
  await expect(bar(page).getByRole('button')).toHaveText(['Turn into notes', 'Show chords', 'Clean up voice', 'Match tempo', 'Fix notes', 'Autotune', '×'])
  const tracksBefore = await app<number>('window.__tracksApp.project.tracks.length')
  await tool(page, 'to_notes')
  await expect.poll(() => app<number>('window.__tracksApp.project.tracks.length'), { timeout: 90_000 }).toBe(tracksBefore + 1)

  // Match tempo: the finder loads and answers (steady tones have no beat, so the tempo stays)
  await importClip(page)
  await tool(page, 'match_tempo')
  // the answer shows in the clip panel when it is open on this clip, otherwise as a toast
  await expect(page.locator('.toast, [data-track="clip.match_tempo"] ~ [role=status]').filter({ hasText: /BPM/ }).first()).toBeVisible({ timeout: 30_000 })

  // Fix notes: the clip editor opens with the pitch grid
  await importClip(page)
  await tool(page, 'fix_notes')
  await expect(page.locator('.audio-editor')).toBeVisible()
  await expect(page.locator('.note-grid')).toBeVisible({ timeout: 30_000 })

  // Autotune: the clip's audio is replaced by a tuned copy (one undo step)
  await importClip(page)
  await expect(bar(page)).toBeVisible({ timeout: 15_000 })
  const ref = JSON.stringify(await app('window.__tracksApp.lastNewAudioClip'))
  const sampleOfNewClip = `(() => { const r = ${ref}; return window.__tracksApp.project.tracks.find(t => t.id === r.trackId).clips.find(c => c.id === r.clipId).audio.sampleId })()`
  const before = await app<string>(sampleOfNewClip)
  await tool(page, 'autotune')
  await expect.poll(() => app<string>(sampleOfNewClip), { timeout: 30_000 }).not.toBe(before)

  // picking another clip takes the bar away; the editor's own buttons keep their ids
  await importClip(page)
  await expect(bar(page)).toBeVisible()
  await page.locator('.lane .clip').first().click()
  await expect(bar(page)).toHaveCount(0)
  await expect(tb(page, 'clip.to_notes')).toHaveCount(1) // the first imported clip: the editor's own button is still there
})

test('× hides the bar for good, and a recording also ends with the bar', async ({ page }) => {
  test.setTimeout(150_000)
  await emptySong(page)
  await tb(page, 'track.add.audio').click()
  await tb(page, 'toolbar.record').click()
  await page.waitForFunction(() => (window as unknown as { __tracksApp: { mic?: { recording: boolean } } }).__tracksApp.mic?.recording === true, null, { timeout: 20_000 })
  await page.waitForTimeout(1500)
  await tb(page, 'toolbar.record').click()
  await expect(bar(page)).toBeVisible({ timeout: 15_000 })
  await expect(bar(page)).toBeInViewport({ ratio: 1 })
  await expectInsideLanes(page)

  await tb(page, 'clip.bar_dismiss').click()
  await expect(bar(page)).toHaveCount(0)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'clip_bar_dismiss' }))
  await page.reload()
  await waitForStudio(page)
  await importClip(page)
  await expect(page.locator('.lane .clip').last()).toBeVisible()
  await page.waitForTimeout(500)
  await expect(bar(page)).toHaveCount(0)
})
