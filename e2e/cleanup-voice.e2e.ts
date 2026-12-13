import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// "Clean up voice": the DPDFNet model strips fan and room noise from an
// imported clip, the switch is non-destructive (off restores the original
// sample bit for bit), it survives a reload, and the worker, the model and
// the ONNX runtime are fetched only when the switch is first pressed. A
// failed model download answers plainly and the switch works again.

const CLEANER = /cleanup-worker|dpdfnet|ort-wasm/

/** The probe signal: a sung 'ah' (glottal train through the three 'ah'
 *  formants, with vibrato) between noise-only head and tail stretches — the
 *  spec's exit-bar mix. Generated at 44,100 Hz: one resample into the model's
 *  rate either way (the browser decodes to the context rate, the cleaner
 *  upsamples once), which is the chain the round-trip test proves keeps the
 *  bar — a double-resampled 48k synthetic trips the model's deep-suppression
 *  mode on its perfectly steady harmonics, which real singing resists (the
 *  real-take probe holds -2.1 dB through the same chain). */
/** A sung ah over fan noise: peak-matched noise by default, or noise whose RMS sits noiseUnderDb under the note's. */
export function noisyAh(rate = 48000, noiseUnderDb?: number): Float32Array {
  const head = Math.floor(rate * 1.5)
  const tail = Math.floor(rate * 1.5)
  const noteLen = Math.floor(rate * 3)
  const n = head + noteLen + tail
  const phase = new Float64Array(noteLen)
  let ph = 0
  for (let i = 0; i < noteLen; i++) {
    const inst = 220 * 2 ** ((35 * Math.sin(2 * Math.PI * 5.2 * (i / rate))) / 1200)
    ph += (2 * Math.PI * inst) / rate
    phase[i] = ph
  }
  let src = new Float64Array(noteLen)
  let peakSrc = 0
  for (let h = 1; h < 60 && 220 * h <= rate / 2 - 100; h++) {
    for (let i = 0; i < noteLen; i++) {
      src[i] += Math.sin(h * phase[i]) / h ** 1.4
      peakSrc = Math.max(peakSrc, Math.abs(src[i]))
    }
  }
  for (let i = 0; i < noteLen; i++) src[i] /= peakSrc || 1
  const note = new Float64Array(noteLen)
  for (const [fc, q, gain] of [[730, 8, 1.0], [1090, 10, 0.55], [2440, 12, 0.25]] as const) {
    const w0 = (2 * Math.PI * fc) / rate
    const r = 1 - w0 / (2 * q)
    const a1 = 2 * r * Math.cos(w0)
    const a2 = -(r * r)
    let y1 = 0, y2 = 0
    for (let i = 0; i < noteLen; i++) {
      const y = src[i] + a1 * y1 + a2 * y2
      y2 = y1
      y1 = y
      note[i] += gain * (1 - r) * y
    }
  }
  let peakNote = 0
  for (let i = 0; i < noteLen; i++) {
    const t = i / rate
    note[i] *= Math.min(1, Math.min(t / 0.15, (3 - t) / 0.25))
    peakNote = Math.max(peakNote, Math.abs(note[i]))
  }
  for (let i = 0; i < noteLen; i++) note[i] /= peakNote || 1
  // fan + room noise, seeded, peak-matched to the note
  let seed = 20261212
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x40000000 - 0.5
  }
  const a = Math.exp((-2 * Math.PI * 800) / rate)
  let lp = 0
  let noisePeak = 0
  const noise = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    lp = (1 - a) * rand() + a * lp
    noise[i] = lp + rand() * 0.15
    noisePeak = Math.max(noisePeak, Math.abs(noise[i]))
  }
  const rmsOf = (x: Float64Array): number => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length)
  const gain = noiseUnderDb === undefined
    ? 1 / (noisePeak || 1)
    : (rmsOf(note) * 10 ** (-noiseUnderDb / 20)) / (rmsOf(noise) || 1)
  const out = new Float32Array(n)
  let mixPeak = 0
  for (let i = 0; i < n; i++) {
    const clean = i >= head && i < head + noteLen ? note[i - head] : 0
    out[i] = clean + noise[i] * gain
    mixPeak = Math.max(mixPeak, Math.abs(out[i]))
  }
  for (let i = 0; i < n; i++) out[i] /= mixPeak * 1.05
  return out
}

export function wav(samples: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

type Call = { name: string; props?: Record<string, unknown> }
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => ((window as unknown as { __calls?: Call[] }).__calls ?? []).slice())

