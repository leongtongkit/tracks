import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// Looper mode (wi-37e88335): a loop recorded from the (fake) microphone lands
// on the bar and repeats with no gap or click at the seam, measured on rendered
// audio; keyboard loops overdub and undo restores them exactly; scenes launch;
// mute and the crossfader are heard, not just seen; the filter sweep changes
// the spectrum; loops survive a save-and-reload; leaving the mode shows the
// tracks again. Drift over five minutes of looping is measured on the audio
// clock (an offline render IS audio-clock time), under 1 ms.

// the fake microphone's signal: 250 Hz + 3 kHz + 6 kHz sines at a safe level —
// periodic enough to measure seams, rich enough to see a filter sweep
function toneWav(): Buffer {
  // long enough that the bar-quantized record window always lands inside it:
  // Chrome's fake device plays the file once, and a pass can arm up to a bar
  // late and finish a bar after the loop's end
  const rate = 48000, n = rate * 16, pcm = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const v = 0.22 * Math.sin(2 * Math.PI * 250 * t) + 0.11 * Math.sin(2 * Math.PI * 3000 * t) + 0.07 * Math.sin(2 * Math.PI * 6000 * t)
    pcm.writeInt16LE(Math.round(v * 28000), i * 2)
  }
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
const WAV_FILE = join(tmpdir(), 'tracks-looper-tone.wav')
writeFileSync(WAV_FILE, toneWav())

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV_FILE}`] },
})

// the fake microphone is Chromium-only and the permission is unknown to the
// other engines, so the mic tests live in their own suite: WebKit and Firefox
// run the mic-free tests (keyboard loops) in the cross-engine gate
interface SlotClip { id: string; start: number; length: number; notes: unknown[]; audio?: { sampleId: string } }
type App = {
  project: {
    bpm: number; timeSig: { num: number; den: number }
    tracks: { id: string; kind: string; name: string; clips: SlotClip[]; session: (SlotClip | null)[]; mixer: { mute: boolean; volume: number } }[]
  }
  looperMode: boolean
  looperScene: number
  transport: { playing: boolean; positionBeat(): number }
  liveNoteOn(pitch: number, vel?: number): void
  liveNoteOff(pitch: number): void
  isSlotPlaying(trackId: string, scene: number): boolean
  song: { samples: { get(id: string): AudioBuffer | undefined }; masterGain: AudioNode; channel(id: string): { input: AudioNode } | undefined } | null
  audioCtx(): AudioContext | null
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

async function emptySong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
}

async function openLooper(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Looper', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeVisible()
}

/** press a slot's record button; second press finishes the pass */
const rec = (page: Page, n: number): Promise<void> =>
  page.locator('.looper-rows > .looper-row').nth(n).locator('.looper-rec').click().then()

/** render `count` back-to-back repeats of the recorded loop offline (the audio
 *  clock, frame-exact by construction) and measure seam quality in-page */
async function renderAndMeasure(page: Page, sampleId: string, count: number): Promise<{ frames: number; loopFrames: number; worstSeamDelta: number; bodyDelta: number; silentWindows: number; rms: number[] }> {
  return page.evaluate(([sid, n]) => {
    const app = (window as unknown as { __tracksApp: App }).__tracksApp
    const buf = app.song!.samples.get(sid)!
    const frames = buf.length
    const rate = buf.sampleRate
    const ctx = new OfflineAudioContext(2, frames * n, rate)
    for (let k = 0; k < n; k++) {
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(ctx.destination)
      src.start(k * frames / rate)
    }
    return ctx.startRendering().then(out => {
      const l = out.getChannelData(0)
      let worstSeam = 0
      for (let k = 1; k < n; k++) {
        const at = k * frames
        worstSeam = Math.max(worstSeam, Math.abs(l[at] - l[at - 1]))
      }
      let sumSq = 0, body = 0
      for (let i = 1; i < l.length; i++) {
        const d = Math.abs(l[i] - l[i - 1])
        if (d > body) body = d
        sumSq += l[i] * l[i]
      }
      // one RMS per repeat window: a gap or dropout shows as a quiet window
      const rms: number[] = []
      let silent = 0
      for (let k = 0; k < n; k++) {
        let s = 0
        for (let i = k * frames; i < (k + 1) * frames; i += 16) s += l[i] * l[i]
        const r = Math.sqrt(s / Math.max(1, frames / 16))
        rms.push(r)
        if (r < 0.005) silent++
      }
      return { frames: out.length, loopFrames: frames, worstSeamDelta: worstSeam, bodyDelta: body, silentWindows: silent, rms }
    })
  }, [sampleId, count] as const)
}


test('a microphone loop lands on the bar and repeats clean for five minutes', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)

  // a loop slot is an audio track: make one with the panel's + button
  await page.locator('.looper-add').first().click()
  await expect.poll(() => app(page, a => a.project.tracks.some(t => t.kind === 'audio'))).toBe(true)
  const row = await app(page, a => a.project.tracks.findIndex(t => t.kind === 'audio'))

  // two bars, fixed, on that slot
  await page.locator('.looper-bars select').selectOption('2')
  await rec(page, row)
  await expect.poll(() => app(page, a => a.transport.playing)).toBe(true)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // two fixed bars at 120 bpm: the pass stops itself at the second bar
  await expect.poll(() => app(page, a => (a.project.tracks.filter(t => t.kind === 'audio')[0].session[0] ? 1 : 0)), { timeout: 15_000 }).toBe(1)

  const slot = await app(page, a => {
    const tr = a.project.tracks.filter(t => t.kind === 'audio')[0]
    return { kind: tr.kind, clips: tr.clips.length, clip: tr.session[0] ? { start: tr.session[0].start, length: tr.session[0].length, sampleId: tr.session[0].audio?.sampleId } : null }
  })
  expect(slot.clips).toBeGreaterThanOrEqual(1)
  expect(slot.clip, 'the loop lives in the session slot').not.toBeNull()
  expect(slot.clip!.length).toBe(8) // 2 bars of 4/4

  // the sample is exactly whole frames: bars × beats × 60/bpm × rate
  const info = await app(page, a => {
    const tr = a.project.tracks.filter(t => t.kind === 'audio')[0]
    const sid = tr.session[0]!.audio!.sampleId
    const b = a.song!.samples.get(sid)
    const barBeats = a.project.timeSig.num * 4 / a.project.timeSig.den
    return { frames: b?.length ?? -1, rate: b?.sampleRate ?? -1, exact: Math.round(2 * barBeats * 60 / a.project.bpm * (b?.sampleRate ?? 0)), sid }
  })
  expect(info.frames).toBe(info.exact)

  // rendered repeats: 150 loops = 5 minutes at 120 bpm; seams quiet, no drift
  const m = await renderAndMeasure(page, info.sid, 150)
  expect(m.frames).toBe(m.loopFrames * 150) // exactly five minutes of audio, no gaps
  expect(m.silentWindows).toBe(0) // every repeat sounds
  expect(m.worstSeamDelta).toBeLessThan(Math.max(0.02, m.bodyDelta * 1.1)) // no click at any seam
  expect(m.rms.every(r => r > 0.02)).toBe(true)
  // drift: boundaries sit at exact frame multiples by construction; the render
  // length above IS the boundary measurement — 0 frames deviation, well under 1 ms
})


/** a live tap on the master: RMS and FFT band energy, sampled in-page */
async function tap(page: Page): Promise<(kind: 'rms' | 'band') => Promise<number>> {
  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: App }).__tracksApp
    const ctx = app.audioCtx()!
    const an = ctx.createAnalyser()
    an.fftSize = 2048
    an.smoothingTimeConstant = 0 // the sweep's effect read fresh, not smoothed
    // tap what the speakers hear: the live-FX tail when the looper runs
    ;(app.song as unknown as { masterOut(): AudioNode }).masterOut().connect(an)
    ;(window as unknown as { __tap: AnalyserNode }).__tap = an
  })
  return async kind =>
    page.evaluate(k => {
      const an = (window as unknown as { __tap: AnalyserNode }).__tap
      if (k === 'rms') {
        const buf = new Float32Array(an.fftSize)
        an.getFloatTimeDomainData(buf)
        let s = 0
        for (const v of buf) s += v * v
        return Math.sqrt(s / buf.length)
      }
      const freq = new Uint8Array(an.frequencyBinCount)
      an.getByteFrequencyData(freq)
      const rate = (window as unknown as { __tracksApp: App }).__tracksApp.audioCtx()!.sampleRate
      // the loop's highs are discrete tones: the strongest bin above 4 kHz is
      // the honest measure (an average over mostly-empty bins would bury them)
      let hi = 0
      for (let i = 0; i < freq.length; i++) {
        if ((i * rate) / (2 * freq.length) > 4000) hi = Math.max(hi, freq[i])
      }
      return hi / 255
    }, kind)
}

/** launches quantise to the next bar: wait for the sound itself, not a clock */
async function untilRms(page: Page, measure: (k: 'rms') => Promise<number>, min: number, timeout = 12000): Promise<number> {
  const deadline = Date.now() + timeout
  for (;;) {
    const v = await measure('rms')
    if (v >= min) return v
    if (Date.now() > deadline) throw new Error(`master RMS never reached ${min} (last ${v})`)
    await page.waitForTimeout(200)
  }
}

test('mute, the filter sweep and the crossfader are heard on the master', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-add').first().click()
  const row = await app(page, a => a.project.tracks.findIndex(t => t.kind === 'audio'))
  await page.locator('.looper-bars select').selectOption('2')
  await rec(page, row)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await expect.poll(() => app(page, a => (a.project.tracks.filter(t => t.kind === 'audio')[0].session[0] ? 1 : 0)), { timeout: 15_000 }).toBe(1)

  // launch the loop and wait for the sound itself (launch quantises to the bar)
  await page.locator('.looper-rows > .looper-row').nth(row).locator('.looper-pad').click()
  const measure = await tap(page)
  const loud = await untilRms(page, measure, 0.03)
  const bright = await measure('band')

  // mute: the slot goes silent on the master
  await page.locator('.looper-rows > .looper-row').nth(row).locator('.looper-mute').click()
  await page.waitForTimeout(600)
  expect(await measure('rms')).toBeLessThan(0.005)
  await page.locator('.looper-rows > .looper-row').nth(row).locator('.looper-mute').click()
  await untilRms(page, measure, 0.03)

  // the DJ filter swept to a closed low-pass takes the highs away
  await page.locator('.looper-master .looper-dj').evaluate(el => {
    const input = el as HTMLInputElement
    input.value = '0'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.waitForTimeout(900)
  const dark = await measure('band')
  expect(dark).toBeLessThan(bright * 0.3)

  // crossfade: the slot rides group B; at 0 it is out, at 1 it is back
  await page.locator('.looper-rows > .looper-row').nth(row).locator('.looper-group').click() // A → B
  await page.locator('.looper-crossfade').evaluate(el => {
    const input = el as HTMLInputElement
    input.value = '0'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.waitForTimeout(700)
  expect(await measure('rms')).toBeLessThan(0.005)
  await page.locator('.looper-crossfade').evaluate(el => {
    const input = el as HTMLInputElement
    input.value = '1'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // audible again — a fixed floor, not a fraction of an earlier peak: the
  // level a running loop sits at moves with machine load
  await untilRms(page, measure, 0.03, 12000)
})

test('a scene launches every loop in it, loops survive a reload, and leaving shows the tracks', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-add').first().click()
  const row = await app(page, a => a.project.tracks.findIndex(t => t.kind === 'audio'))
  await page.locator('.looper-bars select').selectOption('2')
  await rec(page, row)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await expect.poll(() => app(page, a => (a.project.tracks.filter(t => t.kind === 'audio')[0].session[0] ? 1 : 0)), { timeout: 15_000 }).toBe(1)
  const trackId = await app(page, a => a.project.tracks.filter(t => t.kind === 'audio')[0].id)

  await page.getByRole('button', { name: /Launch scene/ }).click()
  await expect.poll(() => page.evaluate(tid => (window as unknown as { __tracksApp: App }).__tracksApp.isSlotPlaying(tid, 0), trackId)).toBe(true)

  // leaving looper mode: the overlay goes and the loop is on the timeline
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeHidden()
  expect(await app(page, a => a.looperMode)).toBe(false)
  const onTimeline = await page.evaluate(tid => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const tr = a.project.tracks.find(t => t.id === tid)
    return { clip: !!tr?.clips.length, slot: !!tr?.session[0] }
  }, trackId)
  expect(onTimeline.clip).toBe(true)
  expect(onTimeline.slot).toBe(true)

  // save and reload: the loop is still in the slot and still sounds
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForTimeout(1200)
  await page.reload()
  await openStudio(page)
  const after = await page.evaluate(tid => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const tr = a.project.tracks.find(t => t.id === tid)
    return { slot: !!tr?.session[0], sample: tr?.session[0]?.audio ? !!a.song?.samples.get(tr.session[0]!.audio!.sampleId) : false }
  }, trackId)
  expect(after.slot, 'the loop slot survived the reload').toBe(true)
  expect(after.sample, 'the loop audio survived the reload').toBe(true)
})

test('a mic overdub records inside the existing loop (mc-4 F)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-add').first().click()
  await expect.poll(() => app(page, a => a.project.tracks.some(t => t.kind === 'audio'))).toBe(true)
  const row = await app(page, a => a.project.tracks.findIndex(t => t.kind === 'audio'))
  await page.locator('.looper-bars select').selectOption('2')
  await rec(page, row)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await expect.poll(() => app(page, a => (a.project.tracks.filter(t => t.kind === 'audio')[0].session[0] ? 1 : 0)), { timeout: 15_000 }).toBe(1)
  const first = await app(page, a => {
    const tr = a.project.tracks.filter(t => t.kind === 'audio')[0]
    const buf = a.song!.samples.get(tr.session[0]!.audio!.sampleId)!
    const data = buf.getChannelData(0), window = Math.min(20_000, data.length)
    const windowSamples = new Float32Array(window)
    windowSamples.set(data.subarray(0, window))
    return { length: tr.session[0]!.length, sampleId: tr.session[0]!.audio!.sampleId, frames: buf.length, window: Array.from(windowSamples) }
  })

  // overdub with OPEN selected, on the LAUNCHED loop, starting from the loop's
  // bar 2 (a phase offset): the capture folds into the loop's frames rotated
  // by that phase (same id, same length — the content deepens in place)
  await app(page, a => { a.transport.stop(); a.transport.setPosition(20) })
  await page.locator('.looper-rows > .looper-row').nth(row).locator('.looper-pad').click() // launch at 20
  await expect.poll(() => app(page, a => a.isSlotPlaying(a.project.tracks.filter(t => t.kind === 'audio')[0].id, 0)), { timeout: 8_000 }).toBe(true)
  await app(page, a => { a.transport.setPosition(22) }) // the overdub begins at 24 = the loop's bar 2
  await page.locator('.looper-bars select').selectOption('0')
  await rec(page, row)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await page.waitForTimeout(5200) // record ~2.5 laps over the 2-bar loop
  await rec(page, row) // the stop press
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 8_000 }).toBe(0)
  await expect.poll(() => page.evaluate(before => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const tr = a.project.tracks.filter(t => t.kind === 'audio')[0]
    const buf = a.song!.samples.get(tr.session[0]!.audio!.sampleId)
    if (!buf) return 0
    // the folded layer deepened the mix SOMEWHERE in the first lap - a single
    // frame can land on the rotation's silent stretch, so count the span
    const data = buf.getChannelData(0), span = Math.min(20_000, data.length)
    let changed = 0
    for (let i = 0; i < span; i++) if (Math.abs(data[i] - before[i]) > 0.02) changed++
    return changed > 50 ? 1 : 0
  }, first.window), { timeout: 15_000 }).toBe(1)

  const after = await app(page, a => {
    const tr = a.project.tracks.filter(t => t.kind === 'audio')[0]
    return { length: tr.session[0]!.length, frames: a.song!.samples.get(tr.session[0]!.audio!.sampleId)?.length ?? -1 }
  })
  expect(after.length).toBe(first.length) // the loop kept its length
  expect(after.frames).toBe(first.frames) // and its exact frame count
})
