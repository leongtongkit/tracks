import { expect, openSongsPanel, openStudio, test } from './fixtures'
import type { Page } from '@playwright/test'

// A voice clip can sing, speak or play. A speech clip says its words (English, Turkish or Finnish) at
// its start, shows how it reads them, lists its lines and says them with Cmd/Ctrl+Enter; empty or
// unreadable words give a plain message. A Play clip holds the voice at each note's pitch. The voice's
// full set of controls sits in pages behind "More voice controls". Both panels load only when opened.

const LAZY = /(speech-editor|voice-controls)-[^/]*\.js/

interface VoiceApp {
  project: { tracks: { kind: string; voice?: { play?: { source?: Record<string, number>; artic?: Record<string, number> }; brightness?: number }; clips: { length: number; notes: unknown[]; speech?: { text: string; lang?: string; rate: number; from?: number }; play?: true }[] }[] }
}
const voiceTrack = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as { __tracksApp: VoiceApp }).__tracksApp
  return JSON.parse(JSON.stringify(app.project.tracks.find(t => t.kind === 'voice')))
}) as Promise<VoiceApp['project']['tracks'][number]>

// the welcome card would cover the panel
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

const words = (page: Page) => page.locator('[data-track="voice.speech_text"]')
const read = (page: Page) => page.locator('.voice-speech-read')
async function sayWith(page: Page, text: string): Promise<void> {
  await words(page).fill(text)
  await words(page).press('ControlOrMeta+Enter')
}

