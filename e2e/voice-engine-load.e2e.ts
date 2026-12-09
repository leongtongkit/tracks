import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The live voice's engine load, as CHIMERA's header shows it (Engine load N %), and its automatic fallback from
// 48 kHz to 32 kHz when the computer cannot keep up (src/audio/AudioEngine.ts watchLoad at 9ce7771). A slow
// computer is simulated with DawApp.simulateEngineLoad: the voice's audio thread busy-waits on every block.

type Engine = { running: boolean; load: number; rate: number; light: boolean; overloaded: boolean }
type Win = Window & { __tracksApp: any; __engineLog: { t: number; e: Engine }[]; __heldNote: () => Promise<{ rms: number; hz: number }> }

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

const engine = (page: Page): Promise<Engine> => page.evaluate(() => ({ ...(window as unknown as Win).__tracksApp.liveEngine() }))

async function voiceTrack(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await expect(page.getByRole('textbox', { name: 'Lyrics' })).toBeVisible()
  await page.evaluate(() => {
    const app = (window as unknown as Win).__tracksApp
    const track = app.project.tracks.find((t: any) => t.kind === 'voice')
    track.voice = { ...track.voice, body: 'male', mix: undefined }
    app.setClipLyrics(track.id, app.selectedClip?.clipId ?? track.clips[0].id, 'hello world', false)
    app.armTrack(track.id)
    ;(document.activeElement as HTMLElement | null)?.blur()
    // a 50 ms record of the engine status, to time the fallback from the first reading
    const w = window as unknown as Win
    w.__engineLog = []
    setInterval(() => w.__engineLog.push({ t: performance.now(), e: { ...app.liveEngine() } }), 50)
  })
}

// the studio's output, kept for its last 3 seconds: __heldNote reads the level and sung pitch of its last half second
async function tapOutput(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as Win
    const app = w.__tracksApp
    app.ensureAudio()
    const ctx: AudioContext = app.audioCtx()
    const src = `registerProcessor('tail-recorder', class extends AudioWorkletProcessor {
      constructor() {
        super()
        this.chunks = []
        this.port.onmessage = () => {
          const out = new Float32Array(this.chunks.length * 128)
          this.chunks.forEach((c, i) => out.set(c, i * 128))
          this.port.postMessage(out, [out.buffer])
        }
      }
      process(inputs) {
        const ch = inputs[0] && inputs[0][0]
        this.chunks.push(ch ? ch.slice() : new Float32Array(128))
        if (this.chunks.length > 3 * sampleRate / 128) this.chunks.shift()
        return true
      }
    })`
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
    try { await ctx.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }
    const recorder = new AudioWorkletNode(ctx, 'tail-recorder')
    const sink = ctx.createGain()
    sink.gain.value = 0
    app.song.masterGain.connect(recorder)
    recorder.connect(sink)
    sink.connect(ctx.destination)
    // the pitch by the smallest squared difference, within half an octave of C3 (131 Hz), the key A
    const pitchHz = (x: Float32Array, rate: number, at: number): number => {
      let best = 0, bestD = Infinity
      for (let lag = Math.floor(rate / 185); lag <= Math.ceil(rate / 93); lag++) {
        let d = 0, e = 0
        for (let i = 0; i < 1024; i++) { const a = x[at + i], b = x[at + i + lag]; d += (a - b) ** 2; e += a * a + b * b }
        const n = d / (e || 1)
        if (n < bestD) { bestD = n; best = lag }
      }
      return rate / best
    }
    w.__heldNote = () => new Promise(resolve => {
      recorder.port.onmessage = (e: MessageEvent<Float32Array>) => {
        const rate = ctx.sampleRate
        const x = e.data.subarray(Math.max(0, e.data.length - rate / 2))
        resolve({ rms: Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length), hz: pitchHz(x, rate, Math.floor(x.length / 2) - 1024) })
      }
      recorder.port.postMessage('take')
    })
  })
}

// waits in sound time: a slow computer makes the sound run slower than the clock
const soundFor = (page: Page, seconds: number) => page.evaluate(s => new Promise<void>(resolve => {
  const ctx: AudioContext = (window as unknown as Win).__tracksApp.audioCtx()
  const end = ctx.currentTime + s
  const id = setInterval(() => { if (ctx.currentTime >= end) { clearInterval(id); resolve() } }, 20)
}), seconds)

