import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The Head page follows a clip while the song plays, from the readings its render saved (sung, spoken and beat
// clips), and the voice panel films the song as a 9:16 video with its sound.

type App = { transport: { playing: boolean; setPosition(beat: number): void }; project: { tracks: { kind: string; clips: { notes: unknown[] }[] }[] } }
const playing = (page: Page) => page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.transport.playing)

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

async function newVoice(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  const grip = (await page.locator('.bottom-resize').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2, 90, { steps: 6 })
  await page.mouse.up()
}

async function lyrics(page: Page, words: string): Promise<void> {
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const box = page.locator('[data-track="voice.lyrics"]')
  await box.fill(words)
  await box.press('Enter')
}

async function openHead(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  const pages = page.getByRole('group', { name: 'Voice control pages' })
  if (!(await pages.isVisible())) await page.locator('[data-track="voice.more_controls"]').click()
  await pages.getByRole('button', { name: 'Head', exact: true }).click()
  await expect(page.locator('svg.head-cutaway-pad')).toBeVisible({ timeout: 30_000 })
}

// play from the top: the readouts follow the clip, then stop: they go back to a dash and the head stays still
async function followsTheClip(page: Page, what: string): Promise<void> {
  const f0 = page.locator('[data-readout="f0"]'), lungs = page.locator('[data-readout="lungs"]')
  await expect(f0, `${what}: a dash before the song plays`).toHaveText('–')
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.transport.setPosition(0))
  await page.locator('.transport-play').click()
  await expect.poll(() => playing(page), { timeout: 60_000 }).toBe(true)
  await expect(f0, `${what}: F0 follows the playing clip`).toHaveText(/^\d+\.\d Hz$/, { timeout: 10_000 })
  await expect.poll(async () => parseFloat((await f0.textContent()) ?? '0'), { message: `${what}: a pitch`, timeout: 10_000 }).toBeGreaterThan(60)
  await expect(lungs).toHaveText(/^\d+\.\d cmH₂O$/)
  await expect(page.locator('.head-folds-empty')).toBeHidden()
  await page.locator('.transport-play').click()
  await expect.poll(() => playing(page)).toBe(false)
  await expect(f0, `${what}: stopped, the readouts go back to a dash`).toHaveText('–', { timeout: 5_000 })
  await expect(lungs).toHaveText('–')
  const jaw = page.locator('circle.head-handle[data-handle="jaw"]'), still = await jaw.getAttribute('cy')
  await page.waitForTimeout(800)
  expect(await jaw.getAttribute('cy'), `${what}: stopped, the head stays still`).toBe(still)
}

test('the Head page follows a playing sung, spoken and beat clip, and is still when the song stops', async ({ page }) => {
  test.setTimeout(240_000)
  await newVoice(page)
  await lyrics(page, 'ah ah ah ah')
  await openHead(page)
  await expect(page.locator('.head-panel').filter({ hasText: 'Vocal folds' })).toContainText('play the song to see the folds move')
  await followsTheClip(page, 'sung')

  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await page.getByRole('group', { name: 'What this clip does' }).getByRole('button', { name: 'Speak', exact: true }).click()
  const words = page.locator('[data-track="voice.speech_text"]')
  await words.fill('Hello there, how are you today?')
  await words.press('Tab')
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as unknown as { __tracksApp: { project: { tracks: { kind: string; clips: { speech?: { text: string } }[] }[] } } }).__tracksApp.project.tracks.find(t => t.kind === 'voice')!.clips[0].speech?.text)))
    .toBe('"Hello there, how are you today?"')
  await openHead(page)
  await followsTheClip(page, 'spoken')

  await page.getByRole('button', { name: '+ Beatbox' }).click()
  await openHead(page)
  await followsTheClip(page, 'beat')
})

