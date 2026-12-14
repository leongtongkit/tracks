import type { Browser, BrowserContext, Page } from '@playwright/test'
import { chromium, expect, firefox, test as base } from '@playwright/test'
import { watchHangs } from './hang-watch'
import { bestOffset, clockSample, type ClockSample } from '../src/worker/room-protocol'

const test = base.extend<{ hangWatch: void }>({ hangWatch: [watchHangs, { auto: true }] })

// Live rooms (go-live): one performer in the studio, listeners on /live/<code>.
// Runs against the local wrangler dev (the room DO runs locally) and on staging
// in CI, in chromium, firefox and webkit (see the *-live projects in
// playwright.config.ts). The whole set shares ONE room per engine — the room
// gate allows 10 rooms per IP per hour — so the tests run in series inside one
// describe with the room made in beforeAll; the 101st-listener test (engine
// independent) spends the only other room, under chromium.

interface SlotClip { id: string; notes: unknown[] }
type App = {
  project: { name: string; bpm: number; tracks: { id: string; mixer: { mute: boolean }; session: (SlotClip | null)[] }[] }
  looperNotice: string | null
  liveSession: { code: string; url: string; listeners: number; ended: boolean } | null
  isSlotPlaying(trackId: string, scene: number): boolean
  audioCtx(): { state: string; currentTime: number } | null
  transport: { positionBeat(): number }
  liveNoteOn(pitch: number, vel?: number): void
  liveNoteOff(pitch: number): void
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

/** a performer with a recorded, launched keys loop, live room open; one room per call */
async function performerSet(browser: Browser): Promise<{ context: BrowserContext; page: Page; url: string }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
  })
  await page.goto('/studio')
  await expect(page.locator('.transport-bar')).toBeVisible()
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Songs' })).toBeVisible()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Looper', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeVisible()
  // the runner's audio clock has to actually run, or nothing below can happen
  await expect.poll(() => app(page, (a) => a.audioCtx()?.state ?? 'none'), { timeout: 10_000 }).toBe('running')
  await page.locator('.looper-bars select').selectOption('1')
  const rec = page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-rec')
  await rec.click()
  // wait for the ROLL (recording running on the bar), never wall time: a note
  // played before the roll is 'Nothing was recorded'
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, (a) => { a.liveNoteOn(64, 0.9) })
  await page.waitForTimeout(1400) // held across the bar
  await app(page, (a) => { a.liveNoteOff(64) })
  await expect.poll(() => app(page, (a) => (a.project.tracks[0].session[0] ? 1 : 0)), { timeout: 20_000 }).toBe(1)
  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-pad').click()
  await expect.poll(() => app(page, (a) => a.isSlotPlaying(a.project.tracks[0].id, 0)), { timeout: 20_000 }).toBe(true)
  await page.getByRole('button', { name: 'Go live', exact: true }).click()
  await expect(page.locator('input[data-track="looper.live_link"]')).toBeVisible({ timeout: 20_000 })
  const url = await app(page, (a) => a.liveSession!.url)
  return { context, page, url }
}

/**
 * A phone-width listener whose output level is read POST-mix: everything any
 * node connects TO the destination also feeds one shared analyser, sampled
 * every 25 ms into window.__win as [time, rms]. __rms(sinceMs) is the max over
 * that window — a mute that fails anywhere upstream of the mix still shows.
 */
async function openListener(url: string, browser: Browser, probe?: () => void): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const page = await context.newPage()
  if (probe) await page.addInitScript(probe)
  await page.addInitScript(() => {
    const w = window as unknown as { __win: [number, number][], __out: AnalyserNode | null, __rms: (sinceMs: number) => number, __moves: string[], __clearMoves: () => void }
    w.__win = []; w.__out = null; w.__moves = []
    w.__clearMoves = () => { w.__moves = [] }
    // record every room move the page receives (the page assigns ws.onmessage)
    const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!
    Object.defineProperty(WebSocket.prototype, 'onmessage', {
      set(fn) {
        desc.set.call(this, (e: MessageEvent) => {
          try {
            const m = JSON.parse(String(e.data)) as { type?: string }
            if (m.type && m.type !== 'pong') w.__moves.push(m.type)
          } catch { /* not ws json */ }
          fn?.(e)
        })
      },
      get() { return desc.get.call(this) },
      configurable: true,
    })
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (this: AudioNode, node: AudioNode, ...rest: unknown[]) {
      try {
        if (node instanceof AudioDestinationNode) {
          if (!w.__out) { w.__out = this.context.createAnalyser(); w.__out.fftSize = 2048 }
          connect.call(this, w.__out)
        }
      } catch { /* tap only */ }
      return connect.call(this, node, ...(rest as []))
    }
    const sample = () => {
      const an = w.__out
      if (an) {
        const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b)
        let s = 0; for (const v of b) s += v * v
        w.__win.push([Date.now(), Math.sqrt(s / b.length)])
        if (w.__win.length > 2400) w.__win.splice(0, w.__win.length - 2400)
      }
    }
    setInterval(sample, 25)
    w.__rms = (sinceMs: number) => {
      const cut = Date.now() - sinceMs
      let max = 0
      for (const [t, v] of w.__win) if (t >= cut) max = Math.max(max, v)
      return max
    }
  })
  await page.goto(url)
  // the Play button stays disabled until the room's seed arrives - wait for
  // it, so a slow runner never swallows the click
  await expect(page.getByRole('button', { name: /^play$/i })).toBeEnabled({ timeout: 15_000 })
  await page.getByRole('button', { name: /^play$/i }).click()
  return page
}

/**
 * What a listener page actually tells its audio to do: every loop source's start
 * (time, buffer offset, rate) and every later playbackRate change, so a test can
 * work out the buffer position each loop plays at any audio time without asking
 * the page. Date.now() gains a settable skew (__skew ms): wall time jumping ahead
 * of the audio clock is exactly what an audio clock that lost time looks like.
 * __read() returns the real wall time, and per source its position in beats at the
 * same audio time, which buffer it plays and its largest rate change.
 */
