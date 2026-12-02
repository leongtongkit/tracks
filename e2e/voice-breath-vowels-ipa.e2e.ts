import { expect, openSongsPanel, openStudio, test } from './fixtures'
import type { Page } from '@playwright/test'

// The voice instrument's Breathe and Whisper buttons, the vowel map on its own control page, and
// speech typed as IPA with a notice of the symbols the voice skips. The map loads only when opened.

interface VoiceTrack { id: string; kind: string; voice?: { whisper?: true; play?: { artic?: Record<string, number> } }; clips: { speech?: { text: string; ipa?: true; lang?: string } }[] }
interface App { project: { tracks: VoiceTrack[] }; breathing(trackId: string): boolean }
const voiceTrack = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as { __tracksApp: App }).__tracksApp
  return JSON.parse(JSON.stringify(app.project.tracks.find(t => t.kind === 'voice')))
}) as Promise<VoiceTrack>
const breathing = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as { __tracksApp: App }).__tracksApp
  return app.breathing(app.project.tracks.find(t => t.kind === 'voice')!.id)
})

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

async function newVoice(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
}

test('Breathe, Whisper and the vowel map on the voice instrument', async ({ page, context }) => {
  test.setTimeout(180_000)
  const map: string[] = []
  context.on('request', r => { if (/vowel-map-[^/]*\.js/.test(r.url())) map.push(r.url()) })
  await newVoice(page)
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  await page.locator('[data-track="voice.more_controls"]').click()

  // Whisper: kept with the voice, off again on a second press
  const whisper = page.locator('[data-track="voice.whisper"]')
  await expect(whisper).toHaveAttribute('aria-pressed', 'false')
  await whisper.click()
  await expect(page.locator('[data-track="voice.whisper"]')).toHaveAttribute('aria-pressed', 'true')
  expect((await voiceTrack(page)).voice?.whisper).toBe(true)
  // the pointer is still on it: a pressed button keeps its light text on its dark fill
  const colours = (): Promise<string[]> => page.locator('[data-track="voice.whisper"]').evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])
  await page.locator('[data-track="voice.whisper"]').hover()
  const hovered = await colours()
  await page.mouse.move(2, 2)
  expect(hovered).toEqual(await colours())
  await page.locator('[data-track="voice.whisper"]').click()
  await expect(page.locator('[data-track="voice.whisper"]')).toHaveAttribute('aria-pressed', 'false')
  expect((await voiceTrack(page)).voice && 'whisper' in (await voiceTrack(page)).voice!).toBe(false)

  // Breathe: the voice sounds with no key down until pressed again
  const breathe = page.locator('[data-track="voice.breathe"]')
  await expect(breathe).toHaveText('Breathe')
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 })
  await expect(breathe).toHaveText('Stop breathing')
  expect(await breathing(page)).toBe(true)
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'false')
  expect(await breathing(page)).toBe(false)

  // the vowel map: its own page, loaded when opened
  await page.waitForLoadState('networkidle')
  expect(map, 'the vowel map loads only when its page is opened').toEqual([])
  await page.getByRole('group', { name: 'Voice control pages' }).getByRole('button', { name: 'Vowels', exact: true }).click()
  const pad = page.locator('[data-track="voice.vowel_map"]')
  await expect(pad).toBeVisible()
  expect(map.length).toBe(1)
  await expect.poll(() => pad.locator('.vowel-map-vowel').count(), { timeout: 60_000 }).toBeGreaterThan(8)
  await expect(pad).toHaveAttribute('aria-valuetext', /^Nearest vowel \S+$/, { timeout: 60_000 })

  // dragging onto a vowel moves the mouth there, and the song keeps it
  const dragTo = async (ipa: string): Promise<Record<string, number>> => {
    await pad.scrollIntoViewIfNeeded()
    const at = await pad.locator('.vowel-map-vowel', { hasText: new RegExp(`^${ipa}$`) }).boundingBox()
    const box = (await pad.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(at!.x + at!.width / 2, at!.y + at!.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => (await voiceTrack(page)).voice?.play?.artic?.tbX).toBeDefined()
    return (await voiceTrack(page)).voice!.play!.artic!
  }
  const front = await dragTo('i')
  await expect(pad).toHaveAttribute('aria-valuetext', 'Nearest vowel i', { timeout: 30_000 })
  const back = await dragTo('u')
  await expect(pad).toHaveAttribute('aria-valuetext', 'Nearest vowel u', { timeout: 30_000 })
  // the tongue goes back for u and forward for i
  expect(back.tbX).toBeLessThan(front.tbX)
  expect(back.lipProt).toBeGreaterThan(front.lipProt)

  // the arrow keys move it too, and keep the focus on the map
  await pad.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await voiceTrack(page)).voice?.play?.artic?.tbX).not.toBe(back.tbX)
  await expect(page.locator('[data-track="voice.vowel_map"]')).toBeFocused()
})

test('speech typed as IPA: said as written, with a notice of the symbols it skips', async ({ page }) => {
  test.setTimeout(180_000)
  await newVoice(page)
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await page.getByRole('group', { name: 'What this clip does' }).getByRole('button', { name: 'Speak', exact: true }).click()
  const words = page.locator('[data-track="voice.speech_text"]')
  const read = page.locator('.voice-speech-read')
  const notice = page.locator('.voice-speech-skipped')
  await expect(read).toHaveText(/^\/.+\/$/, { timeout: 60_000 })
  await expect(notice).toBeHidden()

  await page.locator('[data-track="voice.speech_ipa"]').click()
  await expect(page.locator('[data-track="voice.speech_ipa"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-track="voice.speech_lang_en"]')).toHaveAttribute('aria-pressed', 'false')
  await expect(words).toHaveAttribute('aria-label', 'IPA to speak')
  expect((await voiceTrack(page)).clips[0].speech?.ipa).toBe(true)

  // one symbol it has no sound for: the rest is said, and the notice names it
  await words.fill('ˈhɛloʊ ʘ')
  await words.press('ControlOrMeta+Enter')
  await expect(read).toHaveText('/hˈɛloʊ/', { timeout: 60_000 })
  await expect(notice).toBeVisible()
  await expect(notice).toHaveText('Not said: ʘ')
  expect((await voiceTrack(page)).clips[0].speech).toMatchObject({ text: 'ˈhɛloʊ ʘ', ipa: true })

  // only symbols it cannot say: a plain line and the notice, not silence
  await words.fill('ʘ ǀ')
  await words.press('ControlOrMeta+Enter')
  await expect(read).toHaveText('Nothing to say: the voice has no sound for these symbols.', { timeout: 60_000 })
  await expect(notice).toHaveText('Not said: ʘ ǀ')

  // a language reads the words as words again
  await page.locator('[data-track="voice.speech_lang_en"]').click()
  await expect(page.locator('[data-track="voice.speech_ipa"]')).toHaveAttribute('aria-pressed', 'false')
  expect((await voiceTrack(page)).clips[0].speech?.ipa).toBeUndefined()
  await expect(notice).toBeHidden()
})