function watchPageErrors(page: Page): string[] {
  const problems: string[] = []
  page.on('console', m => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`))
  return problems
}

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

async function importClip(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.getByRole('button', { name: '+ Audio', exact: true }).click()
  await page.locator('[data-track="clip.panel.instrument"]').click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-track="clip.audio_import"]').click()
  await (await chooser).setFiles({ name, mimeType: 'audio/wav', buffer })
}

interface RegionShape { sampleId: string, cleanupFrom?: string }
interface ClipShape { id: string, audio: RegionShape | undefined }
const clipState = (page: Page): Promise<ClipShape> => page.evaluate(() => {
  const app = (window as unknown as { __tracksApp: { project: { tracks: { clips: ClipShape[] }[] } } }).__tracksApp
  const track = app.project.tracks.find(t => t.clips.some(c => c.audio))
  return track!.clips.find(c => c.audio)!
})

/** A stable hash of a sample's channels, for bit-for-bit comparison. */
const sampleHash = async (page: Page, id: string): Promise<string> => page.evaluate((sid: string) => {
  const s = (window as unknown as { __tracksSampleChannels: (id: string) => { rate: number, channels: Float32Array[] } | null }).__tracksSampleChannels(sid)
  if (!s) return 'missing'
  let h = `${s.rate}:${s.channels.length}`
  for (const ch of s.channels) {
    let acc = 0x811c9dc5
    for (let i = 0; i < ch.length; i++) {
      acc ^= Math.round(ch[i]! * 32768)
      acc = Math.imul(acc, 0x01000193) >>> 0
    }
    h += `:${acc.toString(16)}`
  }
  return h
}, id)

test('Clean up voice strips the noise, keeps the singing, restores the original exactly, and survives a reload', async ({ page, context }) => {
  test.setTimeout(300_000)
  const problems = watchPageErrors(page)
  const fetched: string[] = []
  context.on('request', r => { if (CLEANER.test(r.url())) fetched.push(r.url()) })
  await emptySong(page)
  await importClip(page, 'noisy-voice.wav', wav(noisyAh(44100), 44100))
  await page.waitForLoadState('networkidle')
  expect(fetched, 'nothing of the voice cleaner is fetched before the press').toEqual([])

  // the clip bar appears once the import lands
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })

  const before = await clipState(page)
  const originalId = before.audio!.sampleId
  const originalHash = await sampleHash(page, originalId)
  expect(originalHash).not.toBe('missing')

  // the clip bar's press opens the panel on the Cleanup section, which runs it
  await bar.getByRole('button', { name: 'Clean up voice' }).click()
  const status = page.locator('[data-track="clip.voice_cleanup"] ~ [role=status] >> visible=true')
  await expect(status).toHaveText('Cleaned: fan and room noise removed. Switch off to hear the original.', { timeout: 240_000 })
  await expect(status).toBeInViewport()
  expect(fetched.some(u => /cleanup-worker/.test(u)) && fetched.some(u => /dpdfnet/.test(u)), 'the worker and the model were fetched on the press').toBe(true)

  // the region keeps the original and points at the cleaned take
  const after = await clipState(page)
  expect(after.audio!.cleanupFrom).toBe(originalId)
  expect(after.audio!.sampleId).not.toBe(originalId)

  // the audio itself: the spec's exit bar, measured on the real app's samples
  const bars = await page.evaluate((ids: { clean: string, original: string }) => {
    const get = (window as unknown as { __tracksSampleChannels: (id: string) => { rate: number, channels: Float32Array[] } | null }).__tracksSampleChannels
    const orig = get(ids.original)
    const clean = get(ids.clean)
    if (!orig || !clean) return null
    const rms = (ch: Float32Array, rate: number, from: number, to: number): number => {
      const i0 = Math.floor(from * rate), i1 = Math.floor(to * rate)
      let s = 0
      for (let i = i0; i < i1; i++) s += ch[i]! * ch[i]!
      return 20 * Math.log10(Math.sqrt(s / (i1 - i0)) + 1e-12)
    }
    const o = orig.channels[0]!, c = clean.channels[0]!
    return {
      dropHead: rms(o, orig.rate, 0.2, 1.4) - rms(c, clean.rate, 0.2, 1.4),
      dropTail: rms(o, orig.rate, 4.6, 5.8) - rms(c, clean.rate, 4.6, 5.8),
      // the sung note's own level: the original's power over the note minus
      // the noise floor's (the same noise runs under the note), against the
      // cleaned note; the noise removed is not counted as voice lost
      sungLevel: rms(c, clean.rate, 1.5, 4.5)
        - 10 * Math.log10(10 ** (rms(o, orig.rate, 1.5, 4.5) / 10) - 10 ** (rms(o, orig.rate, 0.2, 1.4) / 10) + 1e-24),
    }
  }, { clean: after.audio!.sampleId, original: originalId })
  expect(bars, 'both samples are in the store').not.toBeNull()
  expect(bars!.dropHead, 'the noise-only head drops by at least 10 dB').toBeGreaterThanOrEqual(10)
  expect(bars!.dropTail, 'the noise-only tail drops by at least 10 dB').toBeGreaterThanOrEqual(10)
  expect(Math.abs(bars!.sungLevel), 'the sung note keeps its level within 3 dB').toBeLessThanOrEqual(3)

  // the counted use
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'voice_cleanup', props: expect.objectContaining({ on: 1 }) }))

  // a reload keeps it: the project remembers the region, IndexedDB the samples
  await page.reload()
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  // the audio scrim is back after the reload (the autoplay gate): click it away
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click()
  const reloaded = await clipState(page)
  expect(reloaded.audio!.cleanupFrom).toBe(originalId)
  expect(reloaded.audio!.sampleId).toBe(after.audio!.sampleId)

  // off restores the original, bit for bit
  await page.locator('.lane .clip').first().click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  const offSwitch = page.locator('[data-track="clip.voice_cleanup"] >> visible=true')
  await expect(offSwitch).toBeVisible()
  await offSwitch.click()
  await expect(status).toHaveText('Original recording restored.', { timeout: 30_000 })
  await expect(status).toBeInViewport()
  const off = await clipState(page)
  expect(off.audio!.sampleId).toBe(originalId)
  expect(off.audio!.cleanupFrom).toBeUndefined()
  expect(await sampleHash(page, originalId), 'the restored sample is bit for bit the original').toBe(originalHash)
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'voice_cleanup', props: expect.objectContaining({ on: 0 }) }))
  expect(problems, 'the cleanup flow logs no console or page errors').toEqual([])
})

test('a silent clip says so, and a failed model download answers plainly and recovers', async ({ page }) => {
  test.setTimeout(240_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  await importClip(page, 'quiet.wav', wav(new Float32Array(22050 * 2), 22050))
  const status = page.locator('[data-track="clip.voice_cleanup"] ~ [role=status] >> visible=true')
  // the silent clip: open the clip panel on the Clip tab and press there
  await page.locator('.lane .clip').first().click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  await page.locator('[data-track="clip.voice_cleanup"]').click()
  await expect(status).toHaveText('This clip is silent, so there is nothing to clean up.', { timeout: 30_000 })
  await expect(status).toBeInViewport()

  // a noisy clip whose model download is refused
  await page.route(/dpdfnet2_48khz_hr/, route => route.abort())
  await importClip(page, 'noisy-voice.wav', wav(noisyAh(44100), 44100))
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  await bar.getByRole('button', { name: 'Clean up voice' }).click()
  await expect(status).toHaveText('The voice cleaner could not load. Check your connection and try again.', { timeout: 60_000 })
  await expect(status).toBeInViewport()
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'voice_cleanup_error', props: expect.objectContaining({ kind: 'download' }) }))
  // nothing was switched on
  const failed = await clipState(page)
  expect(failed.audio!.cleanupFrom).toBeUndefined()

  // the download works again once the network does
  await page.unroute(/dpdfnet2_48khz_hr/)
  await page.locator('[data-track="clip.voice_cleanup"]').click()
  await expect(status).toHaveText('Cleaned: fan and room noise removed. Switch off to hear the original.', { timeout: 240_000 })
  expect(problems, 'the failure path logs no console or page errors').toEqual([])
})

test('the Record my voice option sits with the mic settings and stores its choice', async ({ page }) => {
  test.setTimeout(60_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const cleanup = page.locator('select[data-track="settings.voice_cleanup"]')
  await expect(cleanup).toBeAttached()
  await cleanup.selectOption('true')
  const stored = await page.evaluate(() => localStorage.getItem('tracks.settings.v1'))
  expect(stored && JSON.parse(stored).voiceCleanup).toBe(true)
  expect(problems, 'the settings row logs no console or page errors').toEqual([])
})

test('a take with no background noise is left as recorded, says so beside the switch, and never downloads the model', async ({ page, context }) => {
  test.setTimeout(120_000)
  const problems = watchPageErrors(page)
  const fetched: string[] = []
  context.on('request', r => { if (CLEANER.test(r.url())) fetched.push(r.url()) })
  await emptySong(page)
  // the sung note between stretches of digital silence: nothing for the cleaner to remove
  const rate = 44100
  const noisy = noisyAh(rate)
  const clean = new Float32Array(noisy.length)
  const note = (t: number): number => Math.sin(2 * Math.PI * 220 * t) * 0.3 + Math.sin(2 * Math.PI * 440 * t) * 0.15
  for (let i = Math.floor(rate * 1.5); i < Math.floor(rate * 4.5); i++) clean[i] = note(i / rate)
  await importClip(page, 'clean-voice.wav', wav(clean, rate))
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  await bar.getByRole('button', { name: 'Clean up voice' }).click()
  const status = page.locator('[data-track="clip.voice_cleanup"] ~ [role=status] >> visible=true')
  await expect(status).toHaveText('This take is already clean: there is no background noise to remove, so it stays as recorded.', { timeout: 30_000 })
  await expect(status).toBeInViewport()
  expect((await clipState(page)).audio!.cleanupFrom, 'nothing was switched on').toBeUndefined()
  expect(fetched.filter(u => /dpdfnet/.test(u)), 'the model is never downloaded for a clean take').toEqual([])
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'voice_cleanup_error', props: expect.objectContaining({ kind: 'already_clean' }) }))
  expect(problems, 'no console or page errors').toEqual([])
})

test('a press during the run stops it, leaves the original untouched, and the next press runs clean', async ({ page }) => {
  test.setTimeout(300_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  // four takes back to back (24 s), so the run lasts long enough to press during it
  // even on a fast machine, where one 6 s take cleans in under a second
  const take = noisyAh(44100)
  const long = new Float32Array(take.length * 4)
  for (let k = 0; k < 4; k++) long.set(take, k * take.length)
  await importClip(page, 'noisy-voice.wav', wav(long, 44100))
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  const originalId = (await clipState(page)).audio!.sampleId
  const originalHash = await sampleHash(page, originalId)
  await bar.getByRole('button', { name: 'Clean up voice' }).click()
  // the switch reads its progress while the cleaner works; a press then stops it
  const button = page.locator('[data-track="clip.voice_cleanup"]')
  await expect(button).toHaveText(/Cleaning \d+%/, { timeout: 120_000 })
  await button.click()
  const status = page.locator('[data-track="clip.voice_cleanup"] ~ [role=status] >> visible=true')
  await expect(status).toHaveText('Stopped.', { timeout: 30_000 })
  await expect(status).toBeInViewport()
  const stopped = await clipState(page)
  expect(stopped.audio!.sampleId, 'the stopped run switched nothing on').toBe(originalId)
  expect(stopped.audio!.cleanupFrom).toBeUndefined()
  expect(await sampleHash(page, originalId), 'the original is untouched').toBe(originalHash)
  expect((await calls(page)).filter(c => c.name === 'voice_cleanup_error'), 'a stop is not reported as an error').toEqual([])
  // the stopped run leaves nothing behind: the next press runs to the end
  await button.click()
  await expect(status).toHaveText('Cleaned: fan and room noise removed. Switch off to hear the original.', { timeout: 240_000 })
  await expect(status).toBeInViewport()
  expect((await clipState(page)).audio!.cleanupFrom).toBe(originalId)
  expect(problems, 'stopping logs no console or page errors').toEqual([])
})

test('a take the cleaner would dull keeps its original and says so beside the switch', async ({ page }) => {
  test.setTimeout(300_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  // faint fan noise far under the note: enough floor to try, too little for the model to leave the voice alone
  await importClip(page, 'faint-noise.wav', wav(noisyAh(44100, 40), 44100))
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  const originalId = (await clipState(page)).audio!.sampleId
  const originalHash = await sampleHash(page, originalId)
  await bar.getByRole('button', { name: 'Clean up voice' }).click()
  const status = page.locator('[data-track="clip.voice_cleanup"] ~ [role=status] >> visible=true')
  await expect(status).toHaveText('Cleaning would dull the singing on this take, so the original is kept.', { timeout: 240_000 })
  await expect(status).toBeInViewport()
  const kept = await clipState(page)
  expect(kept.audio!.sampleId).toBe(originalId)
  expect(kept.audio!.cleanupFrom).toBeUndefined()
  expect(await sampleHash(page, originalId), 'the original is untouched').toBe(originalHash)
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'voice_cleanup_error', props: expect.objectContaining({ kind: 'dulls_voice' }) }))
  expect(problems, 'no console or page errors').toEqual([])
})
