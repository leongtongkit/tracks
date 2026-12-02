import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, openStudio, test, waitForStudio } from './fixtures'

// The studio says only what is true about whether the open song is kept: the line at the bottom right with Autosave
// off and after the open song is deleted, the Songs window's list as a song is kept for the first time, Open on a new
// empty song (no "Replace the current song?" question), and the confirm card's Cancel in every language.

interface App {
  project: { name: string; tracks: { id: string; clips: { notes: unknown[] }[] }[] }
  addClip(trackId: string, start: number, length: number): { notes: unknown[] } | null
  emit(...what: string[]): void
}
const SAVED = 'Saved in this browser. Download a backup.'
const words = (lang: string): Record<string, string> => (lang === 'en' ? {} : JSON.parse(readFileSync(`src/i18n/locales/${lang}.json`, 'utf8')))

const app = (page: Page): Promise<{ name: string; withClips: number }> => page.evaluate(() => {
  const p = (window as unknown as { __tracksApp: App }).__tracksApp.project
  return { name: p.name, withClips: p.tracks.filter(t => t.clips.length).length }
})
const kept = (page: Page): Promise<string[]> => page.evaluate(() =>
  ((JSON.parse(localStorage.getItem('tracks.songs.v1') || '{}').songs || []) as { name: string }[]).map(s => s.name).sort())
const line = (page: Page) => page.locator('.backup-notice')
const replaceQuestion = (page: Page) => page.getByRole('dialog', { name: 'Replace the current song?' })

/** A clip with four notes on the open song, and a name if given (works in any language). */
async function addNotes(page: Page, name?: string): Promise<void> {
  await page.evaluate(n => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    a.addClip(a.project.tracks[1].id, 0, 4)!.notes = [0, 1, 2, 3].map(start => ({ start, dur: 1, pitch: 60 + start * 2, vel: 0.8 }))
    if (n) a.project.name = n
    a.emit('clips', 'project')
  }, name)
}

/** New empty song from the Songs window, through whatever question it asks first (by control id, any language). */
async function newEmptySong(page: Page): Promise<void> {
  await page.locator('.song-name').click()
  await page.locator('.songs-card [data-track="menu.song_start"]').first().click()
  const card = page.locator('.replace-card')
  if (await card.isVisible()) await card.locator('button').first().click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await expect(page.locator('.songs-card')).toBeHidden()
}

