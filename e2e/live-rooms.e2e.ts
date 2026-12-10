import type { Browser, BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'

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
  audioCtx(): { state: string } | null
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
  await page.waitForTimeout(1200)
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

  test('listener and performer stay on the same beat grid', async () => {
    test.setTimeout(240_000)
    // The performer SELF-samples (time, positionBeat) on an interval — measured
    // exact even in webkit (slope 2.0000 beats/s) — and the listener clock is
    // derived in Node from a raw room socket with the live page's own filter
    // (seed anchor + smoothOffset EMA over pongs). A page-based probe would
    // have its pongs DELAYED by background-tab message throttling in some
    // engines, smearing its own clock; Node sees every pong the moment it lands.
    await performer!.page.evaluate(() => {
      const a = (window as unknown as { __tracksApp: App }).__tracksApp
      const w = window as unknown as { __perf: [number, number][] }
      w.__perf = []
      setInterval(() => w.__perf.push([Date.now(), a.transport.positionBeat()]), 250)
    })
    let seed: { barClock: { doNow: number; beat: number; bpm: number } } | null = null
    let offset: number | null = null
    const ws = new WebSocket(performer!.url.replace(/^http/, 'ws'))
    ws.onmessage = (event) => {
      const m = JSON.parse(String(event.data)) as { type: string; t?: number; doNow?: number; barClock?: { doNow: number; beat: number; bpm: number } }
      if (m.type === 'seed' && m.barClock) seed = { barClock: m.barClock }
      if (m.type === 'pong' && typeof m.doNow === 'number' && typeof m.t === 'number') {
        const raw = m.doNow - (m.t + Date.now()) / 2
        offset = offset === null ? raw : offset * 0.8 + raw * 0.2
      }
    }
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = () => reject(new Error('drift probe socket failed'))
    })
    ws.send(JSON.stringify({ type: 'hello' }))
    for (const delay of [0, 250, 500, 1000, 2000, 4000]) setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }, delay)
    const keepAlive = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }, 20_000)
    await new Promise<void>((resolve) => setTimeout(resolve, 15_000)) // let the offset filter settle
    const lisSamples: [number, number][] = []
    const sampler = setInterval(() => {
      if (!seed) return
      const off = offset ?? seed.barClock.doNow - Date.now()
      lisSamples.push([Date.now(), seed.barClock.beat + ((Date.now() + off) - seed.barClock.doNow) * seed.barClock.bpm / 60000])
    }, 2000)
    await performer!.page.waitForTimeout(70_000)
    clearInterval(sampler); clearInterval(keepAlive)
    ws.close()
    const perfSamples = await performer!.page.evaluate(() => (window as unknown as { __perf: [number, number][] }).__perf)
    // pair each performer sample with the listener sample nearest in time,
    // projected to the same instant on the listener's own clock (seed beat +
    // bpm x wall time): the sampling skew then cancels exactly instead of
    // leaking into the reading as milliseconds of fake drift
    const bpm = await app(performer!.page, (a) => a.project.bpm)
    const deltas: number[] = []
    for (const [tp, perf] of perfSamples) {
      let best: [number, number] | undefined
      for (const s of lisSamples) if (!best || Math.abs(s[0] - tp) < Math.abs(best[0] - tp)) best = s
      if (best && Math.abs(best[0] - tp) <= 1_500) {
        const lisAtPerf = best[1] - (best[0] - tp) * bpm / 60000
        deltas.push((lisAtPerf - perf) * 60000 / bpm)
      }
    }
    expect(deltas.length, 'clock sample pairs collected').toBeGreaterThanOrEqual(10)
    const spread = Math.max(...deltas) - Math.min(...deltas)
    const seedBpm = seed ? seed.barClock.bpm : 0
    expect(spread, `listener clock vs performer over 70 s: spread ${spread.toFixed(1)} ms over ${deltas.length} samples, seed bpm ${seedBpm} vs app ${bpm} [${deltas.map((d) => d.toFixed(0)).join(', ')}]`).toBeLessThanOrEqual(30)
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
