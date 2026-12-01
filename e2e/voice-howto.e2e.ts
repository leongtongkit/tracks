import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The returning-visitor welcome card shows 5 s after load and would cover the piano roll in these longer tests.
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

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

test('a hold mark makes an extra note', async ({ page }) => {
  test.setTimeout(120_000)
  await emptyStudio(page)
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('textbox', { name: 'Lyrics' }).fill('Hap _ py birthday')
  await page.getByRole('button', { name: 'Make notes from my words' }).click()
  await expect(page.locator('.proll-note')).toHaveCount(5)
  await expect(page.locator('.proll-syllable')).toHaveText(['Hap', '~', 'py', 'birth', 'day'], { timeout: 90_000 })
  await page.locator('.proll-syllable').nth(4).click()
  const editor = page.getByRole('textbox', { name: 'Note syllable' })
  await editor.fill('dee')
  await editor.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Lyrics' })).toHaveValue('Hap _ py birth-dee')
  await expect(page.locator('.proll-syllable').nth(4)).toHaveText('dee', { timeout: 90_000 })
  const place = () => page.locator('.proll-note').nth(1).evaluate(el => [el.offsetLeft, el.offsetTop, el.offsetWidth])
  const before = await place()
  await page.locator('.proll-note').nth(1).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Hold the syllable before' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.locator('.proll-note').nth(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Sing the next syllable here' }).click()
  await expect(page.locator('.proll-syllable')).toHaveText(['Hap', 'py', 'birth', 'dee', '~'], { timeout: 90_000 })
  await expect(page.locator('.proll-note')).toHaveCount(5)
  expect(await place()).toEqual(before)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect(page.getByRole('textbox', { name: 'Lyrics' })).toHaveValue('Hap _ py birth-dee')
  await expect(page.locator('.proll-syllable')).toHaveCount(5, { timeout: 90_000 })
  await page.locator('.proll-syllable').first().click()
  await editor.press('Tab')
  await expect(editor).toHaveValue('~')
  await editor.press('Escape')
  await page.locator('.proll-note').first().dblclick()
  await expect(page.locator('.proll-note')).toHaveCount(4)

  // two words on one note: editing that note rewrites both
  await page.getByRole('textbox', { name: 'Lyrics' }).fill('of+the moon')
  await page.getByRole('button', { name: 'Make notes from my words' }).click()
  await expect(page.locator('.proll-syllable')).toHaveText(['of the', 'moon'], { timeout: 90_000 })
  await page.locator('.proll-syllable').first().click()
  await editor.fill('in a')
  await editor.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Lyrics' })).toHaveValue('in+a moon')
  await expect(page.locator('.proll-syllable')).toHaveText(['in a', 'moon'], { timeout: 90_000 })
})

test('armed voice sings a computer key through the master', async ({ page }) => {
  test.setTimeout(120_000)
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
      if (message?.type === 'schedule' && keyTime && !messageTime) messageTime = performance.now()
      return (postMessage as any).call(this, message, ...args)
    }
    w.__restorePostMessage = () => { MessagePort.prototype.postMessage = postMessage }
    window.addEventListener('keydown', event => {
      if (event.code !== 'KeyA' || event.repeat) return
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
  await page.keyboard.down('a')
  await page.waitForTimeout(10000)
  await page.keyboard.up('a')
  const liveInfo = await page.evaluate(() => (window as any).__tracksApp.liveVoiceInfo())
  console.log(`Live singing: ${JSON.stringify(liveInfo)}`)
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(1000)
    await page.evaluate(() => (window as any).__liveProbe.port.postMessage('arm'))
    await page.waitForTimeout(50)
    await page.keyboard.down('a')
    try {
      await page.waitForFunction(count => (window as any).__liveResults.length === count, i + 1, { timeout: 20_000 })
    } catch (error) {
      const info = await page.evaluate(() => (window as any).__tracksApp.liveVoiceInfo())
      throw new Error(`Live singing press ${i + 1} produced no result: ${JSON.stringify(info)}`, { cause: error })
    }
    await page.keyboard.up('a')
  }
  const timings = await page.evaluate(() => {
    const w = window as any
    w.__restorePostMessage()
    return w.__liveResults as { onset: number; message: number; peak: number }[]
  })
  console.log(`Live singing: ${JSON.stringify(liveInfo)} ${JSON.stringify(timings)} (times in ms)`)
  for (const timing of timings) {
    expect(timing.message).toBeGreaterThanOrEqual(0)
    expect(timing.message).toBeLessThan(30)
    expect(timing.peak).toBeGreaterThan(0.01)
    expect(timing.onset).toBeLessThan(80)
  }
})