test('a speech clip says its words, shows how it reads them, and lists its lines', async ({ page, context }) => {
  test.setTimeout(180_000)
  const lazy: string[] = []
  context.on('request', r => { if (LAZY.test(r.url())) lazy.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await expect(page.locator('[data-track="voice.lyrics"]')).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(lazy, 'the speech panel and the control pages load only when opened').toEqual([])

  const kinds = page.getByRole('group', { name: 'What this clip does' })
  await expect(kinds.getByRole('button', { name: 'Sing', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await kinds.getByRole('button', { name: 'Speak', exact: true }).click()
  // a fresh clip starts on the first English example, alone (no notes), at rate 1
  await expect(words(page)).toHaveValue('Hello. Can you hear me?')
  expect(lazy.some(u => u.includes('speech-editor'))).toBe(true)
  await expect(read(page)).toHaveText('/həlˈoʊ | kən ju hˈiɹ mi?/', { timeout: 60_000 })
  let track = await voiceTrack(page)
  expect(track.clips[0].notes).toEqual([])
  expect(track.clips[0].speech).toEqual({ text: 'Hello. Can you hear me?', rate: 1 })
  // the clip covers what it says, and shows the words on its lane
  await expect.poll(async () => (await voiceTrack(page)).clips[0].length).toBeLessThan(8)
  await expect(page.locator('.lane .clip .clip-label').last()).toHaveText('Hello. Can you hear me?')
  await expect(page.locator('.voice-rate output')).toHaveText('1.00×')

  // Cmd/Ctrl+Enter keeps the words and says them
  await sayWith(page, 'She sells sea shells.')
  await expect(read(page)).toHaveText(/^\/ʃi /, { timeout: 60_000 })
  await expect(page.locator('[data-track="voice.speech_say"]')).toHaveText('Stop', { timeout: 30_000 })
  await expect(words(page)).toBeFocused()

  // an example in English gives way to the Turkish one, read by Turkish rules
  await page.locator('[data-track="voice.speech_example"]').selectOption('Hello. Can you hear me?')
  await expect(words(page)).toHaveValue('Hello. Can you hear me?')
  await page.locator('[data-track="voice.speech_lang_tr"]').click()
  await expect(words(page)).toHaveValue('Merhaba, nasılsın?')
  await expect(page.locator('[data-track="voice.speech_lang_tr"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(read(page)).toHaveText(/^\/.+\/$/, { timeout: 60_000 })
  expect((await voiceTrack(page)).clips[0].speech).toMatchObject({ text: 'Merhaba, nasılsın?', lang: 'tr' })

  // nothing to say, or words it cannot read: a plain line, not silence
  await page.locator('[data-track="voice.speech_lang_en"]').click()
  await sayWith(page, '')
  await expect(read(page)).toHaveText('Nothing to say yet. Type a sentence or pick an example.')
  await sayWith(page, '...')
  await expect(read(page)).toHaveText('The voice cannot read these words. Type them in English, Turkish or Finnish.', { timeout: 60_000 })

  // the lines: choose one to start there, or go back to the first
  await words(page).fill('One.\nTwo.\nThree.')
  await words(page).blur()
  const lines = page.getByRole('group', { name: 'Lines. Each note says the marked one; choose another to start there.' })
  await expect(lines.locator('[data-track="voice.speech_line"]')).toHaveText(['One.', 'Two.', 'Three.'], { timeout: 60_000 })
  const fromStart = lines.locator('[data-track="voice.speech_from_start"]')
  await expect(fromStart).toBeDisabled()
  await lines.getByRole('button', { name: 'Two.' }).click()
  await expect(lines.getByRole('button', { name: 'Two.' })).toHaveAttribute('aria-current', 'step')
  expect((await voiceTrack(page)).clips[0].speech?.from).toBe(1)
  await expect(fromStart).toBeEnabled()
  await fromStart.click()
  await expect(lines.getByRole('button', { name: 'One.' })).toHaveAttribute('aria-current', 'step')

  // the rate is kept with the clip
  // the site's travel: step 769 of 1000 between 0.5× and 1.8×
  await page.locator('[data-track="voice.speech_rate"]').fill('769')
  await expect.poll(async () => (await voiceTrack(page)).clips[0].speech?.rate).toBeCloseTo(0.5 + 1.3 * 0.769, 9)
  await expect(page.locator('.voice-rate output')).toHaveText('1.50×')

  // the song plays the speech clip through the voice renderer
  const playing = () => page.evaluate(() => (window as unknown as { __tracksApp: { transport: { playing: boolean } } }).__tracksApp.transport.playing)
  await page.locator('.transport-play').click()
  await expect.poll(playing).toBe(true)
  await page.locator('.transport-play').click()
  await expect.poll(playing).toBe(false)

  // Play: the notes hold the voice; the clip says so
  await kinds.getByRole('button', { name: 'Play notes', exact: true }).click()
  await expect(page.locator('.voice-play-bar .voice-hint')).toContainText('Each note holds the voice at its pitch.')
  track = await voiceTrack(page)
  expect(track.clips[0].play).toBe(true)
  expect(track.clips[0].speech).toBeUndefined()
})

test('the voice controls: eight pages, the site ranges, kept with the song', async ({ page, context }) => {
  test.setTimeout(120_000)
  const lazy: string[] = []
  context.on('request', r => { if (LAZY.test(r.url())) lazy.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  const more = page.locator('[data-track="voice.more_controls"]')
  await expect(more).toHaveText('More voice controls')
  expect(lazy).toEqual([])
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  const pages = page.getByRole('group', { name: 'Voice control pages' })
  await expect(pages.getByRole('button')).toHaveText(['Voice', 'Tone', 'Pitch', 'Mouth', 'Tongue', 'Throat', 'Vowels', 'Head'])
  expect(lazy.some(u => u.includes('voice-controls'))).toBe(true)

  // a new voice is the female body: its own pitch, as the site shows it
  await expect(page.locator('.voice-control').filter({ hasText: 'Pitch' }).locator('output')).toHaveText('205 Hz G♯3')
  const set = async (pageName: string, control: string, step: number): Promise<string> => {
    await pages.getByRole('button', { name: pageName, exact: true }).click()
    const row = page.locator('.voice-control').filter({ has: page.locator(`[data-control="${control}"]`) })
    await row.locator('input').fill(String(step))
    return (await row.locator('output').textContent()) ?? ''
  }
  expect(await set('Voice', 'pitch', 1000)).toBe('1100 Hz C♯6')
  expect(await set('Voice', 'breath', 500)).toBe('12.0 cmH₂O')
  expect(await set('Mouth', 'rounding', 750)).toBe('75 %')
  expect(await set('Throat', 'soft_palate', 0)).toBe('Shut')
  expect(await set('Throat', 'larynx', 250)).toBe('-0.8 cm')
  expect(await set('Tone', 'bright', 600)).toBe('60 %')
  await expect.poll(() => voiceTrack(page).then(t => t.voice)).toMatchObject({
    play: { source: { pressure: 12 }, artic: { lipWidth: 0.25, velum: -0.25, larynx: -0.75 } },
    brightness: 0.6,
  })
  // the log travel's top step is the range's top, as on the site (exp of a log, so to float precision)
  expect((await voiceTrack(page)).voice?.play?.source?.f0).toBeCloseTo(1100, 9)
  // the page and the values stay after the panel is redrawn
  await expect(pages.getByRole('button', { name: 'Tone', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await pages.getByRole('button', { name: 'Mouth', exact: true }).click()
  await expect(page.locator('[data-control="rounding"]')).toHaveValue('750')
})
