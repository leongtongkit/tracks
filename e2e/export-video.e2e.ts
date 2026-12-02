import { readFile } from 'node:fs/promises'
import type { Download, Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, TRACKS_URL } from './fixtures'

// The exporting and sharing how-to: a video and a table on the help page in every language, right after
// the sheet music section, one usage count per viewing (help.video.export), and the exports and the Share
// window the table names. WAV with its share offer, M4A / Opus and the CHIMERA plugin files have their own
// tests (export-share-backup, export-m4a-opus, voice).

const VIDEO = '/media/export-howto.mp4'
const CUES = 10
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

type Call = { name: string; props: Record<string, unknown> }

test('help shows the exporting and sharing video and table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#export-share')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#export-share video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.export')
  await expect(video).toHaveAttribute('poster', '/media/export-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/export-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/export-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/export-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(CUES)

  // every language: the section comes after the sheet music one, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#export-share'), path).toBe(toc.indexOf('#sheet-music') + 1)
    await expect(page.locator('#export-share video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#export-share table tr'), path).toHaveCount(10)
    expect(await page.locator('#sheet-music + section').getAttribute('id'), path).toBe('export-share')
  }
})

test('a viewing of the exporting and sharing video counts once as help.video.export', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#export-share')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#export-share video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.export'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.export'])
})

interface App {
  project: { tracks: { id: string }[] }
  addClip(trackId: string, start: number, length: number): { notes: unknown[] } | null
  emit(...what: string[]): void
}
const head = async (d: Download, n = 12): Promise<Buffer> => (await readFile((await d.path())!)).subarray(0, n)
const downloadOf = async (page: Page, name: string): Promise<Download> => {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name, exact: true }).click()])
  return d
}

test('MP3, Stems, MIDI and the Share window do what the table says', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    const w = window as unknown as { __copied: string[] }
    w.__copied = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text: string) => { w.__copied.push(text); return Promise.resolve() } } })
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App }).__tracksApp
    const clip = a.addClip(a.project.tracks[1].id, 0, 4)!
    clip.notes = [0, 1, 2, 3].map(start => ({ start, dur: 1, pitch: 60 + start * 2, vel: 0.8 }))
    a.emit('clips')
  })
  await expect(page.locator('.clip')).toHaveCount(1)

  // MP3: a smaller file of the song
  const mp3 = await downloadOf(page, 'MP3')
  expect(mp3.suggestedFilename()).toMatch(/\.mp3$/)
  const m = await head(mp3, 3)
  expect(m.toString('latin1') === 'ID3' || (m[0] === 0xff && (m[1] & 0xe0) === 0xe0)).toBe(true)
  // Stems: each track that has clips as its own WAV (here only Keys)
  const stem = await downloadOf(page, 'Stems')
  expect(stem.suggestedFilename()).toMatch(/-Keys\.wav$/)
  const w = await head(stem)
  expect([w.subarray(0, 4).toString(), w.subarray(8, 12).toString()]).toEqual(['RIFF', 'WAVE'])
  await expect(page.getByRole('button', { name: 'Stems', exact: true })).toBeEnabled()
  // MIDI: the notes as a standard MIDI file
  const midi = await downloadOf(page, 'MIDI')
  expect(midi.suggestedFilename()).toMatch(/\.mid$/)
  expect((await head(midi, 4)).toString()).toBe('MThd')

  // Share: the link is copied, the window shows it and the embed code; Copy embed code copies the player
  await page.locator('[data-track="toolbar.share"]').click()
  const dialog = page.getByRole('dialog', { name: 'Share song' })
  await expect(dialog).toBeVisible()
  const link = await dialog.locator('[data-track="menu.share_link"]').inputValue()
  expect(link.startsWith(TRACKS_URL + '/studio#')).toBe(true)
  const embed = await dialog.locator('[data-track="menu.share_embed"]').inputValue()
  expect(embed).toContain('<iframe')
  expect(embed).toContain(TRACKS_URL + '/embed#')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([link])
  await dialog.getByRole('button', { name: 'Copy embed code' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([link, embed])
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})