async function setAutosave(page: Page, on: boolean): Promise<void> {
  await page.locator('[data-track="toolbar.settings"]').click()
  await page.locator('[data-track="settings.autosave"]').selectOption(String(on))
  await page.locator('[data-track="settings.close"]').click()
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

test('with Autosave off the line says so; turned back on, the song is kept at once and the line says Saved', async ({ page }) => {
  await openStudio(page)
  await expect(line(page)).toHaveText(SAVED)
  await newEmptySong(page)
  await setAutosave(page, false)
  await expect(line(page)).toHaveText('Autosave is off. Download a backup.')

  // a song made now is not kept, and the line goes on saying so; its backup link still gives the song
  await addNotes(page, 'Not kept')
  await page.waitForTimeout(1500) // past the autosave delay
  expect(await kept(page)).toEqual([])
  await expect(line(page)).toHaveText('Autosave is off. Download a backup.')
  const [backup] = await Promise.all([page.waitForEvent('download'), line(page).locator('[data-track="toolbar.backup"]').click()])
  expect(backup.suggestedFilename()).toBe('Not-kept.tracks.json')

  // a visit that starts with Autosave off says so from the start
  await page.reload()
  await waitForStudio(page)
  await expect(line(page)).toHaveText('Autosave is off. Download a backup.')

  // back on: the song is kept at once, so the line is true as soon as it shows
  await addNotes(page, 'Kept now')
  await setAutosave(page, true)
  await expect(line(page)).toHaveText(SAVED)
  expect(await kept(page)).toEqual(['Kept now'])
})

test('deleting the open song asks first and says it stays open but is not kept; the line then says so', async ({ page }) => {
  await openStudio(page)
  await newEmptySong(page)
  await addNotes(page, 'Open one')
  await expect.poll(() => kept(page)).toEqual(['Open one'])
  await expect(line(page)).toHaveText(SAVED)

  await page.locator('.song-name').click()
  const songs = page.getByRole('dialog', { name: 'Songs' })
  await songs.locator('.songs-row', { hasText: 'Open one (open now)' }).getByRole('button', { name: 'Delete', exact: true }).click()
  const question = page.getByRole('dialog', {
    name: '“Open one” is the song open now. Delete it from this browser? It stays open, but it is no longer kept here. This cannot be undone.',
  })
  await question.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(songs.locator('.songs-title')).toHaveCount(0)
  await expect(line(page)).toHaveText('Not kept in this browser. Download a backup.')
  expect(await app(page)).toEqual({ name: 'Open one', withClips: 1 }) // it stays open

  // changes after the delete do not put it back in the list, and the line stays true
  await songs.locator('.songs-name').fill('Still open')
  await page.waitForTimeout(1500)
  expect(await kept(page)).toEqual([])
  await expect(line(page)).toHaveText('Not kept in this browser. Download a backup.')
  await page.keyboard.press('Escape')

  // the next song is kept again, and the line says Saved (the deleted one was not kept, so it asks Save first / Replace)
  await page.locator('.song-name').click()
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await replaceQuestion(page).getByRole('button', { name: 'Replace', exact: true }).click()
  await expect(line(page)).toHaveText(SAVED)
  await addNotes(page, 'Next one')
  await expect.poll(() => kept(page)).toEqual(['Next one'])
})

test('with the Songs window open, a song kept for the first time joins My songs in this browser', async ({ page }) => {
  await openStudio(page)
  await newEmptySong(page)
  await page.locator('.song-name').click()
  const songs = page.getByRole('dialog', { name: 'Songs' })
  await expect(songs.locator('.songs-empty')).toBeVisible()
  await addNotes(page)
  await songs.locator('.songs-name').fill('First idea')
  await expect(songs.locator('.songs-title')).toHaveText(['First idea (open now)'])
  await expect(songs.locator('.songs-empty')).toHaveCount(0)
  await expect(songs.locator('.songs-name')).toBeFocused() // the list redraw leaves the name box as it was
  expect(await kept(page)).toEqual(['First idea'])
})

test('Open on a new empty song opens the file without asking; a song with content still asks', async ({ page }) => {
  await openStudio(page)
  await newEmptySong(page)
  await addNotes(page, 'From a file')
  const [backup] = await Promise.all([page.waitForEvent('download'), line(page).locator('[data-track="toolbar.backup"]').click()])
  const file = (await backup.path())!

  // a new, empty song: the file opens straight away
  await newEmptySong(page)
  expect(await app(page)).toEqual({ name: 'Untitled', withClips: 0 })
  let [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-track="toolbar.open"]').click()])
  await chooser.setFiles(file)
  await expect.poll(() => app(page)).toEqual({ name: 'From a file', withClips: 1 })
  await expect(replaceQuestion(page)).toHaveCount(0)

  // a song with content: the question comes, and Cancel keeps the song
  ;[chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-track="toolbar.open"]').click()])
  await chooser.setFiles(file)
  await expect(replaceQuestion(page)).toBeVisible()
  await replaceQuestion(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(replaceQuestion(page)).toHaveCount(0)

  // a sheet music file (.abc) on a new, empty song opens without the question too
  await newEmptySong(page)
  ;[chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-track="toolbar.open"]').click()])
  await chooser.setFiles({ name: 'tune.abc', mimeType: 'text/plain', buffer: Buffer.from('X:1\nT:Little tune\nM:4/4\nL:1/4\nK:C\nCDEF|GABc|\n') })
  await expect.poll(async () => (await app(page)).withClips).toBeGreaterThan(0)
  await expect(replaceQuestion(page)).toHaveCount(0)
})

for (const { lang, locale } of [
  { lang: 'en', locale: 'en-US' },
  { lang: 'fr', locale: 'fr-FR' },
  { lang: 'pt-BR', locale: 'pt-BR' },
  { lang: 'ja', locale: 'ja-JP' },
  { lang: 'de', locale: 'de-DE' },
  { lang: 'es', locale: 'es-ES' },
] as const) {
  test.describe(`${lang} browser`, () => {
    test.use({ locale })

    test(`the confirm card's Cancel is in ${lang}`, async ({ page }) => {
      const w = words(lang)
      const say = (s: string): string => w[s] ?? s
      await openStudio(page)
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe(lang)
      await newEmptySong(page)
      await addNotes(page, 'Kept song')
      await expect.poll(() => kept(page)).toEqual(['Kept song'])
      // a kept song gets the short question: its two buttons are in the page's language
      await page.locator('.song-name').click()
      await page.locator('.songs-card [data-track="menu.song_start"]').first().click()
      const card = page.locator('.replace-card')
      await expect(card.locator('button')).toHaveText([say('Start new'), say('Cancel')])
      await card.getByRole('button', { name: say('Cancel'), exact: true }).click()
      await expect(card).toHaveCount(0)
      expect((await app(page)).name).toBe('Kept song')
    })
  })
}