const gridProbe = () => {
  type Rec = { t0: number; off0: number; rate0: number; events: [number, number][]; ctx: BaseAudioContext; buffer: AudioBuffer | null; param: AudioParam }
  const w = window as unknown as { __recs: Rec[]; __skew: number; __read: (bpm: number) => unknown }
  w.__recs = []; w.__skew = 0
  const realNow = Date.now.bind(Date)
  Date.now = () => realNow() + w.__skew
  // the page's own reading of the room clock, taken from its pongs as the page takes it: the quickest of
  // the last 6, and before any pong the seed's one-way reading. On a CI runner two readings of the room
  // clock (this page's and the test's own socket's) differ by several ms and move as new pongs come in
  const pongs: { offset: number; rtt: number }[] = []
  let seedOffset: number | null = null
  const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!
  Object.defineProperty(WebSocket.prototype, 'onmessage', {
    set(fn) {
      desc.set!.call(this, (e: MessageEvent) => {
        try {
          const m = JSON.parse(String(e.data)) as { type?: string; t?: number; doNow?: number; barClock?: { doNow: number } }
          if (m.type === 'pong' && typeof m.t === 'number' && typeof m.doNow === 'number') { const now = Date.now(); pongs.push({ offset: m.doNow - (m.t + now) / 2, rtt: now - m.t }); if (pongs.length > 6) pongs.shift() }
          if (m.type === 'seed' && m.barClock && seedOffset === null) seedOffset = m.barClock.doNow - Date.now()
        } catch { /* not ws json */ }
        fn?.(e)
      })
    },
    get() { return desc.get!.call(this) },
    configurable: true,
  })
  const pageOffset = () => pongs.length ? pongs.reduce((best, p) => p.rtt < best.rtt ? p : best).offset : seedOffset ?? 0
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when?: number, offset?: number, ...rest: unknown[]) {
    // the rec holds the param itself: WebKit hands out a new wrapper for an unreferenced param, so a tag set on it would be lost
    const rec: Rec = { t0: Math.max(when ?? 0, this.context.currentTime), off0: offset ?? 0, rate0: this.playbackRate.value, events: [], ctx: this.context, buffer: this.buffer, param: this.playbackRate }
    w.__recs.push(rec)
    return start.call(this, when, offset, ...(rest as []))
  }
  const setValue = AudioParam.prototype.setValueAtTime
  AudioParam.prototype.setValueAtTime = function (this: AudioParam, value: number, time: number) {
    w.__recs.find((r) => r.param === this)?.events.push([time, value])
    return setValue.call(this, value, time)
  }
  const buffers: (AudioBuffer | null)[] = []
  // The audio clock moves in blocks (Linux Firefox: several ms), so a read taken anywhere inside a block pairs
  // the wall time with an audio time up to a block old. A read waits for the clock to move, so each pairing is fresh.
  const tick = () => new Promise<void>((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => resolve(); c.port2.postMessage(0) })
  w.__read = async (bpm: number) => {
    const ctx = w.__recs.length ? w.__recs[w.__recs.length - 1].ctx : null
    if (ctx) for (const c0 = ctx.currentTime, end = performance.now() + 100; ctx.currentTime === c0 && performance.now() < end;) await tick()
    const T = ctx ? ctx.currentTime : 0
    return {
      wall: realNow(),
      room: Date.now() + pageOffset(),
      audioTime: T,
      audioState: ctx?.state ?? 'none',
      recs: w.__recs.map((r) => {
        let pos = r.off0, t = r.t0, rate = r.rate0
        for (const [et, v] of [...r.events].sort((a, b) => a[0] - b[0])) { if (et >= T) break; if (et > t) { pos += (et - t) * rate; t = et } rate = v }
        pos += Math.max(0, T - t) * rate
        if (!buffers.includes(r.buffer)) buffers.push(r.buffer)
        return { beats: pos * bpm / 60, rate, buffer: buffers.indexOf(r.buffer), maxRate: Math.max(Math.abs(r.rate0 - 1), ...r.events.map(([, v]) => Math.abs(v - 1))), seconds: r.buffer?.duration ?? 0, startedAt: r.off0 }
      }),
    }
  }
}
type ProbeRead = { wall: number; room: number; audioTime: number; audioState: string; recs: { beats: number; rate: number; buffer: number; maxRate: number; seconds: number; startedAt: number }[] }

/** the room's clock as a listener should follow it: seed, then each tempo anchor, read from a raw room socket */
async function roomClock(url: string) {
  let anchor: { doNow: number; beat: number; bpm: number } | null = null
  const pongs: ClockSample[] = []
  const off = () => pongs.length ? bestOffset(pongs) : 0 // the quickest round trip, as the listener reads it: a reply held up in this busy test process moves nothing
  /** the room's beat at room time `room` (ms), on the anchors this socket received */
  const beatAtRoom = (room: number) => anchor ? anchor.beat + (room - anchor.doNow) * anchor.bpm / 60000 : NaN
  const beatAt = (wall: number) => beatAtRoom(wall + off())
  /** each tempo anchor: when it came (local ms) and how far it moved the room clock (ms) */
  const anchors: { at: number; ms: number }[] = []
  const ws = new WebSocket(url.replace(/^http/, 'ws'))
  ws.onmessage = (event) => {
    const m = JSON.parse(String(event.data)) as { type: string; t?: number; doNow?: number; beat?: number; bpm?: number; barClock?: { doNow: number; beat: number; bpm: number } }
    if (m.type === 'seed' && m.barClock) anchor = m.barClock
    if (m.type === 'tempo' && typeof m.beat === 'number' && typeof m.bpm === 'number') {
      const now = Date.now(), was = beatAt(now)
      anchor = { doNow: typeof m.doNow === 'number' ? m.doNow : now + off(), beat: m.beat, bpm: m.bpm }
      anchors.push({ at: now, ms: (beatAt(now) - was) * 60000 / m.bpm })
    }
    if (m.type === 'pong' && typeof m.doNow === 'number' && typeof m.t === 'number') pongs.push(clockSample(m.t, Date.now(), m.doNow))
  }
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('room clock socket failed')) })
  ws.send(JSON.stringify({ type: 'hello' }))
  const ping = () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }
  for (const delay of [0, 250, 500, 1000, 2000, 4000]) setTimeout(ping, delay)
  const keepAlive = setInterval(ping, 15_000)
  return {
    beatAt,
    beatAtRoom,
    anchors,
    close: () => { clearInterval(keepAlive); ws.close() },
  }
}

const waitAudible = async (page: Page, ms = 12_000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await page.evaluate(() => (window as unknown as { __rms?: (sinceMs: number) => number }).__rms?.(1500) ?? 0) > 0.003) return true
    await page.waitForTimeout(250)
  }
  return false
}

// One project per engine (the 1024 duplicate would spend another room budget);
// the listener contexts are phone-width by construction.
test.skip(({ viewport }) => viewport?.width !== 1280, 'one project per engine: room creations are rate-limited per IP')

