import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The mic-free half of the looper suite: keyboard loops overdub and undo
// restores them exactly. It runs in every engine — WebKit and Firefox have no
// fake microphone, so their cross-engine gate is this file (the microphone
// tests live in looper.e2e.ts, Chromium-only).

interface SlotClip { notes: { start: number; dur: number; pitch: number; vel: number }[] }
type App = {
  project: {
    loop: { on: boolean; start: number; end: number }
    tracks: { id: string; kind: string; clips: SlotClip[]; session: (SlotClip | null)[] }[]
  }
  looperMode: boolean
  isSlotPlaying(trackId: string, scene: number): boolean
  transport: { playing: boolean; positionBeat(): number; setPosition(beat: number): void; stop(): void }
  liveNoteOn(pitch: number, vel?: number): void
  liveNoteOff(pitch: number): void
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

const rec = (page: Page, n: number): Promise<void> =>
  page.locator('.looper-rows > .looper-row').nth(n).locator('.looper-rec').click().then()

test('a keyboard loop overdubs and undo restores it exactly', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  // the empty song's first track is an instrument: record keys into slot 1
  const kind = await app(page, a => a.project.tracks[0].kind)
  expect(['synth', 'drums', 'sampler', 'pads']).toContain(kind)

  await page.locator('.looper-bars select').selectOption('1')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // play a note into the loop through the same live path the keyboard uses
  await app(page, a => { a.liveNoteOn(60, 0.8) })
  await page.waitForTimeout(300)
  await app(page, a => { a.liveNoteOff(60) })
  // a fixed length stops itself on its last bar — no second press
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0] ? a.project.tracks[0].session[0]!.notes.length : 0), { timeout: 12_000 }).toBe(1)

  const first = await app(page, a => a.project.tracks[0].session[0]?.notes.map(n => [n.start, n.dur, n.pitch]))
  expect(first?.length).toBe(1)

  // overdub a second layer (also auto-stops)
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(67, 0.7) })
  await page.waitForTimeout(250)
  await app(page, a => { a.liveNoteOff(67) })
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0]?.notes.length ?? 0), { timeout: 12_000 }).toBe(2)

  const both = await app(page, a => a.project.tracks[0].session[0]?.notes.map(n => n.pitch))
  expect(both?.sort()).toEqual([60, 67])

  // undo restores the exact first layer
  await page.getByRole('button', { name: 'Undo layer' }).click()
  const undone = await app(page, a => a.project.tracks[0].session[0]?.notes.map(n => [n.start, n.dur, n.pitch]))
  expect(undone).toEqual(first)
})

test('an open pass rounds up to the bars actually played (mc-4 A)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('0') // open, the default
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // notes spread past the first bar, like a real take
  for (const [wait, pitch] of [[300, 60], [2400, 64], [2000, 67]] as const) {
    await page.evaluate(p => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(p, 0.8), pitch)
    await page.waitForTimeout(250)
    await page.evaluate(p => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(p), pitch)
    await page.waitForTimeout(wait)
  }
  await rec(page, 0) // the second press, ~2.5 bars in
  const pass = await app(page, a => {
    const clip = a.project.tracks[0].session[0]
    return { length: clip?.length, pitches: clip?.notes.map(n => Math.round(n.start * 10) / 10) }
  })
  // the exact bar count moves with machine timing; the regression is that the
  // loop is WHOLE BARS long and never collapses to the one-bar default
  expect(pass.length! % 4).toBe(0)
  expect(pass.length!).toBeGreaterThanOrEqual(12)
  expect(pass.pitches?.length).toBe(3) // nothing silently lost
})

test('a fixed one-bar pass stops itself on the bar and the loop plays (mc-4 B)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('1')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(60, 0.8) })
  await page.waitForTimeout(300)
  await app(page, a => { a.liveNoteOff(60) })
  // no second press: the pass must land by itself within the bar after the next
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0] ? a.project.tracks[0].session[0]!.notes.length : 0), { timeout: 12_000 }).toBe(1)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 4_000 }).toBe(0)
  const clip = await app(page, a => a.project.tracks[0].session[0]!)
  expect(clip.length).toBe(4)
})

test('a pass caught nothing says so (mc-4 B)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await rec(page, 0)
  // a quick machine can cross the bar before the first poll: armed OR rolling
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await rec(page, 0) // pressed again with no note played
  await expect(page.locator('.looper-notice')).not.toBeEmpty()
  expect(await app(page, a => a.looperMode)).toBe(true)
})

test('a pass across the song loop end keeps its notes (mc-4 C)', async ({ page }) => {
  await emptySong(page)
  // loop the song 0-32, like the starter song does
  await app(page, a => { a.project.loop = { on: true, start: 0, end: 32 } })
  await app(page, a => { a.transport.setPosition(30.5) })
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('2')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await page.waitForTimeout(600) // the wrap happens while recording
  await app(page, a => { a.liveNoteOn(60, 0.8) })
  await page.waitForTimeout(300)
  await app(page, a => { a.liveNoteOff(60) })
  await page.waitForTimeout(3200)
  await rec(page, 0)
  const pass = await app(page, a => {
    const clip = a.project.tracks[0].session[0]
    return { length: clip?.length, notes: clip?.notes.map(n => [Math.round(n.start * 10) / 10, n.pitch]) }
  })
  expect(pass.length).toBe(8)
  expect(pass.notes?.length).toBe(1)
  expect(pass.notes![0][0]).toBeGreaterThan(0) // where it was played, not beat 0
})