test('a slow computer: the live voice falls back to 32 kHz and says so in plain words', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await voiceTrack(page)
  await tapOutput(page)
  const meter = page.locator('.voice-engine-load-meter:visible').first()
  const message = page.locator('.voice-engine-load-message:visible').first()
  // nothing shows before the voice runs
  expect(await page.locator('.voice-engine-load').count()).toBeGreaterThan(0)
  await expect(page.locator('.voice-engine-load:visible')).toHaveCount(0)

  // 4 ms of extra work on every block of about 2.7 ms: the load passes 100 %
  await page.evaluate(() => (window as unknown as Win).__tracksApp.simulateEngineLoad(4))
  await page.keyboard.down('a')
  await page.waitForFunction(() => (window as unknown as Win).__tracksApp.liveEngine().running, null, { timeout: 30_000 })
  const before = await engine(page)
  expect(before.light).toBe(false)
  expect(before.rate).toBeGreaterThan(32000)
  await expect(meter).toBeVisible()
  await expect(meter).toHaveText(/^Engine load \d+ %$/)

  // the meter rises, then the voice falls back once and says so
  await page.waitForFunction(() => (window as unknown as Win).__tracksApp.liveEngine().light, null, { timeout: 30_000 })
  const after = await engine(page)
  expect(after.rate).toBe(32000)
  // the key is still held: the lighter engine starts empty, and the note sounds on there at the key's pitch,
  // measured in the output well past the old engine's fade
  await soundFor(page, 0.7)
  const held = await page.evaluate(() => (window as unknown as Win).__heldNote())
  console.log(`held note after the switch: level ${held.rms.toFixed(4)}, pitch ${held.hz.toFixed(1)} Hz`)
  expect(held.rms).toBeGreaterThan(0.01)
  expect(Math.abs(1200 * Math.log2(held.hz / 130.81))).toBeLessThan(50)
  await expect(meter).toHaveText(/^Engine load \d+ % · 32 kHz$/, { timeout: 2_000 })
  await expect(message).toBeVisible()
  await expect(message).toContainText('32 kHz')

  // timing, from the status record: the load rose past 90 % before the fallback, which needs about 1.8 s of readings
  // over 90 % to average past the threshold (the 2 s warm-up counts from when the voice was built, before the key)
  await page.waitForFunction(() => (window as unknown as Win).__engineLog.some(r => r.e.light)) // the record samples every 50 ms
  const log = await page.evaluate(() => (window as unknown as Win).__engineLog)
  const first = log.find(r => r.e.running)!
  const fell = log.find(r => r.e.light)!
  const rose = Math.max(...log.filter(r => r.t < fell.t).map(r => r.e.load))
  const seconds = (fell.t - first.t) / 1000
  console.log(`engine load rose to ${Math.round(rose * 100)} %, fell back ${seconds.toFixed(2)} s after the first reading`)
  expect(rose).toBeGreaterThan(0.9)
  expect(seconds).toBeGreaterThan(1.5)
  expect(seconds).toBeLessThan(15)

  // still too slow at 32 kHz: the voice says it cannot keep up; back to normal, that message goes and the 32 kHz one stays
  await expect(message).toContainText("can't keep up", { timeout: 15_000 })
  await page.evaluate(() => (window as unknown as Win).__tracksApp.simulateEngineLoad(0))
  // a runner can be slower than any visitor's computer (its speed checks are not a gate): where the voice still does
  // not keep up at 32 kHz without the extra work, the message rightly stays, and it must match the engine's reading
  const cleared = await expect(message).not.toContainText("can't keep up", { timeout: 20_000 }).then(() => true, () => false)
  if (cleared) await expect(message).toContainText('32 kHz')
  else {
    const now = await page.evaluate(() => performance.now())
    const recent = (await page.evaluate(() => (window as unknown as Win).__engineLog)).filter(r => r.t > now - 3000)
    const mean = recent.reduce((sum, r) => sum + r.e.load, 0) / recent.length
    expect((await engine(page)).overloaded).toBe(true)
    expect(mean).toBeGreaterThan(0.5)
    test.info().annotations.push({ type: 'warning', description: `runner still at ${Math.round(mean * 100)} % load at 32 kHz without the extra work` })
  }
  expect((await engine(page)).light).toBe(true)
  await page.keyboard.up('a')
  expect(errors).toEqual([])
})

test('a normal load: the meter shows and the voice stays at its full rate', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await voiceTrack(page)
  await page.keyboard.down('a')
  await page.waitForFunction(() => (window as unknown as Win).__tracksApp.liveEngine().running, null, { timeout: 30_000 })
  await expect(page.locator('.voice-engine-load-meter:visible').first()).toHaveText(/^Engine load \d+ %$/)
  await page.waitForTimeout(8_000)
  await page.keyboard.up('a')
  const log = await page.evaluate(() => (window as unknown as Win).__engineLog)
  const peak = Math.max(...log.map(r => r.e.load))
  const e = await engine(page)
  console.log(`normal load: peak ${Math.round(peak * 100)} %, rate ${e.rate}, light ${e.light}`)
  // a runner can be slower than any visitor's computer (its speed checks are not a gate): the no-fallback
  // assertion holds wherever the voice really kept up, which is what the fallback rule itself measures
  if (peak < 0.9) expect(e.light).toBe(false)
  else test.info().annotations.push({ type: 'warning', description: `runner load peaked at ${Math.round(peak * 100)} %` })
  expect(errors).toEqual([])
})
