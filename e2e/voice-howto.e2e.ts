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
})