test('mute, the filter sweep and the crossfader are heard from a keys loop (mc-4 D)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('1')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // hold a HIGH note across the whole bar: sustained (every measurement lands
  // on sounding audio) and bright (its harmonics sit where the filter sweep is
  // measured — a low note's highs can start under the analyser's floor)
  await app(page, a => { a.liveNoteOn(72, 1) })
  await page.waitForTimeout(1600)
  await app(page, a => { a.liveNoteOff(72) })
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0] ? a.project.tracks[0].session[0]!.notes.length : 0), { timeout: 12_000 }).toBe(1)

  // launch and wait for the sound
  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-pad').click()
  const an = await page.evaluate(() => {
    const a = window.__tracksApp as unknown as App & { audioCtx(): AudioContext; song: { masterOut(): AudioNode } }
    const tap = a.audioCtx().createAnalyser()
    tap.fftSize = 2048
    tap.smoothingTimeConstant = 0
    a.song.masterOut().connect(tap)
    ;(window as unknown as { __tap: AnalyserNode }).__tap = tap
    return true
  })
  expect(an).toBe(true)
  const rms = () => page.evaluate(() => {
    const d = new Float32Array(window.__tap.fftSize)
    window.__tap.getFloatTimeDomainData(d)
    let s = 0
    for (const v of d) s += v * v
    return Math.sqrt(s / d.length)
  })
  const band = () => page.evaluate(() => {
    const f = new Uint8Array(window.__tap.frequencyBinCount)
    window.__tap.getByteFrequencyData(f)
    const rate = (window as unknown as { __tracksApp: App & { audioCtx(): AudioContext } }).__tracksApp.audioCtx().sampleRate
    let hi = 0
    for (let i = 0; i < f.length; i++) if (i * rate / (2 * f.length) > 3000) hi = Math.max(hi, f[i])
    return hi / 255
  })
  let loud = 0
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    loud = await rms()
    if (loud >= 0.015) break
    await page.waitForTimeout(250)
  }
  expect(loud, `keys loop audible (last ${loud})`).toBeGreaterThanOrEqual(0.015)
  let bright = 0
  const brightDeadline = Date.now() + 10000
  while (Date.now() < brightDeadline) {
    bright = await band()
    if (bright >= 0.05) break
    await page.waitForTimeout(250)
  }
  expect(bright, `keys loop has measurable highs (last ${bright})`).toBeGreaterThanOrEqual(0.05)

  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-mute').click()
  await page.waitForTimeout(600)
  expect(await rms()).toBeLessThan(0.004)
  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-mute').click()
  await page.waitForTimeout(3000)

  await page.locator('.looper-master .looper-dj').evaluate(el => {
    const input = el as HTMLInputElement
    input.value = '0'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.waitForTimeout(1000)
  const dark = await band()
  expect(dark).toBeLessThan(bright * 0.5)

  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-group').click()
  await page.locator('.looper-crossfade').evaluate(el => {
    const input = el as HTMLInputElement
    input.value = '0'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.waitForTimeout(800)
  expect(await rms()).toBeLessThan(0.004)
  await page.locator('.looper-crossfade').evaluate(el => {
    const input = el as HTMLInputElement
    input.value = '1'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  let back = 0
  const deadline2 = Date.now() + 15000
  while (Date.now() < deadline2) {
    back = await rms()
    if (back >= 0.015) break
    await page.waitForTimeout(250)
  }
  expect(back, `group B back after the crossfade (last ${back})`).toBeGreaterThanOrEqual(0.015)
})

test('an early note survives with the song loop on and off (mc-4 E)', async ({ page }) => {
  for (const loopOn of [false, true]) {
    await emptySong(page)
    if (loopOn) await app(page, a => { a.project.loop = { on: true, start: 0, end: 32 } })
    await openLooper(page)
    await page.locator('.looper-bars select').selectOption('1')
    await rec(page, 0)
    await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
    // play as the bar arrives: a touch early or a touch late must both land
    await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(60, 0.9))
    await page.waitForTimeout(1400)
    await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(60))
    await expect.poll(() => app(page, a => a.project.tracks[0].session[0] ? a.project.tracks[0].session[0]!.notes.length : 0), { timeout: 12_000 }).toBe(1)
    const clip = await app(page, a => a.project.tracks[0].session[0]!)
    expect(clip.length).toBe(4)
    expect(clip.notes[0].start).toBeLessThan(4) // inside the loop, not thrown a loop late
  }
})

test('an OPEN overdub records until the second press and folds into the loop (mc-4 F)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('1')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(60, 0.8))
  await page.waitForTimeout(1500)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(60))
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0] ? a.project.tracks[0].session[0]!.notes.length : 0), { timeout: 12_000 }).toBe(1)

  // overdub with OPEN selected: it records until the second press — notes in
  // bars 1-3, stop in bar 3, and the light never re-arms after the stop
  await page.locator('.looper-bars select').selectOption('0')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // a note in bar 2 (past the 1-bar loop's end) and one in bar 3
  await page.waitForTimeout(2600)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(67, 0.8))
  await page.waitForTimeout(300)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(67))
  await page.waitForTimeout(2000)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(69, 0.8))
  await page.waitForTimeout(300)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(69))
  await page.waitForTimeout(600)
  await rec(page, 0) // the stop press, in bar 3
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 8_000 }).toBe(0) // no new pass armed
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0]?.notes.length ?? 0), { timeout: 8_000 }).toBe(3)

  const state = await app(page, a => {
    const clip = a.project.tracks[0].session[0]!
    return { length: clip.length, starts: clip.notes.map(n => Math.round(n.start * 10) / 10) }
  })
  expect(state.length).toBe(4) // the loop kept its own length
  for (const s of state.starts) expect(s).toBeLessThan(4) // and everything folded inside it
})

