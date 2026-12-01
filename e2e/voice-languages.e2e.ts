import { expect, openSongsPanel, openStudio, test } from './fixtures'
import type { Page } from '@playwright/test'

// A singing voice reads Latin-script words as English unless TR is chosen, and Chinese characters
// only after the Mandarin word list is fetched (once, and only then). The app's own language never
// changes how the words are read.

const MANDARIN = /mandarin[^/]*\.gz/
const TURKISH = 'Merhaba, ben havadan yapılmış bir sesim.'
const CHINESE = '长亭外，古道边'

async function newVoiceClip(page: Page, add = '+ Singing voice'): Promise<void> {
  await page.getByRole('button', { name: add }).click()
  await page.locator('.bottom-tabs button').nth(1).waitFor()
}

const lyricsBox = (page: Page) => page.locator('[data-track="voice.lyrics"]')
async function type(page: Page, text: string): Promise<void> {
  const box = lyricsBox(page)
  await box.fill(text)
  await box.press('Enter')
}
const sung = (page: Page) => page.locator('.voice-sung')

test('Latin words read as English or Turkish, Chinese loads its word list once', async ({ page, context }) => {
  test.setTimeout(150_000)
  const mandarin: string[] = []
  context.on('request', r => { if (MANDARIN.test(r.url())) mandarin.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForLoadState('networkidle')
  expect(mandarin, 'a fresh studio does not fetch the Mandarin list').toEqual([])

  await newVoiceClip(page)
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const en = page.locator('[data-track="voice.lang_en"]')
  const tr = page.locator('[data-track="voice.lang_tr"]')
  await expect(page.getByRole('group', { name: 'Language of the words' })).toBeVisible()
  await expect(en).toHaveAttribute('aria-pressed', 'true')
  await expect(tr).toHaveAttribute('aria-pressed', 'false')

  await type(page, TURKISH)
  await expect(sung(page)).toContainText('Sings:', { timeout: 60_000 })
  const english = await sung(page).innerText()
  await tr.click()
  await expect(tr).toHaveAttribute('aria-pressed', 'true')
  await expect(en).toHaveAttribute('aria-pressed', 'false')
  await expect(sung(page)).not.toHaveText(english, { timeout: 60_000 })
  expect(mandarin, 'Turkish words do not fetch the Mandarin list').toEqual([])

  await type(page, CHINESE)
  await expect(sung(page)).toContainText('长', { timeout: 60_000 })
  await expect(sung(page)).toContainText('边')
  expect(mandarin).toHaveLength(1)
  await type(page, '古道边')
  await expect(sung(page)).not.toContainText('长')
  expect(mandarin, 'the list is fetched once').toHaveLength(1)
})

test('Chinese words that cannot be loaded show an error, not silence', async ({ page, context }) => {
  test.setTimeout(150_000)
  await context.route(MANDARIN, route => route.fulfill({ status: 404, body: 'gone' }))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await newVoiceClip(page)
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await type(page, CHINESE)
  await expect(page.locator('.voice-hint')).toContainText('Chinese words could not be loaded', { timeout: 60_000 })
})

test('the app in French still reads Latin words as English until TR is pressed', async ({ page }) => {
  test.setTimeout(150_000)
  await openStudio(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await Promise.all([page.waitForEvent('load'), page.getByRole('combobox', { name: 'Language' }).selectOption('fr')])
  await expect(page.locator('.transport-bar')).toBeVisible()
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await newVoiceClip(page, '+ Voix chantée')
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Langue des paroles' })).toBeVisible()
  await expect(page.locator('[data-track="voice.lang_en"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-track="voice.lang_tr"]')).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(() => (window as unknown as { __tracksApp: { project: { tracks: { voice?: { lang?: string } }[] } } }).__tracksApp.project.tracks.find(t => t.voice)?.voice?.lang)).toBeUndefined()
})
