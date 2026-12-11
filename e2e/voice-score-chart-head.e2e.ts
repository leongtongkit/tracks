import { expect, openSongsPanel, openStudio, test } from './fixtures'
import type { Page } from '@playwright/test'

// A speech clip's gestural score (which part of the mouth moves, when), the consonant chart that says
// each consonant between two vowels, and the Head page of the voice controls: a cutaway with handles
// that move the voice, view switches and the live diagnostics beside it. Each loads only when opened.

interface Track { id: string; kind: string; voice?: { play?: { artic?: Record<string, number> } }; clips: { speech?: { text: string } }[] }
const voiceTrack = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as { __tracksApp: { project: { tracks: Track[] } } }).__tracksApp
  return JSON.parse(JSON.stringify(app.project.tracks.find(t => t.kind === 'voice')))
}) as Promise<Track>

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

async function newVoice(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  // a taller bottom panel, with its own resize bar, so the views fit
  const grip = (await page.locator('.bottom-resize').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2, 90, { steps: 6 })
  await page.mouse.up()
}

test('the gestural score and the consonant chart in a speech clip', async ({ page, context }) => {
  test.setTimeout(180_000)
  const chart: string[] = []
  context.on('request', r => { if (/consonant-chart-[^/]*\.js/.test(r.url())) chart.push(r.url()) })
  await newVoice(page)
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await expect(page.locator('[data-track="voice.lyrics"]')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(chart, 'the chart loads only with the speech panel').toEqual([])
  await page.getByRole('group', { name: 'What this clip does' }).getByRole('button', { name: 'Speak', exact: true }).click()
  const words = page.locator('[data-track="voice.speech_text"]')
  await expect(words).toHaveValue('Hello. Can you hear me?')

  // the score: with no words it says what it is for; with words it shows what they would say, and Say
  // draws the line's gestures on their rows
  const score = page.locator('svg.speech-score')
  await words.fill(''); await words.blur()
  await expect(score.locator('.speech-score-empty')).toContainText('Say something to see its gestures')
  await words.fill('Hello. Can you hear me?'); await words.blur()
  const say = page.locator('[data-track="voice.speech_say"]')
  await say.click()
  await expect(say).toHaveText('Stop', { timeout: 30_000 })
  await expect.poll(() => score.locator('path.speech-score-gesture').count(), { timeout: 60_000 }).toBeGreaterThan(10)
  await expect(score.locator('[data-row]')).toHaveCount(6)
  await expect(score.locator('.speech-score-name')).toHaveText(['Lips', 'Tongue tip', 'Tongue body', 'Soft palate', 'Glottis', 'Pitch'])
  // the n of "can" lowers the soft palate; the glottis opens for the h of "hello"
  await expect(score.locator('[data-row="3"] path[data-label="LOWERED"]').first()).toBeAttached()
  await expect(score.locator('[data-row="4"] path[data-label="OPEN"]').first()).toBeAttached()
  await expect(score.locator('[data-row="5"] polyline.speech-score-pitch')).toBeAttached()
  await expect(score.locator('.speech-score-segment').first()).toHaveText('h')
  await expect(say).toHaveText('Say', { timeout: 15_000 })

  // the chart: 57 consonants, the vowel around them ɑ by default
  expect(chart.length).toBeGreaterThan(0)
  const pads = page.locator('.consonant-pad')
  await expect(pads).toHaveCount(57)
  const vowels = page.getByRole('group', { name: 'Vowel around it' }).locator('[data-track="voice.speech_pad_vowel"]')
  await expect(vowels).toHaveText(['ɑ', 'i', 'u', 'ə'])
  await expect(vowels.first()).toHaveAttribute('aria-pressed', 'true')
  await vowels.nth(1).click()
  await expect(vowels.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(vowels.first()).toHaveAttribute('aria-pressed', 'false')

  // a pad says i s i: Say shows Stop, the score shows that plan, the pad lights while its s sounds
  await page.evaluate(() => {
    const w = window as unknown as { __lit: string[] }
    w.__lit = []
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('.consonant-pad.now')) w.__lit.push((el as HTMLElement).dataset.ipa ?? '')
    }).observe(document.querySelector('.consonant-chart')!, { subtree: true, attributes: true, attributeFilter: ['class'] })
  })
  await page.locator('.consonant-pad[data-ipa="s"]').click()
  await expect(say).toHaveText('Stop', { timeout: 30_000 })
  await expect(score.locator('.speech-score-segment')).toHaveText(['i', 's', 'i'], { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as { __lit: string[] }).__lit), { timeout: 10_000 }).toContain('s')
  // saying a pad leaves the clip as it was
  expect((await voiceTrack(page)).clips[0].speech?.text).toBe('Hello. Can you hear me?')
  await expect(words).toHaveValue('Hello. Can you hear me?')
})