test('a pass at the top of a short song loop keeps bar 2 and its stop length (mc-4 G)', async ({ page }) => {
  await emptySong(page)
  await app(page, a => { a.project.loop = { on: true, start: 0, end: 8 } })
  await app(page, a => { a.transport.setPosition(5.2) })
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('0') // open
  await rec(page, 0)
  // wait for the ROLL (the wrap), not the armed light: every wait below counts
  // from beat 0 of the loop
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // notes and the stop press are placed BY TRANSPORT POSITION, not wall time:
  // the wrapped 0-8 loop brings each window around every lap
  const beatIn = (lo: number, hi: number) => page.evaluate(([l, h]) => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const b = a.transport.positionBeat()
    return b >= l && b < h ? b : -1
  }, [lo, hi] as const)
  await expect.poll(() => beatIn(1, 3.5), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(60, 0.8))
  await page.waitForTimeout(250)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(60))
  await expect.poll(() => beatIn(4.3, 7), { timeout: 15_000 }).toBeGreaterThanOrEqual(4.3) // bar 2
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(64, 0.8))
  await page.waitForTimeout(250)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(64))
  await expect.poll(() => beatIn(5, 7.5), { timeout: 15_000 }).toBeGreaterThanOrEqual(5)
  await rec(page, 0) // the stop press, in bar 2 before the wrap
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 8_000 }).toBe(0)
  const state = await app(page, a => {
    const clip = a.project.tracks[0].session[0]
    return { length: clip?.length, notes: clip?.notes.map(n => [Math.round(n.start * 10) / 10, 0]) }
  })
  expect(state.length).toBeGreaterThanOrEqual(8) // two bars, not collapsed to one
  expect(state.notes!.length).toBe(2)
  for (const [start] of state.notes!) {
    expect(start).toBeGreaterThan(0) // where played, not beaten onto 0
    expect(start).toBeLessThan(8)
  }
})

test('an overdub on a playing loop lands in the loop\'s phase (mc-4 H)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  // a 2-bar loop with a note in each bar
  await page.locator('.looper-bars select').selectOption('2')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(60, 0.8))
  await page.waitForTimeout(300)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(60))
  await page.waitForTimeout(2100)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(64, 0.8))
  await page.waitForTimeout(300)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(64))
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0] ? a.project.tracks[0].session[0]!.notes.length : 0), { timeout: 12_000 }).toBe(2)

  // launch at a known bar (stopped at 20 → the launch quantizes to 20), then
  // arm the overdub from 22 so it begins at 24 = loop phase 4 (bar 2)
  await app(page, a => { a.transport.stop(); a.transport.setPosition(20) })
  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-pad').click()
  await expect.poll(() => app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0)), { timeout: 8_000 }).toBe(true)
  await app(page, a => { a.transport.setPosition(22) })
  await page.locator('.looper-bars select').selectOption('0') // open
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // play the note BY TRANSPORT POSITION (wall time lies under load): the pass
  // rolls at 24, so anything from 24.1 on is the loop's bar 2
  await expect.poll(() => app(page, a => a.transport.positionBeat()), { timeout: 10_000 }).toBeGreaterThanOrEqual(24.1)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOn(67, 0.8))
  await page.waitForTimeout(250)
  await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.liveNoteOff(67))
  await page.waitForTimeout(700)
  await rec(page, 0) // stop, still in the loop's bar 2
  await expect.poll(() => app(page, a => a.project.tracks[0].session[0]?.notes.length ?? 0), { timeout: 8_000 }).toBe(3)

  const state = await app(page, a => {
    const clip = a.project.tracks[0].session[0]!
    return { length: clip.length, notes: clip.notes.map(n => ({ start: n.start, pitch: n.pitch })) }
  })
  expect(state.length).toBe(8)
  const added = state.notes.find(n => n.pitch === 67)!
  expect(added.start).toBeGreaterThanOrEqual(4) // bar 2, where it was played with the loop
  expect(added.start).toBeLessThan(8)
})
