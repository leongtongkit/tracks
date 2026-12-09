import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The recording controls do what video 7 shows them doing (wi-c74bfb03): a fade dial
// drag works as one gesture, a later take sits where Rec began, and a microphone
// problem shows wherever the person is.

// the fake microphone's "voice": decaying clicks, four a second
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
const WAV_FILE = join(tmpdir(), 'tracks-record-voice-clicks.wav')
writeFileSync(WAV_FILE, clicksWav())

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV_FILE}`] },
})

type Call = { name: string; props?: Record<string, unknown> }
interface App {
  project: { tracks: { id: string; kind: string; clips: { audio?: { sampleId: string } }[] }[] }
  armedTrackId: string | null
  mic?: { recording: boolean }
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => ((window as unknown as { __calls?: Call[] }).__calls ?? []).slice())
const tb = (page: Page, id: string) => page.locator(`[data-track="${id}"]`)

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

async function waitForRecording(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as unknown as { __tracksApp: App }).__tracksApp.mic?.recording === true, null, { timeout: 20_000 })
}

test('one press creates and records an audio track', async ({ page }) => {
  await emptySong(page)
  await tb(page, 'track.record_voice').click()
  await waitForRecording(page)
  const id = await app(page, a => a.armedTrackId)
  expect(await app(page, a => a.project.tracks.find(t => t.id === a.armedTrackId)?.kind)).toBe('audio')
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'record_voice', props: expect.objectContaining({ track: 'new' }) }))
  await page.waitForTimeout(1000)
  await tb(page, 'toolbar.record').click()
  await expect.poll(() => app(page, a => a.project.tracks.find(t => t.id === a.armedTrackId)?.clips.length)).toBe(1)
  expect(await app(page, a => a.project.tracks.find(t => t.id === a.armedTrackId)?.clips[0].audio?.sampleId)).toBeTruthy()
  expect(await app(page, a => a.armedTrackId)).toBe(id)
})

test('one press records into the armed audio track', async ({ page }) => {
  await emptySong(page)
  await tb(page, 'track.add.audio').click()
  const before = await app(page, a => ({ id: a.armedTrackId, count: a.project.tracks.length }))
  await tb(page, 'track.record_voice').click()
  await waitForRecording(page)
  expect(await app(page, a => ({ id: a.armedTrackId, count: a.project.tracks.length }))).toEqual(before)
  await expect.poll(() => calls(page)).toContainEqual(expect.objectContaining({ name: 'record_voice', props: expect.objectContaining({ track: 'existing' }) }))
  await page.waitForTimeout(1000)
  await tb(page, 'toolbar.record').click()
  await expect.poll(() => app(page, a => a.project.tracks.find(t => t.id === a.armedTrackId)?.clips[0]?.audio?.sampleId)).toBeTruthy()
})
