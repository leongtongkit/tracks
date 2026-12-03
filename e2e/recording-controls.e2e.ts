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
const WAV_FILE = join(tmpdir(), 'tracks-recording-controls-clicks.wav')
writeFileSync(WAV_FILE, clicksWav())

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV_FILE}`] },
})

interface App {
  project: { tracks: { id: string; kind: string; clips: { id: string; start: number; length: number; audio?: { sampleId: string; fadeIn: number; fadeOut: number } }[] }[]; samples: Record<string, { name: string; duration: number }> }
  armedTrackId: string | null
  transport: { playing: boolean; positionBeat(): number; setPosition(b: number): void; stop(): void }
  mic?: { recording: boolean }
  micStartBeat: number
  micError: string | null
  song: { masterAnalyser: AnalyserNode } | null
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

async function emptySong(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
}

test('a fade dial drag runs as one gesture from 0 past 4 beats', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await emptySong(page)
  const tb = (n: string) => page.locator(`[data-track="${n}"]`)
  await tb('track.add.audio').click()
  // import audio onto the armed track, then open the clip
  await tb('clip.panel.instrument').click()
  const chooser = page.waitForEvent('filechooser')
  await tb('clip.audio_import').click()
  await (await chooser).setFiles(WAV_FILE)
  await page.locator('.lane').nth(4).locator('.clip').first().click()
  await tb('clip.panel.clip').click()
  const dial = tb('clip.fade_in')
  await expect(dial).toBeVisible()
  expect(await app(page, a => a.project.tracks[4].clips[0].audio?.fadeIn ?? 0)).toBe(0)
  // one continuous drag upward
  const box = (await dial.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - i * 60, { steps: 4 })
    await page.waitForTimeout(30)
  }
  await page.mouse.up()
  const fade = await app(page, a => a.project.tracks[4].clips[0].audio?.fadeIn ?? -1)
  expect(fade).toBeGreaterThanOrEqual(4)
  // the wheel still changes it (down from the 8-beat ceiling the drag reached)
  await dial.hover()
  await page.mouse.wheel(0, 120)
  await expect.poll(() => app(page, a => a.project.tracks[4].clips[0].audio?.fadeIn ?? -1)).toBeLessThan(fade)
})

test('a take recorded later in the clip sits where Rec began', async ({ page }) => {
  test.setTimeout(150_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await emptySong(page)
  const tb = (n: string) => page.locator(`[data-track="${n}"]`)
  await tb('track.add.audio').click()
  const record = async (ms: number): Promise<void> => {
    await tb('toolbar.record').click()
    await page.waitForFunction(() => (window as unknown as { __tracksApp: App }).__tracksApp.mic?.recording === true, null, { timeout: 20_000 })
    await page.waitForTimeout(ms)
    await tb('toolbar.record').click()
  }
  await record(2000) // take 1 from beat 0: 2 s = 4 beats at 120 bpm
  await expect.poll(() => app(page, a => a.project.tracks[4].clips.length)).toBe(1)
  // punch in at beat 3, inside take 1's clip [0, 4)
  await app(page, a => a.transport.setPosition(3))
  await record(1000) // take 2: 1 s of sound, 1.5 s of pad in front
  await expect.poll(() => app(page, a => a.project.tracks[4].clips[0].audio?.sampleId)).toBeTruthy()
  const punch = await app(page, a => a.micStartBeat) // where capture actually began
  const take2 = await app(page, a => {
    const c = a.project.tracks[4].clips[0]
    const id = c.audio!.sampleId
    return { id, meta: a.project.samples[id], start: c.start }
  })
  // the take's sample is padded with the punch-in offset, so it plays at the punch beat
  expect(punch).toBeGreaterThan(2.5) // it began later than take 1's start
  expect(punch).toBeLessThan(5)
  expect(take2.meta.duration).toBeGreaterThan(1 + punch * 0.5 - 0.1)
  expect(take2.meta.duration).toBeLessThan(1 + punch * 0.5 + 0.6)
  // and its sound really starts at the punch: play and watch the master meter
  const firstSound = await page.evaluate(async () => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    a.transport.setPosition(0)
    a.transport.stop()
    await new Promise(r => setTimeout(r, 200))
    const an = a.song!.masterAnalyser
    const buf = new Uint8Array(an.fftSize)
    const t0 = performance.now()
    let beatAtSound = -1
    ;(window as unknown as { __tracksApp: App & { togglePlay(): void } }).__tracksApp.togglePlay()
    for (let i = 0; i < 700; i++) {
      await new Promise(r => setTimeout(r, 20))
      an.getByteTimeDomainData(buf)
      let peak = 0
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128))
      if (peak > 30) { beatAtSound = a.transport.positionBeat(); break }
    }
    ;(window as unknown as { __tracksApp: App & { togglePlay(): void } }).__tracksApp.togglePlay()
    return { beatAtSound, waited: performance.now() - t0 }
  })
  expect(firstSound.beatAtSound).toBeGreaterThan(1) // main plays it at ~0
  expect(firstSound.beatAtSound).toBeLessThan(punch + 1.5)
})