test.describe.serial('a live set', () => {
  let performer: { context: BrowserContext; page: Page; url: string } | undefined

  test.beforeAll(async ({ browser }) => {
    performer = await performerSet(browser)
  })

  test.afterAll(async () => {
    if (performer && !(await app(performer.page, (a) => a.liveSession?.ended ?? false).catch(() => true))) {
      await performer.page.getByRole('button', { name: 'End live', exact: true }).click({ timeout: 5_000 }).catch(() => { /* the room may have ended on its own */ })
    }
    await performer?.context.close()
  })

  test('a listener hears the loop within seconds', async ({ browser }) => {
    test.setTimeout(180_000)
    const listener = await openListener(performer!.url, browser)
    expect(await waitAudible(listener), 'listener hears the loop').toBe(true)
    await expect.poll(() => app(performer!.page, (a) => a.liveSession!.listeners), { timeout: 10_000 }).toBe(1)
    await listener.context().close()
  })

  test('a mute reaches what the listener actually hears', async ({ browser }) => {
    test.setTimeout(180_000)
    const listener = await openListener(performer!.url, browser)
    expect(await waitAudible(listener), 'loud before the mute').toBe(true)
    await listener.evaluate(() => (window as unknown as { __clearMoves: () => void }).__clearMoves())
    await performer!.page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-mute').click()
    await expect.poll(() => app(performer!.page, (a) => a.project.tracks[0].mixer.mute)).toBe(true)
    await listener.waitForTimeout(3000) // a full loop window, post-mix
    const quiet = await listener.evaluate(() => (window as unknown as { __rms: (sinceMs: number) => number }).__rms(2500))
    expect(quiet < 0.003, `post-mix stays silent through a whole loop (rms ${quiet})`).toBe(true)
    // a mute is a move, not a re-send: the loop must NOT come back over the wire
    const moves = await listener.evaluate(() => (window as unknown as { __moves: string[] }).__moves)
    expect(moves.filter((type) => type === 'loop'), `no loop re-send on mute (moves seen: ${moves.join(',')})`).toHaveLength(0)
    await performer!.page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-mute').click()
    expect(await waitAudible(listener, 15_000), 'unmute brings the loop back').toBe(true)
    await listener.context().close()
  })

  test('a late joiner is seeded with the playing loop', async ({ browser }) => {
    test.setTimeout(180_000)
    await performer!.page.waitForTimeout(2500) // the set runs a while without this listener
    const late = await openListener(performer!.url, browser)
    expect(await waitAudible(late), 'late joiner hears the loop at its phase').toBe(true)
    await late.context().close()
  })

  test('listener and performer stay on the same beat grid', async ({ browser }) => {
    test.setTimeout(360_000)
    // A stillborn WebKit context comes up state=running with a clock that
    // never advances (measured: pinned at 0.044s forever, ~1 in 3 contexts,
    // fresh context on the same runner fine). Recover BEFORE measuring: probe
    // the clock for 1s; if it has not moved, log AUDIO-NULLHOST and rebuild
    // the performer on a fresh context, at most 2 tries, then hard-fail.
    // A recovered run counts only with the attempt line in the log and the
    // drift measured first try - the recovery must not hide a real freeze.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const probe = await performer!.page.evaluate(async () => {
        const a = (window as unknown as { __tracksApp: App }).__tracksApp
        const first = a.audioCtx()?.currentTime ?? -1
        await new Promise<void>(resolve => setTimeout(resolve, 1000))
        return { state: a.audioCtx()?.state ?? 'none', first, second: a.audioCtx()?.currentTime ?? -1 }
      })
      if (probe.state !== 'running' || probe.second - probe.first > 0.05) break
      console.log(`AUDIO-NULLHOST attempt ${attempt} state=${probe.state} currentTime ${probe.first.toFixed(3)} -> ${probe.second.toFixed(3)} in 1s - rebuilding the performer on a fresh context`)
      if (attempt === 3) {
        expect(probe.second - probe.first, `performer audio clock stillborn after ${attempt} attempts (state=${probe.state}, ${probe.first.toFixed(3)} -> ${probe.second.toFixed(3)}): the runner cannot host the drift measurement`).toBeGreaterThan(0.05)
      }
      await performer!.page.getByRole('button', { name: 'End live', exact: true }).click({ timeout: 5_000 }).catch(() => { /* the room may have ended on its own */ })
      await performer!.context.close()
      performer = await performerSet(browser)
    }
    // The performer SELF-samples (time, positionBeat) on an interval — measured
    // exact even in webkit (slope 2.0000 beats/s) — and the listener clock is
    // derived in Node from a raw room socket with the live page's own filter
    // (seed anchor + smoothOffset EMA over pongs). A page-based probe would
    // have its pongs DELAYED by background-tab message throttling in some
    // engines, smearing its own clock; Node sees every pong the moment it lands.
    await performer!.page.evaluate(() => {
      const a = (window as unknown as { __tracksApp: App }).__tracksApp
      const w = window as unknown as { __perf: [number, number, number, string][] }
      w.__perf = []
      // columns: wall ms, beat, the audio clock itself, and the context
      // state — a frozen clock with a live transport is a different bug
      // from a suspended context, and the reading must say which it saw
      setInterval(() => w.__perf.push([Date.now(), a.transport.positionBeat(), a.audioCtx()?.currentTime ?? -1, a.audioCtx()?.state ?? 'none']), 250)
    })
    let seed: { barClock: { doNow: number; beat: number; bpm: number } } | null = null
    const pongs: number[] = []
    const medianOffset = (): number | null => {
      // median of the raw pong estimates (skipping the first ramp-up ones):
      // accurate and free of settling tails, so the reading shows only real
      // clock divergence
      const raws = pongs.slice(2)
      if (!raws.length) return null
      raws.sort((a, b) => a - b)
      return raws[Math.floor(raws.length / 2)]
    }
    const ws = new WebSocket(performer!.url.replace(/^http/, 'ws'))
    ws.onmessage = (event) => {
      const m = JSON.parse(String(event.data)) as { type: string; t?: number; doNow?: number; barClock?: { doNow: number; beat: number; bpm: number } }
      if (m.type === 'seed' && m.barClock) seed = { barClock: m.barClock }
      if (m.type === 'pong' && typeof m.doNow === 'number' && typeof m.t === 'number') pongs.push(m.doNow - (m.t + Date.now()) / 2)
    }
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = () => reject(new Error('drift probe socket failed'))
    })
    ws.send(JSON.stringify({ type: 'hello' }))
    for (const delay of [0, 250, 500, 1000, 2000, 4000, 8000]) setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }, delay)
    const keepAlive = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }, 15_000)
    await new Promise<void>((resolve) => setTimeout(resolve, 10_000)) // gather a few pongs before sampling
    const lisSamples: [number, number][] = []
    const sampler = setInterval(() => {
      if (!seed) return
      const off = medianOffset() ?? seed.barClock.doNow - Date.now()
      lisSamples.push([Date.now(), seed.barClock.beat + ((Date.now() + off) - seed.barClock.doNow) * seed.barClock.bpm / 60000])
    }, 2000)
    await performer!.page.waitForTimeout(70_000)
    clearInterval(sampler); clearInterval(keepAlive)
    ws.close()
    const perfSamples = await performer!.page.evaluate(() => (window as unknown as { __perf: [number, number, number, string][] }).__perf)
    // the drift reading needs the performer's audio clock advancing like
    // wall time. Two distinct failure shapes, measured across all samples:
    //  - FROZEN clock (slope ~0): the context stopped advancing — what a
    //    real Safari user hits on an interrupted context the app does not
    //    resume. That is never an infra skip: it FAILS, with the context
    //    state and a fresh clock probe in the message.
    //  - running-but-slow (0.05-0.9x): a degraded runner audio stack; the
    //    grid check cannot run meaningfully there, so it skips with the
    //    numbers in the log.
    const clockFirst = perfSamples.find(([, , c]) => c >= 0)
    const clockLast = [...perfSamples].reverse().find(([, , c]) => c >= 0)
    const clockSlope = clockFirst && clockLast && clockLast !== clockFirst
      ? (clockLast[2] - clockFirst[2]) / ((clockLast[0] - clockFirst[0]) / 1000)
      : null
    const beatsSlope = clockFirst && clockLast && clockLast !== clockFirst
      ? (clockLast[1] - clockFirst[1]) / ((clockLast[0] - clockFirst[0]) / 1000)
      : null
    const statesSeen = [...new Set(perfSamples.map(([, , , s]) => s))]
    const freshClock = await performer!.page.evaluate(async () => {
      const a = (window as unknown as { __tracksApp: App }).__tracksApp
      const first = a.audioCtx()?.currentTime ?? -1
      await new Promise<void>(resolve => setTimeout(resolve, 1000))
      return { state: a.audioCtx()?.state ?? 'none', first, second: a.audioCtx()?.currentTime ?? -1 }
    })
    // pair each performer sample with the listener sample nearest in time,
    // projected to the same instant on the listener's own clock (seed beat +
    // bpm x wall time): the sampling skew then cancels exactly instead of
    // leaking into the reading as milliseconds of fake drift
    const bpm = await app(performer!.page, (a) => a.project.bpm)
    // The room clock runs on wall time; the performer's beat runs on its audio
    // clock. A stall on the performer's audio thread (seen once on a CI runner: one
    // ~20 ms step, flat either side) leaves its audio clock behind wall time; once
    // that slip passes 5 ms the performer re-anchors the room and listeners ease to
    // it (the stall tests below), but this probe keeps the seed grid alone. So
    // this check measures the protocol, not the performer's audio hardware: each
    // delta has the performer's own audio-clock slip since its first sample (wall ms
    // elapsed minus audio ms elapsed, read in the same sample as the beat) taken
    // out, and the raw reading and the slip are printed beside the result.
    const ref = perfSamples.find(([, , c]) => c >= 0)
    const pairs: [number, number, number, number][] = [] // [pair time, delta in ms, raw delta, slip]
    for (const [tp, perf, c] of perfSamples) {
      if (!ref || c < 0) continue
      let best: [number, number] | undefined
      for (const s of lisSamples) if (!best || Math.abs(s[0] - tp) < Math.abs(best[0] - tp)) best = s
      if (best && Math.abs(best[0] - tp) <= 1_500) {
        const lisAtPerf = best[1] - (best[0] - tp) * bpm / 60000
        const raw = (lisAtPerf - perf) * 60000 / bpm
        const slip = (tp - ref[0]) - (c - ref[2]) * 1000
        pairs.push([tp, raw - slip, raw, slip])
      }
    }
    expect(pairs.length, 'clock sample pairs collected').toBeGreaterThanOrEqual(10)
    // reduce over 10 s buckets: the bucket MEDIAN kills per-sample noise (pairing
    // skew, pong jitter) and the spread of the medians is the drift
    const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
    const bucketMedians = (column: 1 | 2 | 3): number[] => {
      const buckets = new Map<number, number[]>()
      for (const pair of pairs) {
        const b = Math.floor(pair[0] / 10_000)
        const list = buckets.get(b) ?? []
        list.push(pair[column])
        buckets.set(b, list)
      }
      return [...buckets.entries()].sort(([a], [b]) => a - b).map(([, list]) => median(list))
    }
    const medians = bucketMedians(1), rawMedians = bucketMedians(2), slipMedians = bucketMedians(3)
    expect(medians.length, 'drift buckets collected').toBeGreaterThanOrEqual(5)
    const spread = Math.max(...medians) - Math.min(...medians)
    const slipSpread = Math.max(...slipMedians) - Math.min(...slipMedians)
    if (slipSpread > 10) console.log(`AUDIO-SLIP: performer audio clock slipped ${slipSpread.toFixed(0)} ms against wall time over the window [${slipMedians.map((d) => d.toFixed(0)).join(', ')}]; raw grid medians [${rawMedians.map((d) => d.toFixed(0)).join(', ')}], with the slip taken out [${medians.map((d) => d.toFixed(0)).join(', ')}]`)
    const seedBpm = seed ? seed.barClock.bpm : 0
    if (clockSlope !== null && clockSlope < 0.05) {
      // frozen: this is a bug until proven otherwise — a suspended or
      // interrupted context the app (or the harness) failed to resume
      expect(clockSlope, `FROZEN performer audio clock: slope ${clockSlope.toFixed(4)}x wall, ctx states seen [${statesSeen.join(',')}], fresh probe state=${freshClock.state} currentTime ${freshClock.first.toFixed(3)} -> ${freshClock.second.toFixed(3)} in 1s, beats slope ${beatsSlope?.toFixed(4)} beats/s (bpm ${bpm}), spread ${spread.toFixed(0)} ms - a frozen context is what a real listener hits when the app does not resume it`).toBeGreaterThan(0.05)
    }
    if (clockSlope !== null && clockSlope < 0.9 && clockSlope >= 0.05) {
      console.log(`AUDIO-DEGRADED: performer audio clock ran at ${clockSlope.toFixed(3)}x wall time, ctx states [${statesSeen.join(',')}] (running but slow - runner audio stack degraded, not app drift); drift grid check skipped on this runner`)
      test.skip(true, `runner audio stack degraded (clock slope ${clockSlope.toFixed(3)}, states ${statesSeen.join(',')}); the grid assertion needs a sane clock`)
    }
    if (clockSlope !== null && clockSlope > 1.1) {
      console.log(`AUDIO-DEGRADED: performer audio clock ran at ${clockSlope.toFixed(3)}x wall time, ctx states [${statesSeen.join(',')}] (fast - runner audio stack degraded, not app drift); drift grid check skipped on this runner`)
      test.skip(true, `runner audio stack degraded (clock slope ${clockSlope.toFixed(3)}, states ${statesSeen.join(',')}); the grid assertion needs a sane clock`)
    }
    expect(spread, `listener clock vs performer over 70 s: bucket-median spread ${spread.toFixed(1)} ms over ${medians.length} buckets, seed bpm ${seedBpm} vs app ${bpm} [${medians.map((d) => d.toFixed(0)).join(', ')}], raw [${rawMedians.map((d) => d.toFixed(0)).join(', ')}], performer audio slip [${slipMedians.map((d) => d.toFixed(0)).join(', ')}], clock slope ${clockSlope?.toFixed(4)}, states [${statesSeen.join(',')}]`).toBeLessThanOrEqual(30)
  })

  // The stall tests share one probed listener (gridProbe) and a raw room socket
  // beside it receiving the room's beat anchors, so each reading is what the page's loops
  // actually play against where the room says the beat is: the anchors are never the page's own.
  // Room time is the page's own reading of the room clock (its pongs, read as it reads them):
  // the socket's second reading would add its own error of several ms on a busy CI runner.
  let probed: { page: Page; clock: Awaited<ReturnType<typeof roomClock>>; bpm: number; loopBeats: number; base: number } | undefined
  const read = (page: Page, bpm: number) => page.evaluate((b) => (window as unknown as { __read: (bpm: number) => unknown }).__read(b), bpm) as Promise<ProbeRead>
  const wrap = (beats: number, loopBeats: number) => ((beats % loopBeats) + loopBeats * 1.5) % loopBeats - loopBeats / 2
  /** how far (ms) the newest loop source plays behind the room's clock, plus source count and largest rate change */
  const lag = async () => {
    const { page, clock, bpm, loopBeats } = probed!
    const r = await read(page, bpm)
    return { ms: wrap(clock.beatAtRoom(r.room) - r.recs[r.recs.length - 1].beats, loopBeats) * 60000 / bpm, starts: r.recs.length, maxRate: Math.max(...r.recs.map((x) => x.maxRate)), reading: r }
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const settled = async (n: number) => { const v: number[] = []; for (let i = 0; i < n; i++) { v.push((await lag()).ms); await probed!.page.waitForTimeout(250) } return median(v) }
  /** waits (at most 30 s) until two medians 2 s apart agree within 1 ms: the page has eased onto its latest pong */
  const steady = async () => {
    const until = Date.now() + 30_000
    for (let last = await settled(8); Date.now() < until;) { const now = await settled(8); if (Math.abs(now - last) <= 1) return; last = now }
  }
  /** the performer's audio clock reads `ms` further behind wall time, as after a stalled audio thread (0 puts it back) */
  const stallPerformer = (ms: number) => performer!.page.evaluate((add) => {
    type Tr = { positionBeat: (now?: number) => number; __base?: (now?: number) => number; __lag?: number }
    const a = (window as unknown as { __tracksApp: { project: { bpm: number }; transport: Tr } }).__tracksApp, tr = a.transport
    // note each beat the performer sends, so a stall the room never hears can be told from one a listener misses
    const w = window as unknown as { __tempoSent?: number[] }, proto = WebSocket.prototype as WebSocket & { __noted?: boolean }
    if (!proto.__noted) {
      const send = proto.send
      proto.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) { if (typeof data === 'string' && data.startsWith('{"type":"tempo"')) (w.__tempoSent ??= []).push(Date.now()); return send.call(this, data) }
      proto.__noted = true
    }
    tr.__base ??= tr.positionBeat.bind(tr)
    tr.__lag = add === 0 ? 0 : (tr.__lag ?? 0) + add * a.project.bpm / 60000
    if (tr.__lag === 0) delete (tr as Partial<Tr>).positionBeat
    else tr.positionBeat = (now?: number) => tr.__base!(now) - tr.__lag!
  }, ms)

  test('a 50 ms stall on the performer is eased out on the listener with no loop restarted', async ({ browser }) => {
    test.setTimeout(180_000)
    const bpm = await app(performer!.page, (a) => a.project.bpm)
    const loopBeats = await app(performer!.page, (a) => (a.project.tracks[0].session[0] as unknown as { length: number }).length)
    const page = await openListener(performer!.url, browser, gridProbe)
    expect(await waitAudible(page), 'the probed listener hears the loop').toBe(true)
    probed = { page, clock: await roomClock(performer!.url), bpm, loopBeats, base: 0 }
    await page.waitForTimeout(6_000) // the page's last start-up pong comes 4 s in
    await steady()
    probed.base = await settled(12)
    const before = (await lag()).starts
    await stallPerformer(50)
    const t0 = Date.now()
    await performer!.page.evaluate(() => {
      const w = window as unknown as { __clockSamples: [number, number][]; __clockTimer: number; __tracksApp: { audioCtx(): AudioContext | null } }
      w.__clockSamples = []
      w.__clockTimer = window.setInterval(() => { const c = w.__tracksApp.audioCtx(); if (c) w.__clockSamples.push([Date.now(), c.currentTime]) }, 250)
    })
    let moved = 0, caughtUp = -1, reads = 0
    const recent: number[] = [], trace: string[] = [], listenerSamples: ProbeRead[] = []
    while (Date.now() - t0 < 75_000) {
      const sample = await lag()
      listenerSamples.push(sample.reading)
      recent.push(sample.ms - probed.base); if (recent.length > 8) recent.shift()
      // medians over the last 2 s only: one stray reading is neither the move nor the catch-up
      const level = recent.length === 8 ? median(recent) : 0
      if (reads++ % 20 === 0) trace.push(level.toFixed(1))
      if (Math.abs(level) > Math.abs(moved)) moved = level
      if (Math.abs(moved) >= 30 && Math.abs(level) <= 3 && recent.length === 8) { caughtUp = Date.now() - t0; break }
      await page.waitForTimeout(250)
    }
    const end = await lag()
    const sent = await performer!.page.evaluate(() => ({ at: (window as unknown as { __tempoSent?: number[] }).__tempoSent ?? [], playing: (window as unknown as { __tracksApp: { transport: { playing: boolean } } }).__tracksApp.transport.playing }))
    const clockSamples = await performer!.page.evaluate(() => {
      const w = window as unknown as { __clockSamples: [number, number][]; __clockTimer: number }
      clearInterval(w.__clockTimer)
      return w.__clockSamples
    })
    if (clockSamples.length) {
      const [wall, audio] = clockSamples[0]
      console.log(`STALL-50 performer audio slip every 5 s (wall minus audio): ${clockSamples.filter((_, i) => i % 20 === 0).map(([w, a]) => ((w - wall) - (a - audio) * 1000).toFixed(1)).join(' ')} ms`)
    }
    // Diagnostic only: retain every reading; a disturbance never skips or passes this test.
    // Compare medians of three samples on either side: clock and source must show the
    // same >=15 ms wall-relative jump within 5 ms (plus the maximum rate correction).
    const listenerRaw = listenerSamples.map((r) => [r.wall, r.room, r.audioTime, r.audioState, r.recs.at(-1)?.beats, r.recs.at(-1)?.rate, r.recs.length, Math.max(...r.recs.map((x) => x.maxRate))])
    console.log(`STALL-50 listener raw [wall,room,audio,state,beat,rate,sources,maxRate]: ${JSON.stringify(listenerRaw)}`)
    const offsets = listenerSamples.map((r) => ({ wall: r.wall, audio: r.wall - r.audioTime * 1000, source: r.wall - r.recs[r.recs.length - 1].beats * 60000 / bpm }))
    const disturbances: { before: number; after: number; audioMs: number; sourceMs: number }[] = []
    for (let i = 3; i + 2 < offsets.length; i++) {
      const before = offsets.slice(i - 3, i), after = offsets.slice(i, i + 3)
      const da = median(after.map((x) => x.audio)) - median(before.map((x) => x.audio))
      const ds = median(after.map((x) => x.source)) - median(before.map((x) => x.source))
      if (Math.abs(da) >= 15 && Math.sign(da) === Math.sign(ds) && Math.abs(da - ds) <= 5 + (after[2].wall - before[0].wall) * 0.001) disturbances.push({ before: before[0].wall, after: after[2].wall, audioMs: da, sourceMs: ds })
    }
    console.log(`STALL-50 listener disturbance candidates: ${JSON.stringify(disturbances)}`)
    console.log(`STALL-50 performer: playing ${sent.playing}, beats sent since the stall: ${sent.at.filter((x) => x >= t0).map((x) => `+${((x - t0) / 1000).toFixed(1)} s`).join(', ') || 'none'}`)
    console.log(`STALL-50: moved ${moved.toFixed(1)} ms, back within 3 ms after ${(caughtUp / 1000).toFixed(1)} s, sources ${before} -> ${end.starts}, largest rate change ${(end.maxRate * 100).toFixed(3)}%; lag every 5 s: ${trace.join(' ')}; room anchors since the stall: ${probed.clock.anchors.filter((a) => a.at >= t0).map((a) => `+${((a.at - t0) / 1000).toFixed(1)} s ${a.ms.toFixed(1)} ms`).join(', ') || 'none'}`)
    expect(Math.abs(moved), `the re-anchor reached the listener's room clock (largest move ${moved.toFixed(1)} ms)`).toBeGreaterThanOrEqual(30)
    expect(caughtUp, `listener eased back within 3 ms of the room clock (last ${median(recent).toFixed(1)} ms)`).toBeGreaterThan(0)
    expect(caughtUp, 'caught up within 60 s of the stall').toBeLessThanOrEqual(60_000)
    expect(end.starts, 'no loop restarted while easing').toBe(before)
    // AudioParam.value is float32: the exact 1.001 cap is represented slightly above 1.001.
    expect(end.maxRate, 'never eased by more than 0.1%').toBeLessThanOrEqual(Math.fround(1.001) - 1 + 1e-9)
  })

  test('a stall past a quarter second still re-sets the listener grid and restarts its loops', async () => {
    test.setTimeout(150_000)
    // the base is read just before this stall, as the re-set grid is read after it: a base from before the
    // 50 ms stall test is a minute old, and the room has re-anchored since
    await steady()
    const base = await settled(12)
    const before = (await lag()).starts
    const t0 = Date.now()
    await stallPerformer(300)
    await expect.poll(async () => (await lag()).starts, { timeout: 20_000 }).toBeGreaterThan(before)
    // read the re-set grid as the base was read: settled, then a median. A re-set pins the grid on one
    // reading of the audio clock, which moves in blocks (Linux Firefox: several ms); steering smooths that out within seconds.
    // The read waits for 6 s with no new room anchor: a performer re-anchors again whenever its own slip passes 5 ms,
    // and a reading taken while the grid is still easing onto that is not where the re-set put it
    const anchors = () => probed!.clock.anchors.filter((a) => a.at >= t0)
    const restarted = Date.now()
    for (const until = restarted + 30_000; Date.now() < until && Date.now() - Math.max(restarted, ...anchors().map((a) => a.at)) < 6_000;) await probed!.page.waitForTimeout(250)
    await steady()
    const after = await settled(12)
    console.log(`STALL-300: sources ${before} -> ${(await lag()).starts}, re-set grid ${after.toFixed(1)} ms vs ${base.toFixed(1)} ms just before; room anchors since the stall: ${anchors().map((a) => `+${((a.at - t0) / 1000).toFixed(1)} s ${a.ms.toFixed(1)} ms`).join(', ') || 'none'}`)
    expect(Math.abs(after - base), 'the re-set grid sits on the room clock again').toBeLessThanOrEqual(5)
    await stallPerformer(0)
    await probed!.page.waitForTimeout(8_000) // the performer re-anchors back (one more re-set) before the next test
  })

  test('a loop launched after the listener lost audio time sits on the grid of the loop already playing', async () => {
    test.setTimeout(150_000)
    const { page, bpm, loopBeats } = probed!
    await page.evaluate(() => { (window as unknown as { __skew: number }).__skew = 40 }) // wall time 40 ms ahead of this page's audio clock
    const row = performer!.page.locator('.looper-rows > .looper-row').nth(1)
    await row.locator('.looper-rec').click()
    await expect.poll(() => performer!.page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
    await app(performer!.page, (a) => { a.liveNoteOn(67, 0.9) })
    await performer!.page.waitForTimeout(1400)
    await app(performer!.page, (a) => { a.liveNoteOff(67) })
    await expect.poll(() => app(performer!.page, (a) => (a.project.tracks[1]?.session[0] ? 1 : 0)), { timeout: 20_000 }).toBe(1)
    await row.locator('.looper-pad').click()
    await expect.poll(async () => (await read(page, bpm)).recs.some((r) => r.buffer > 0), { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(1_000)
    const r = await read(page, bpm)
    const newest = (match: (buffer: number) => boolean) => [...r.recs].reverse().find((x) => match(x.buffer))!
    const first = newest((b) => b === 0), second = newest((b) => b > 0)
    const ms = wrap(first.beats - second.beats, loopBeats) * 60000 / bpm
    console.log(`SECOND-LOOP: onset ${ms.toFixed(2)} ms off the first loop's grid after a 40 ms listener clock loss; first loop ${first.seconds.toFixed(4)} s long, started ${first.startedAt.toFixed(4)} s in; second ${second.seconds.toFixed(4)} s long, started ${second.startedAt.toFixed(4)} s in`)
    expect(Math.abs(ms), 'the second loop plays on the first loop\'s grid').toBeLessThanOrEqual(2)
    probed!.clock.close()
    await page.context().close()
  })

  test('ending the room tells the listener in plain words', async ({ browser }) => {
    test.setTimeout(180_000)
    const listener = await openListener(performer!.url, browser)
    expect(await waitAudible(listener), 'still playing before the end').toBe(true)
    await performer!.page.getByRole('button', { name: 'End live', exact: true }).click()
    await expect.poll(() => listener.evaluate(() => document.body.innerText.match(/ended/i) !== null), { timeout: 15_000 }).toBe(true)
    // the LIVE badge and the listener count are gone once the room is over
    await expect(listener.locator('.badge')).toBeHidden()
    await expect(listener.locator('.audience')).toBeHidden()
    await listener.context().close()
  })
})

test('the 101st listener is told the room is full', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'the cap is engine independent; one engine spends the room budget')
  test.setTimeout(180_000)
  const set = await performerSet(browser)
  const url = set.url
  // the cap counts LISTENERS (the performer's own socket is not one): fill all
  // 100 listener seats, so the next page to join is the 101st
  const sockets: WebSocket[] = []
  for (let i = 0; i < 100; i++) {
    const ws = new WebSocket(url.replace(/^http/, 'ws'))
    sockets.push(ws)
    await new Promise<void>((res) => { ws.addEventListener('open', () => res(), { once: true }); ws.addEventListener('error', () => res(), { once: true }) })
    ws.send(JSON.stringify({ type: 'hello' }))
  }
  await set.page.waitForTimeout(1500)
  await expect.poll(() => app(set.page, (a) => a.liveSession?.listeners ?? 0), { timeout: 10_000 }).toBeGreaterThanOrEqual(100)
  // this page is itself the 101st: it must be told the room is full, in plain words
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const extra = await phone.newPage()
  await extra.goto(url)
  await expect.poll(() => extra.evaluate(() => document.body.innerText.match(/full/i) !== null), { timeout: 15_000 }).toBe(true)
  await expect(extra.locator('.badge')).toBeHidden()
  for (const ws of sockets) ws.close()
  await phone.close()
  await set.page.getByRole('button', { name: 'End live', exact: true }).click().catch(() => { /* the room may have ended on its own */ })
  await set.context.close()
})