test('the Head page: handles move the voice, views switch, the diagnostics follow the live voice', async ({ page, context }) => {
  test.setTimeout(180_000)
  const head: string[] = []
  context.on('request', r => { if (/head-cutaway-[^/]*\.js/.test(r.url())) head.push(r.url()) })
  await newVoice(page)
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  await page.locator('[data-track="voice.more_controls"]').click()
  await page.waitForLoadState('networkidle')
  expect(head, 'the cutaway loads only when its page opens').toEqual([])
  await page.getByRole('group', { name: 'Voice control pages' }).getByRole('button', { name: 'Head', exact: true }).click()
  const pad = page.locator('svg.head-cutaway-pad')
  await expect(pad).toBeVisible({ timeout: 30_000 })
  expect(head.length).toBeGreaterThan(0)
  await expect(pad.locator('circle.head-handle')).toHaveCount(6)
  await expect(pad.locator('circle.head-handle[data-handle="jaw"][cx]')).toBeAttached()

  // drag the jaw handle down: the jaw opens and is kept with the voice
  const jaw = pad.locator('circle.head-handle[data-handle="jaw"]')
  await pad.scrollIntoViewIfNeeded()
  const box = (await jaw.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + i * 4)
  await page.mouse.up()
  await expect.poll(async () => (await voiceTrack(page)).voice?.play?.artic?.jaw ?? 0).toBeGreaterThan(0.7)
  // far past its limit it stops where the site stops
  const now = (await jaw.boundingBox())!
  await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2 + i * 60)
  await page.mouse.up()
  await expect.poll(async () => (await voiceTrack(page)).voice?.play?.artic?.jaw).toBeCloseTo(2.6, 3)
  // keys: 3 picks the jaw, an arrow moves it by a millimetre
  await expect(pad.locator('circle.head-handle[data-handle="jaw"][cx]')).toBeAttached()
  await pad.focus()
  await page.keyboard.press('3')
  await page.keyboard.press('ArrowUp')
  // (a millimetre on the drawing; the head's own scale makes that about a tenth of the jaw's range unit)
  await expect.poll(async () => (await voiceTrack(page)).voice?.play?.artic?.jaw ?? 2.6).toBeLessThan(2.55)
  expect((await voiceTrack(page)).voice?.play?.artic?.jaw).toBeGreaterThan(2.45)

  // the views over the cutaway: as the site, everything but the grid on
  const views = ['pressure', 'airflow', 'measurements', 'grid'].map(v => page.locator(`[data-track="voice.head_view.${v}"]`))
  await expect(views[0]).toHaveText('Sound pressure')
  for (const [i, on] of [true, true, true, false].entries()) await expect(views[i]).toHaveAttribute('aria-pressed', String(on))
  await views[3].click()
  await expect(views[3]).toHaveAttribute('aria-pressed', 'true')
  await views[3].click()
  await expect(views[3]).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('canvas.head-overlay')).toBeAttached()

  // beside it: the tube, the vocal folds, the spectrum; the folds wait for a live voice
  for (const name of ['Tube', 'Vocal folds', 'Spectrum']) await expect(page.locator('.head-panel').filter({ hasText: name }).first()).toBeVisible()
  await expect(page.locator('.head-panel').filter({ hasText: 'Vocal folds' })).toContainText('press Breathe or play the song to see the folds move')
  const f0 = page.locator('[data-readout="f0"]')
  await expect(f0).toHaveText('–')

  // Breathe: the head, the readouts and the folds follow the live voice
  const breathe = page.locator('[data-track="voice.breathe"]')
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 })
  await expect(f0).toHaveText(/^\d+\.\d Hz$/, { timeout: 30_000 })
  await expect(page.locator('[data-readout="lungs"]')).toHaveText(/^\d+\.\d cmH₂O$/)
  await expect(page.locator('.head-folds-empty')).toBeHidden()
  // Breathe off: the voice keeps running quietly, as on the site, and the lungs let go
  const lungs = page.locator('[data-readout="lungs"]')
  await expect.poll(async () => parseFloat((await lungs.textContent()) ?? '0'), { timeout: 10_000 }).toBeGreaterThan(1)
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(async () => parseFloat((await lungs.textContent()) ?? '9'), { timeout: 10_000 }).toBeLessThan(0.5)
})
