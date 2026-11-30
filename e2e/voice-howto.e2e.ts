import { expect, openSongsPanel, openStudio, test } from './fixtures'

async function emptyStudio(page: Parameters<typeof openStudio>[0]): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
}

test('a new singing voice opens its lyrics and plays audible sound', async ({ page, context }) => {
  test.setTimeout(120_000)
  const engine: string[] = []
  context.on('request', request => { if (/voice-worker|chimera|cmudict/.test(request.url())) engine.push(request.url()) })
  await emptyStudio(page)
  await page.waitForLoadState('networkidle')
  expect(engine).toEqual([])
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  const lyrics = page.getByRole('textbox', { name: 'Lyrics' })
  await expect(lyrics).toBeVisible()
  await expect(lyrics).toBeFocused()
  await page.evaluate(() => {
    const app = (window as any).__tracksApp
    app.ensureAudio()
    const analyser = app.audioCtx().createAnalyser()
    analyser.fftSize = 2048
    app.song.masterGain.connect(analyser)
    ;(window as any).__voiceAnalyser = analyser
  })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.waitForFunction(() => (window as any).__tracksApp.transport.playing, null, { timeout: 90_000 })
  const rms = await page.evaluate(async () => {
    const analyser: AnalyserNode = (window as any).__voiceAnalyser
    const data = new Float32Array(analyser.fftSize)
    const app = (window as any).__tracksApp
    const clip = app.project.tracks.find((t: any) => t.kind === 'voice').clips[0]
    let sum = 0
    let count = 0
    while (app.transport.playing && app.transport.positionBeat() < clip.start + clip.length) {
      analyser.getFloatTimeDomainData(data)
      for (const sample of data) sum += sample * sample
      count += data.length
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    return Math.sqrt(sum / count)
  })
  expect(rms).toBeGreaterThan(0.001)
})

test('words make one note per syllable', async ({ page }) => {
  test.setTimeout(120_000)
  await emptyStudio(page)
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('textbox', { name: 'Lyrics' }).fill('Hello there')
  await page.getByRole('button', { name: 'Make notes from my words' }).click()
  await expect(page.locator('.voice-sung')).toHaveText('Sings: Hel lo there', { timeout: 90_000 })
  await expect(page.locator('.proll-note')).toHaveCount(3)
  await expect(page.locator('.proll-syllable')).toHaveText(['Hel', 'lo', 'there'])
})

test('armed voice sings a computer key through the master', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      constructor(scriptURL: string | URL, options?: WorkerOptions) {
        super(scriptURL, options)
        if (String(scriptURL).includes('voice-worker')) {
          this.addEventListener('message', event => {
            if (typeof event.data?.elapsed !== 'number') return
            ;(window as any).__realLiveBenchmarkMs = event.data.elapsed
            Object.defineProperty(event, 'data', { value: { ...event.data, elapsed: 0 } })
          })
        }
      }
    }
  })
  await emptyStudio(page)
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('textbox', { name: 'Lyrics' }).blur()
  await page.evaluate(async () => {
    const w = window as any
    const app = w.__tracksApp
    const track = app.project.tracks.find((t: any) => t.kind === 'voice')
    app.armTrack(track.id)
    app.ensureAudio()
    const ctx: AudioContext = app.audioCtx()
    const src = `registerProcessor('onset-probe', class extends AudioWorkletProcessor {
      constructor() { super(); this.armed = false; this.port.onmessage = () => { this.armed = true } }
      process(inputs) {
        const ch = inputs[0] && inputs[0][0]
        if (this.armed && ch) {
          for (let i = 0; i < ch.length; i++) {
            const peak = Math.abs(ch[i])
            if (peak > 0.01) {
              this.port.postMessage({ time: currentTime + i / sampleRate, peak })
              this.armed = false
              break
            }
          }
        }
        return true
      }
    })`
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
    try { await ctx.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }
    const probe = new AudioWorkletNode(ctx, 'onset-probe')
    const sink = ctx.createGain()
    sink.gain.value = 0
    app.song.masterGain.connect(probe)
    probe.connect(sink)
    sink.connect(ctx.destination)
    w.__liveProbe = probe
    w.__liveResults = []
    let keyTime = 0
    let keyAudioTime = 0
    let messageTime = 0
    const postMessage = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message: any, ...args: any[]) {
      if (message?.type === 'on' && keyTime) messageTime = performance.now()
      return (postMessage as any).call(this, message, ...args)
    }
    w.__restorePostMessage = () => { MessagePort.prototype.postMessage = postMessage }
    window.addEventListener('keydown', event => {
      if (event.code !== 'KeyZ' || event.repeat) return
      keyTime = performance.now()
      keyAudioTime = ctx.currentTime
      messageTime = 0
    }, true)
    probe.port.onmessage = event => {
      w.__liveResults.push({
        onset: (event.data.time - keyAudioTime) * 1000,
        message: messageTime ? messageTime - keyTime : -1,
        peak: event.data.peak,
      })
    }
  })
  // Let the first press load and benchmark the voice before measuring.
  await page.keyboard.down('z')
  await page.waitForTimeout(10000)
  await page.keyboard.up('z')
  const liveInfo = await page.evaluate(() => (window as any).__tracksApp.liveVoiceInfo())
  const realBenchmarkMs = await page.evaluate(() => (window as any).__realLiveBenchmarkMs)
  console.log(`Live singing: benchmark ${realBenchmarkMs} ms ${JSON.stringify(liveInfo)}`)
  expect(liveInfo.slow).toBe(false)
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(1000)
    await page.evaluate(() => (window as any).__liveProbe.port.postMessage('arm'))
    await page.waitForTimeout(50)
    await page.keyboard.down('z')
    try {
      await page.waitForFunction(count => (window as any).__liveResults.length === count, i + 1, { timeout: 20_000 })
    } catch (error) {
      const info = await page.evaluate(() => (window as any).__tracksApp.liveVoiceInfo())
      throw new Error(`Live singing press ${i + 1} produced no result: ${JSON.stringify(info)}`, { cause: error })
    }
    await page.keyboard.up('z')
  }
  const timings = await page.evaluate(() => {
    const w = window as any
    w.__restorePostMessage()
    return w.__liveResults as { onset: number; message: number; peak: number }[]
  })
  console.log(`Live singing: benchmark ${realBenchmarkMs} ms ${JSON.stringify(liveInfo)} ${JSON.stringify(timings)} (times in ms)`)
  for (const timing of timings) {
    expect(timing.message).toBeGreaterThanOrEqual(0)
    expect(timing.message).toBeLessThan(30)
    expect(timing.peak).toBeGreaterThan(0.01)
    expect(timing.onset).toBeLessThan(80)
  }
})
