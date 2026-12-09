import { expect, openSongsPanel, openStudio, test } from './fixtures'
import type { Page } from '@playwright/test'

// The singing engine's newer release: English words with 's, s' and -ed/-es endings read right, and a
// vibrato change reaches a note that is still held down.

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

async function newVoice(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
}

test('English words with an s ending sing the new pronunciations and the clip renders sound', async ({ page }) => {
  test.setTimeout(150_000)
  await newVoice(page)
  await page.getByRole('textbox', { name: 'Lyrics' }).fill("silicon's boxes walked")
  await page.getByRole('button', { name: 'Make notes from my words' }).click()
  await expect(page.locator('.proll-note').first()).toBeVisible({ timeout: 90_000 })
  await expect(page.locator('.voice-sung')).toContainText('Sings:', { timeout: 90_000 })

  // arm the track and press a key: the voice reads the same words into sounds
  await page.getByRole('textbox', { name: 'Lyrics' }).blur()
  await page.evaluate(() => {
    const app = (window as any).__tracksApp
    app.armTrack(app.project.tracks.find((t: any) => t.kind === 'voice').id)
  })
  await page.keyboard.down('a')
  await expect.poll(() => page.evaluate(() => {
    const syllables = (window as any).__tracksApp.liveVoice?.instance?.current?.syllables
    if (!syllables) return ''
    return syllables.map((s: any) => [...s.onset, s.nucleus, ...s.coda].map((x: any) => x.ipa).join('')).join('')
  }), { timeout: 60_000 }).toBe('sɪləkənzbɑksəzwɔkt')
  await page.keyboard.up('a')
  // the held key's sound dies away first, so the level below is the clip's own
  await expect.poll(() => page.evaluate(() => (window as any).__tracksApp.song.masterPeak()), { timeout: 10_000, intervals: [100] }).toBeLessThan(0.002)

  // the clip itself renders: the studio's output carries the singing
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  let loudest = 0
  await expect
    .poll(
      async () => {
        loudest = Math.max(loudest, await page.evaluate(() => (window as any).__tracksApp.song.masterPeak()))
        return loudest
      },
      { timeout: 60_000, intervals: [100] },
    )
    .toBeGreaterThan(0.02)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
})

test('a vibrato change reaches a note that is still held', async ({ page }) => {
  test.setTimeout(150_000)
  await newVoice(page)
  await page.getByRole('textbox', { name: 'Lyrics' }).blur()
  await page.evaluate(async () => {
    const w = window as any
    const app = w.__tracksApp
    app.armTrack(app.project.tracks.find((t: any) => t.kind === 'voice').id)
    app.ensureAudio()
    const ctx: AudioContext = app.audioCtx()
    // keeps the master's last seconds, and hands them back on request
    const src = `registerProcessor('tail-recorder', class extends AudioWorkletProcessor {
      constructor() {
        super()
        this.chunks = []
        this.port.onmessage = () => {
          const out = new Float32Array(this.chunks.length * 128)
          this.chunks.forEach((c, i) => out.set(c, i * 128))
          this.chunks = []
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
    w.__tail = () => new Promise<{ rate: number; samples: Float32Array }>(resolve => {
      recorder.port.onmessage = e => resolve({ rate: ctx.sampleRate, samples: e.data })
      recorder.port.postMessage('take')
    })
    // the sung pitch of a window by the smallest squared difference, within half an octave of C3 (131 Hz)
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
    // the spread (cents, max - min) of the pitch over the last second; a computer that cannot keep up breaks the
    // sound up, so only windows that carry the voice count (a quiet window has no pitch to read)
    w.__spread = async (): Promise<number> => {
      const { rate, samples } = await w.__tail()
      const x: Float32Array = samples.subarray(Math.max(0, samples.length - rate))
      const windows: { hz: number; level: number }[] = []
      for (let at = 0; at + 1024 + Math.ceil(rate / 93) < x.length; at += 960) {
        let e = 0
        for (let i = 0; i < 1024; i++) e += x[at + i] ** 2
        windows.push({ hz: pitchHz(x, rate, at), level: Math.sqrt(e / 1024) })
      }
      const loudest = Math.max(...windows.map(v => v.level))
      const hz = windows.filter(v => v.level > loudest / 4).map(v => v.hz)
      return 1200 * Math.log2(Math.max(...hz) / Math.min(...hz))
    }
    // the slider commits on change, like a release of the pointer
    w.__setVibrato = (value: number) => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Vibrato"]')!
      input.value = String(value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })
  await expect(page.getByRole('slider', { name: 'Vibrato', exact: true })).toBeVisible()
  await page.evaluate(() => (window as any).__setVibrato(0))
  await expect.poll(() => page.evaluate(() => (window as any).__tracksApp.project.tracks.find((t: any) => t.kind === 'voice').voice.vibrato)).toBe(0)

  // waits are in sound time: a slow computer makes the sound slower than the clock, and the last second must be the held note
  const soundFor = (seconds: number) => page.evaluate(s => new Promise<void>(resolve => {
    const ctx: AudioContext = (window as any).__tracksApp.audioCtx()
    const end = ctx.currentTime + s
    const id = setInterval(() => { if (ctx.currentTime >= end) { clearInterval(id); resolve() } }, 20)
  }), seconds)
  const light = () => page.evaluate(() => (window as any).__tracksApp.liveEngine().light as boolean)
  let straight = 0, wavering = 0
  for (let attempt = 1; ; attempt++) {
    const lightBefore = await light()
    // the first press loads the voice; hold the key and let the sound settle
    await page.keyboard.down('a')
    await expect.poll(() => page.evaluate(() => (window as any).__tracksApp.song.masterPeak()), { timeout: 60_000, intervals: [100] }).toBeGreaterThan(0.02)
    await soundFor(1.5)
    straight = await page.evaluate(() => (window as any).__spread())
    // still holding the key
    await page.evaluate(() => (window as any).__setVibrato(100))
    await soundFor(1.5)
    wavering = await page.evaluate(() => (window as any).__spread())
    await page.keyboard.up('a')
    const lightAfter = await light()
    console.log(`Held note pitch spread: straight ${straight.toFixed(1)} cents, wavering ${wavering.toFixed(1)} cents (light ${lightAfter})`)
    // a computer that cannot keep up falls back to the lighter rate once, a few seconds in, and starts the voice afresh
    // (the held note stops there): measure again on a fresh note
    if (lightAfter === lightBefore || attempt === 2) break
    await page.evaluate(() => (window as any).__setVibrato(0))
    await expect.poll(() => page.evaluate(() => (window as any).__tracksApp.project.tracks.find((t: any) => t.kind === 'voice').voice.vibrato)).toBe(0)
    await expect.poll(() => page.evaluate(() => (window as any).__tracksApp.song.masterPeak()), { timeout: 10_000, intervals: [100] }).toBeLessThan(0.002)
  }
  expect(straight).toBeLessThan(40)
  expect(wavering).toBeGreaterThan(straight + 80)
})
