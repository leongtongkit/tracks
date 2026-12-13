import type { Browser, BrowserContext, Page } from '@playwright/test'
import { chromium, expect, firefox, test } from '@playwright/test'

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
async function openListener(url: string, browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const page = await context.newPage()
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
    // The room clock runs on wall time and is anchored only on connect and on a
    // tempo change; the performer's beat runs on its audio clock. A stall on the
    // performer's audio thread (seen once on a CI runner: one ~20 ms step, flat
    // either side) leaves its audio clock behind wall time for the rest of the set,
    // and the room does not re-anchor to it, by choice: a listener only ever hears
    // its own grid, and moving that grid means restarting every loop it plays. So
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