// A link to a room that is over, or a code that never was one, must say so: a
// page cannot read a refused handshake's status, and used to sit on 'Connecting…'
// retrying every 2 s with a console error each time. No room is made here.
test('a link to a room that is over says the session has ended', async ({ browser, browserName }) => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width < 600 && browserName !== 'firefox' })
    // Zaraz is served by Cloudflare's edge only: a local server 404s its script
    await context.route('**/cdn-cgi/zaraz/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }))
    const page = await context.newPage()
    const errors: string[] = []
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto('/live/ZZZZZZZZ')
    await expect(page.getByText('This live session has ended.'), `${viewport.width} px`).toBeVisible({ timeout: 5_000 })
    await page.waitForTimeout(2_500) // past the old 2 s retry: no second try, no new error
    await expect(page.getByText('This live session has ended.')).toBeVisible()
    expect(errors, `console errors at ${viewport.width} px`).toEqual([])
    await context.close()
  }
})

// A decoder can hand back a longer buffer than the music (Firefox keeps AAC
// priming; Chromium trims it), and a listener that loops on the decoded length
// walks off the beat pass by pass. A WebKit performer sends M4A; the listener
// page runs in Firefox and the drift is read from THAT PAGE's own source loop
// against its own room clock — a Node-derived clock cannot see decode bugs.
test('a Firefox listener stays on the beat through a Safari performer loop', async ({ browser, browserName }) => {
  test.skip(browserName !== 'webkit', 'needs the WebKit performer for the M4A path; the Firefox listener is launched directly')
  // CI's Linux Firefox must never touch the M4A at all. Measured both ways:
  // with system AAC libs the capability probe says "supported" while the
  // decode runaway-allocates (1.9 -> 10 GB in 30 s, run 48665060047 — the
  // probe lied, the skip only fired after the damage); without them the
  // runaway still happens (2.3 -> 15.7 GB, runner died, run 48674610517).
  // Linux Firefox is broken on this input in both directions, so the decode
  // proof runs ONLY where a lane positively opts in with E2E_FIREFOX_AAC=1
  // (the mac lane, where Firefox genuinely decodes AAC); the staging leg is
  // covered by hand. This skip is the first path: nothing launches, nothing
  // decodes, no memory moves.
  if (process.env.E2E_FIREFOX_AAC !== '1') {
    console.log('DECODE-SKIP: this lane\'s Firefox never attempts the M4A decode (E2E_FIREFOX_AAC unset; Linux Firefox runaway-allocates on it with and without system codec libs — runs 48665060047, 48674610517); seed ok, no source')
    test.skip(true, 'lane opted out of the M4A decode leg (E2E_FIREFOX_AAC unset)')
  }
  test.setTimeout(300_000)
  // Belt for opted-in lanes: probe capability before any room or render; a
  // Firefox build that reports no AAC decode must not attempt the decode.
  const gecko = await firefox.launch({ firefoxUserPrefs: { 'media.autoplay.default': 0, 'media.autoplay.blocking-webaudio': false, 'media.autoplay.enabled.user-gestures-needed': false } })
  const capability = await (async () => {
    const context = await gecko.newContext()
    try {
      const page = await context.newPage()
      return await page.evaluate(() => navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        audio: { contentType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 96000, samplerate: 48000 },
      }).then(info => ({ supported: info.supported, smooth: info.smooth, powerEfficient: info.powerEfficient })))
    } finally {
      await context.close()
    }
  })().catch(() => ({ supported: false, smooth: false, powerEfficient: false }))
  if (!capability.supported) {
    await gecko.close()
    console.log(`DECODE-SKIP: this Firefox build reports no AAC/MP4 decode capability (${JSON.stringify(capability)}); the alignment proof runs where Firefox decodes AAC`)
    test.skip(true, `this runner's Firefox cannot decode the M4A loop (capability probe: ${JSON.stringify(capability)}); seed ok, no source`)
  }
  const set = await performerSet(browser) // WebKit: navigator.vendor is Apple, so loops go out as M4A
  const pageErrors: string[] = []
  try {
    const listener = await openListener(set.url, gecko)
    listener.on('console', (message) => { if (message.type() === 'error') pageErrors.push(message.text()) })
    await listener.addInitScript(() => {
      type Probe = { seed: { doNow: number; beat: number; bpm: number } | null, pongs: number[], loopBeats: number, src: { ctx: BaseAudioContext, t0: number, rate: number, off0: number, loopStart: number, span: number } | null, samples: [number, number, number][], decode: { onset: number } | null }
      const probe = (window as unknown as { __probe: Probe }).__probe = { seed: null, pongs: [], loopBeats: 0, src: null, samples: [], decode: null }
      const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')!
      Object.defineProperty(WebSocket.prototype, 'onmessage', {
        set(fn) {
          desc.set.call(this, (e: MessageEvent) => {
            try {
              const m = JSON.parse(String(e.data)) as { type?: string; doNow?: number; t?: number; barClock?: { doNow: number; beat: number; bpm: number }, lengthBeats?: number, loops?: { lengthBeats?: number }[] }
              if (m.type === 'seed' && m.barClock) {
                probe.seed = m.barClock
                for (const loop of m.loops ?? []) if (typeof loop.lengthBeats === 'number' && loop.lengthBeats > 0) probe.loopBeats = loop.lengthBeats
              }
              if (m.type === 'loop' && typeof m.lengthBeats === 'number') probe.loopBeats = m.lengthBeats
              if (m.type === 'pong' && typeof m.doNow === 'number' && typeof m.t === 'number') probe.pongs.push(m.doNow - (m.t + Date.now()) / 2)
            } catch { /* not ws json */ }
            fn?.(e)
          })
        },
        get() { return desc.get.call(this) },
        configurable: true,
      })
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when?: number, offset?: number, ...rest: unknown[]) {
        const span = this.loopEnd > this.loopStart ? this.loopEnd - this.loopStart : this.buffer?.duration ?? 0
        probe.src = { ctx: this.context, t0: when ?? this.context.currentTime, rate: this.playbackRate.value, off0: offset ?? 0, loopStart: this.loopStart, span }
        return start.call(this, when, offset, ...(rest as []))
      }
      // where does the MUSIC start in this decoder's buffer? (alignment proof)
      const onsetOf = (buffer: AudioBuffer): number => {
        const data = buffer.getChannelData(0)
        for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 0.01) return i / buffer.sampleRate
        return -1
      }
      const decode = AudioContext.prototype.decodeAudioData
      AudioContext.prototype.decodeAudioData = function (this: AudioContext, data: ArrayBuffer, ...rest: unknown[]) {
        return decode.call(this, data, ...(rest as [])).then((buffer: AudioBuffer) => {
          ;(window as unknown as { __probe: { decode: { onset: number } } }).__probe.decode = { onset: onsetOf(buffer) }
          return buffer
        })
      }
      setInterval(() => {
        const s = probe.src, seed = probe.seed
        if (!s || !seed || !probe.loopBeats) return
        const raws = probe.pongs.slice(2).sort((a, b) => a - b)
        const off = raws.length ? raws[Math.floor(raws.length / 2)] : seed.doNow - Date.now()
        const roomBeat = seed.beat + ((Date.now() + off) - seed.doNow) * seed.bpm / 60000
        const roomPhaseMs = (roomBeat % probe.loopBeats) * 60000 / seed.bpm
        const elapsed = s.ctx.currentTime - s.t0
        const srcPos = (elapsed * s.rate + s.off0 - s.loopStart)
        const srcPhaseMs = ((srcPos % s.span + s.span) % s.span) * 1000
        const passMs = probe.loopBeats * 60000 / seed.bpm
        const diff = ((roomPhaseMs - srcPhaseMs + passMs / 2) % passMs + passMs) % passMs - passMs / 2
        probe.samples.push([Date.now(), diff, srcPhaseMs])
      }, 2000)
    })
    // the probe init script must run before the page scripts: reload the
    // listener with it installed, then press Play again on the fresh page
    await listener.reload()
    await expect(listener.getByRole('button', { name: /^play$/i })).toBeEnabled({ timeout: 15_000 })
    await listener.getByRole('button', { name: /^play$/i }).click()
    const heard = await waitAudible(listener, 20_000)
    const diag = await listener.evaluate(() => {
      const p = (window as unknown as { __probe: { seed?: unknown, src?: { ctx: { state: string } } | null, decode?: { onset: number } | null } }).__probe
      return {
        state: document.querySelector('#state')?.textContent ?? '',
        playDisabled: (document.querySelector('#play') as HTMLButtonElement | null)?.disabled ?? null,
        seeded: Boolean(p?.seed), source: Boolean(p?.src), ctxState: p?.src?.ctx.state ?? 'none', decodeOnset: p?.decode?.onset ?? null,
      }
    })
    if (!heard && diag.seeded && !diag.source && diag.decodeOnset === null) {
      // the room seeded and Play was pressed, but this Firefox build never
      // resolved the AAC decode: it cannot decode M4A at all, so the
      // alignment proof cannot run HERE (it runs wherever Firefox decodes
      // AAC - real Firefox does; the proof runs on the mac lane and in
      // mc-4's page-level read)
      await listener.context().close()
      await set.page.getByRole('button', { name: 'End live', exact: true }).click().catch(() => { /* the room may have ended on its own */ })
      await set.context.close()
      console.log(`DECODE-SKIP: this runner's Firefox cannot decode the M4A loop (${pageErrors.slice(0, 2).join(' | ') || 'no decode resolved'}); seed ok, no source`)
      test.skip(true, `this runner's Firefox cannot decode the M4A loop (${pageErrors.slice(0, 2).join(' | ') || 'no decode resolved'}); seed ok, no source`)
    }
    expect(heard, `the Firefox listener hears the M4A loop: ${JSON.stringify(diag)}`).toBe(true)
    console.log('DECODE-RAN: full path - spread and alignment asserted')
    await listener.waitForTimeout(8_000) // settle on a playing source
    const t0 = Date.now()
    await listener.waitForTimeout(60_000)
    const samples = await listener.evaluate((since: number) => (window as unknown as { __probe: { samples: [number, number, number][] } }).__probe.samples.filter((s) => s[0] >= since), t0)
    const diffs = samples.map((s) => s[1])
    expect(diffs.length, 'decode-drift samples collected').toBeGreaterThanOrEqual(20)
    const spread = Math.max(...diffs) - Math.min(...diffs)
    expect(spread, `source loop vs room clock over 60 s: spread ${spread.toFixed(1)} ms over ${diffs.length} samples [${diffs.map((d) => d.toFixed(0)).join(', ')}]`).toBeLessThanOrEqual(30)
    // ALIGNMENT: the music the page plays at beat 0 must be the clip's own
    // sample 0. The Firefox page's decode onset, measured from loopStart, has
    // to match a Chromium decode of the same bytes (the trim decoder) within
    // 1 ms — a wrong-end trim shows up as the whole loop shifted ~18 ms.
    const [decodeInfo, srcInfo] = await listener.evaluate(() => {
      const p = (window as unknown as { __probe: { decode: { onset: number } | null, src: { loopStart: number } | null } }).__probe
      return [p.decode, p.src] as const
    })
    expect(decodeInfo, 'the listener decoded the loop').not.toBeNull()
    expect(srcInfo, 'a loop source is playing').not.toBeNull()
    const b64 = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(set.url.replace(/^http/, 'ws'))
      ws.onmessage = (event) => {
        const m = JSON.parse(String(event.data)) as { type?: string, loops?: { b64?: string }[] }
        if (m.type === 'seed' && m.loops?.[0]?.b64) { ws.close(); resolve(m.loops[0].b64) }
      }
      ws.onopen = () => ws.send(JSON.stringify({ type: 'hello' }))
      ws.onerror = () => reject(new Error('alignment reference socket failed'))
    })
    const reference = await chromium.launch()
    const refPage = await reference.newPage()
    const refOnset = await refPage.evaluate(async (payload: string) => {
      const raw = atob(payload), bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      const ctx = new AudioContext()
      const buffer = await ctx.decodeAudioData(bytes.buffer.slice(0))
      const data = buffer.getChannelData(0)
      for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 0.01) return i / buffer.sampleRate
      return -1
    }, b64)
    await reference.close()
    const aligned = (decodeInfo!.onset - srcInfo!.loopStart) - refOnset
    expect(Math.abs(aligned), `beat 0 plays the clip's own sample 0 (listener onset ${decodeInfo!.onset.toFixed(4)} s from loopStart ${srcInfo!.loopStart.toFixed(4)} s vs chromium ${refOnset.toFixed(4)} s)`).toBeLessThanOrEqual(0.001)
    await listener.context().close()
  } finally {
    await gecko.close()
  }
  await set.page.getByRole('button', { name: 'End live', exact: true }).click().catch(() => { /* the room may have ended on its own */ })
  await set.context.close()
})
