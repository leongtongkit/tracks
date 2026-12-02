import { readFile } from 'node:fs/promises'
import type { Download, Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, TRACKS_URL } from './fixtures'

// The saving and backups how-to: a video and a table on the help page in every language, right after the
// editing clips section, one usage count per viewing (help.video.saving), and the Songs window, the
// "Saved in this browser" line, Download a backup, Save and Open doing what the table says.

const VIDEO = '/media/saving-howto.mp4'
const CUES = 9
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

type Call = { name: string; props: Record<string, unknown> }

test('help shows the saving and backups video and table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#saving-backups')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#saving-backups video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.saving')
  await expect(video).toHaveAttribute('poster', '/media/saving-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/saving-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/saving-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/saving-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(CUES)

  // every language: the section comes after the editing clips one, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#saving-backups'), path).toBe(toc.indexOf('#clips') + 1)
    await expect(page.locator('#saving-backups video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#saving-backups table tr'), path).toHaveCount(10)
    expect(await page.locator('#clips + section').getAttribute('id'), path).toBe('saving-backups')
  }
})

test('a viewing of the saving and backups video counts once as help.video.saving', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#saving-backups')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#saving-backups video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.saving'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.saving'])
})

interface App {
  project: { name: string; tracks: { id: string; clips: { notes: unknown[] }[] }[] }
  addClip(trackId: string, start: number, length: number): { notes: unknown[] } | null
  emit(...what: string[]): void
}
const app = (page: Page): Promise<{ name: string; withClips: number }> => page.evaluate(() => {
  const p = (window as unknown as { __tracksApp: App }).__tracksApp.project
  return { name: p.name, withClips: p.tracks.filter(t => t.clips.length).length }
})
const kept = (page: Page): Promise<string[]> => page.evaluate(() =>
  ((JSON.parse(localStorage.getItem('tracks.songs.v1') || '{}').songs || []) as { name: string }[]).map(s => s.name).sort())
const fileOf = async (d: Download): Promise<{ name: string; tracks: { clips: unknown[] }[] }> => JSON.parse(await readFile((await d.path())!, 'utf8'))

test('the Songs window, Download a backup, Save and Open do what the table says', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  await expect(page.locator('.backup-notice')).toHaveText('Saved in this browser. Download a backup.')

  // a song with a clip, kept in this browser as you work
  let songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    a.addClip(a.project.tracks[1].id, 0, 4)!.notes = [0, 1, 2, 3].map(start => ({ start, dur: 1, pitch: 60 + start * 2, vel: 0.8 }))
    a.emit('clips')
  })
  await expect.poll(() => kept(page)).toEqual(['Untitled'])

  // the song name next to the logo opens the Songs window; Song name renames it; Esc closes the window
  await page.locator('.song-name').click()
  songs = page.getByRole('dialog', { name: 'Songs' })
  await expect(songs).toBeVisible()
  await songs.locator('.songs-name').fill('Morning idea')
  await expect(page.locator('.song-name')).toHaveText('Morning idea')
  await expect(songs.locator('.songs-title')).toHaveText(['Morning idea (open now)'])
  await page.keyboard.press('Escape')
  await expect(songs).toBeHidden()
  await expect.poll(() => kept(page)).toEqual(['Morning idea'])

  // Download a backup and Save give the same .tracks.json file, named after the song
  const [backup] = await Promise.all([page.waitForEvent('download'), page.locator('.backup-notice [data-track="toolbar.backup"]').click()])
  const [saved] = await Promise.all([page.waitForEvent('download'), page.locator('[data-track="toolbar.save"]').click()])
  expect([backup.suggestedFilename(), saved.suggestedFilename()]).toEqual(['Morning-idea.tracks.json', 'Morning-idea.tracks.json'])
  const file = await fileOf(backup)
  expect(file.name).toBe('Morning idea')
  expect(file.tracks.filter(t => t.clips.length).length).toBe(1)
  expect(await fileOf(saved)).toEqual(file)

  // New empty song: the song you had stays in the list
  songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const question = page.getByRole('dialog', { name: 'Start a new song? “Morning idea” stays in My songs in this browser.' })
  await question.getByRole('button', { name: 'Start new', exact: true }).click()
  expect(await app(page)).toEqual({ name: 'Untitled', withClips: 0 })
  expect(await kept(page)).toEqual(['Morning idea'])

  // Delete beside a song removes it after you confirm
  songs = await openSongsPanel(page)
  await songs.locator('.songs-row', { hasText: 'Morning idea' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete “Morning idea” from this browser? This cannot be undone.' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(songs.locator('.songs-title')).toHaveCount(0)
  expect(await kept(page)).toEqual([])
  await songs.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(songs).toBeHidden()

  // Open in the toolbar brings the song back from the backup file
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-track="toolbar.open"]').click()])
  await chooser.setFiles((await backup.path())!)
  await page.getByRole('dialog', { name: 'Replace the current song?' }).getByRole('button', { name: 'Replace', exact: true }).click()
  await expect.poll(() => app(page)).toEqual({ name: 'Morning idea', withClips: 1 })
  await expect.poll(() => kept(page)).toEqual(['Morning idea'])

  // Open beside a kept song switches to it; the one you had stays in the list
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    a.project.name = 'Old sketch'
    a.emit('project')
  })
  await expect.poll(() => kept(page)).toEqual(['Old sketch'])
  songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: 'Start new', exact: true }).click()
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    a.project.name = 'Second song'
    a.addClip(a.project.tracks[0].id, 0, 4)!.notes = [{ start: 0, dur: 1, pitch: 36, vel: 0.9 }]
    a.emit('clips', 'project')
  })
  await expect.poll(() => kept(page)).toEqual(['Old sketch', 'Second song'])
  songs = await openSongsPanel(page)
  await songs.locator('.songs-row', { hasText: 'Old sketch' }).getByRole('button', { name: 'Open', exact: true }).click()
  await page.getByRole('dialog', { name: 'Open this song? “Second song” stays in My songs in this browser.' }).getByRole('button', { name: 'Open song', exact: true }).click()
  expect((await app(page)).name).toBe('Old sketch')
  expect(await kept(page)).toEqual(['Old sketch', 'Second song'])
})