test('after Breathe the resting live voice keeps reporting, and the playing clip still wins', async ({ page }) => {
  test.setTimeout(240_000)
  await newVoice(page)
  await lyrics(page, 'ah ah ah ah')
  await openHead(page)
  const f0 = page.locator('[data-readout="f0"]'), hz = async () => parseFloat((await f0.textContent()) ?? 'NaN')
  const breathe = page.locator('[data-track="voice.breathe"]')
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 })
  await expect(f0).toHaveText(/^\d+\.\d Hz$/, { timeout: 30_000 })
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'false')
  const resting = await hz()
  const sung = await page.evaluate(() => (window as unknown as { __tracksApp: { project: { tracks: { kind: string; clips: { notes: { pitch: number }[] }[] }[] } } }).__tracksApp.project.tracks
    .find(t => t.kind === 'voice')!.clips[0].notes.map(n => 440 * 2 ** ((n.pitch - 69) / 12)))
  const near = (x: number) => sung.some(n => Math.abs(x / n - 1) < 0.03)
  expect(near(resting), `the resting voice (${resting} Hz) differs from the clip's notes (${sung.map(Math.round)})`).toBe(false)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.transport.setPosition(0))
  await page.locator('.transport-play').click()
  await expect.poll(() => playing(page), { timeout: 60_000 }).toBe(true)
  await expect.poll(async () => near(await hz()), { message: 'F0 follows the clip, not the resting live voice', timeout: 10_000 }).toBe(true)
  await page.locator('.transport-play').click()
  await expect.poll(() => playing(page)).toBe(false)
  await expect.poll(async () => near(await hz()), { message: 'stopped: the live voice again', timeout: 5_000 }).toBe(false)
})

test('Record video films the song typed in the studio: 9:16 with its sound; Cancel leaves no file', async ({ page, context }) => {
  test.setTimeout(240_000)
  const lazy: string[] = []
  context.on('request', r => { if (/song-video-[^/]*\.js/.test(r.url())) lazy.push(r.url()) })
  await newVoice(page)
  await lyrics(page, 'Hello there I am a voice')
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  const record = page.locator('[data-track="voice.record_video"]'), cancel = page.locator('[data-track="voice.video_cancel"]'), save = page.locator('[data-track="voice.video_save"]')
  await expect(record).toHaveText('Record video')
  await page.waitForLoadState('networkidle')
  expect(lazy, 'the filming loads only when Record video is pressed').toEqual([])

  // Cancel: a moment of filming, then Cancel; no file arrives and the song stops
  await record.click()
  await expect(cancel).toBeEnabled({ timeout: 60_000 })
  expect(lazy.length).toBeGreaterThan(0)
  await expect.poll(() => playing(page)).toBe(true)
  await expect(page.locator('.voice-video-note')).toHaveText(/^\d+s$/)
  await page.waitForTimeout(1_200)
  let arrived = false
  const none = page.waitForEvent('download', { timeout: 3_000 }).then(() => { arrived = true }).catch(() => {})
  await cancel.click()
  await none
  expect(arrived).toBe(false)
  await expect(record).toBeVisible()
  await expect.poll(() => playing(page)).toBe(false)

  // a take: film a few seconds from the top, then Save
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    (async () => {
      await record.click()
      await expect(save).toBeEnabled({ timeout: 60_000 })
      await page.waitForTimeout(3_000)
      await save.click()
    })(),
  ])
  expect(download.suggestedFilename()).toMatch(/-video\.(webm|mp4)$/)
  await expect(record).toBeVisible()
  const out = join(mkdtempSync(join(tmpdir(), 'song-video-')), download.suggestedFilename())
  await download.saveAs(out)
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,codec_type,duration', '-of', 'json', out]).toString())
  const video = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video')
  expect([video.width, video.height]).toEqual([720, 1280])
  expect(info.streams.some((s: { codec_type: string }) => s.codec_type === 'audio')).toBe(true)
  // the sound is the song's: not silent
  const levels = spawnSync('ffmpeg', ['-hide_banner', '-i', out, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
  const loudest = parseFloat(/max_volume: (-?[\d.]+) dB/.exec(levels)?.[1] ?? '-inf')
  expect(loudest, levels.slice(-400)).toBeGreaterThan(-50)
  let duration = Math.max(...info.streams.map((s: { duration?: string }) => parseFloat(s.duration ?? '')).filter(Number.isFinite))
  // a MediaRecorder webm often carries no duration: take how far ffmpeg read
  if (!Number.isFinite(duration)) { const [h, m, sec] = [...levels.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop()!.slice(1).map(Number); duration = h * 3600 + m * 60 + sec }
  expect(duration).toBeGreaterThan(2)
})
