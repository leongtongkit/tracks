import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, songState, test, TRACKS_URL, waitForStudio } from './fixtures'

// Phase 16 of the CHIMERA parity plan: /studio?show=<id> opens the show hosted at /shows/<id>/, as the site opens
// ?show=<id>, through the Songs panel's own show import. An unknown id or a broken folder says so plainly and leaves
// the studio as it was, and a song in progress is never replaced without the usual question.

type Win = Window & { __tracksApp: any }
test.beforeEach(async ({ context }) => { await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9')) })

const kinds = (page: Page) => page.evaluate(() => (window as unknown as Win).__tracksApp.project.tracks.map((t: any) => `${t.kind}:${t.name}`))
const seek = (page: Page, beat: number) => page.evaluate(b => (window as unknown as Win).__tracksApp.transport.setPosition(b), beat)
const showTab = (page: Page) => page.locator('[data-track="clip.panel.show"]')

test('a show link opens the hosted demo: its voices, the Show tab, syllables in time, and it plays', async ({ page }) => {
  test.setTimeout(120_000)
  await openStudio(page, '/studio?show=demo')
  await expect(showTab(page)).toBeVisible({ timeout: 30_000 })
  expect(new URL(page.url()).search).toBe('') // a reload does not open it again
  expect(await kinds(page)).toEqual(['synth:Bass', 'synth:Keys', 'synth:Lead', 'synth:Pad', 'voice:Lower', 'voice:Upper', 'audio:Demo duet'])
  expect(await page.evaluate(() => (window as unknown as Win).__tracksApp.project.bpm)).toBe(120)
  await showTab(page).click()
  await expect(page.locator('.duet-head')).toHaveCount(2)
  // 120 bpm, t0 0.3 s: Lower's notes last 0.5 s and Upper's 0.75 s, so beats 1 to 4 (0.5 to 2 s) fall in these syllables
  const syllables = page.locator('.duet-head-syllable')
  for (const [beat, lower, upper] of [[1, 'do', 'so'], [2, 're', 'so'], [3, 'mi', 'la'], [4, 'fa', 'ti']] as const) {
    await seek(page, beat)
    await expect(syllables.nth(0)).toHaveText(lower, { timeout: 5_000 })
    await expect(syllables.nth(1)).toHaveText(upper)
  }
  // it plays: the mix sounds and the syllables move with the transport
  await seek(page, 0)
  await page.locator('.transport-play').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).__tracksApp.song?.masterPeak() ?? 0), { timeout: 15_000 }).toBeGreaterThan(0.01)
  await expect(syllables.nth(1)).toHaveText('ti', { timeout: 10_000 })
  await page.locator('.transport-play').click()
})

test('an unknown show or a broken one says so plainly and leaves the studio as it was', async ({ page }) => {
  test.setTimeout(90_000)
  await openStudio(page)
  const before = await songState(page)
  const toast = page.locator('.toast')
  await page.goto(TRACKS_URL + '/studio?show=nope')
  await Promise.all([expect(toast).toHaveText('There is no show called “nope”.', { timeout: 15_000 }), waitForStudio(page)])
  expect(await songState(page)).toEqual(before)
  await expect(showTab(page)).toHaveCount(0)
  // a folder whose show.json names a file that is not there
  await page.route('**/shows/broken/show.json', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ title: 'B', audio: 'gone.wav', voices: [{ name: 'A' }] }) }))
  await page.goto(TRACKS_URL + '/studio?show=broken')
  await Promise.all([expect(toast).toHaveText('The show “broken” could not open: a file in it is missing or unreadable.', { timeout: 15_000 }), waitForStudio(page)])
  expect(await songState(page)).toEqual(before)
  await expect(showTab(page)).toHaveCount(0)
})

test('a show link never replaces a song in progress without asking', async ({ page }) => {
  test.setTimeout(120_000)
  await openStudio(page)
  const panel = await openSongsPanel(page)
  await panel.getByRole('button', { name: 'New empty song', exact: true }).click()
  const lane = (await page.locator('.lane').nth(1).boundingBox())!
  await page.mouse.dblclick(lane.x + 60, lane.y + lane.height / 2)
  const roll = (await page.locator('.proll-scroll').boundingBox())!
  await page.mouse.click(roll.x + 200, roll.y + roll.height / 2)
  const songs = await openSongsPanel(page)
  await songs.getByRole('textbox', { name: 'Song name' }).fill('Work in progress')
  await songs.getByRole('button', { name: 'Close', exact: true }).first().click()
  const mine = await songState(page)
  expect(mine.noteCount).toBeGreaterThan(0)
  const ask = page.getByRole('dialog', { name: 'Start a new song? “Work in progress” stays in My songs in this browser.' })
  // the question comes up over the start screen; a press on it also starts the audio, as any press does
  // Cancel: the song stays open as it was, and no show opens
  await page.goto(TRACKS_URL + '/studio?show=demo')
  await ask.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 30_000 })
  await waitForStudio(page)
  expect(await songState(page)).toEqual(mine)
  await expect(showTab(page)).toHaveCount(0)
  // Start new: the show opens, and the song is still in My songs
  await page.goto(TRACKS_URL + '/studio?show=demo')
  await ask.getByRole('button', { name: 'Start new', exact: true }).click({ timeout: 30_000 })
  await waitForStudio(page)
  await expect(showTab(page)).toBeVisible({ timeout: 30_000 })
  const list = await openSongsPanel(page)
  await expect(list.locator('.songs-title')).toContainText(['Work in progress'])
})
