import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, TRACKS_URL } from './fixtures'

// The drums and patterns how-to: a video and a table on the help page in every language, right after the
// saving and backups section, one usage count per viewing (help.video.drums), and every gesture in the
// table doing in the studio what the table says.

const VIDEO = '/media/drums-howto.mp4'
const CUES = 11
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

type Call = { name: string; props: Record<string, unknown> }

test('help shows the drums and patterns video and table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#drums-and-patterns')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#drums-and-patterns video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.drums')
  await expect(video).toHaveAttribute('poster', '/media/drums-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/drums-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/drums-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/drums-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(CUES)

  // every language: the section comes after the saving and backups one, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#drums-and-patterns'), path).toBe(toc.indexOf('#saving-backups') + 1)
    await expect(page.locator('#drums-and-patterns video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#drums-and-patterns table tr'), path).toHaveCount(9)
    expect(await page.locator('#saving-backups + section').getAttribute('id'), path).toBe('drums-and-patterns')
  }
})

test('a viewing of the drums and patterns video counts once as help.video.drums', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#drums-and-patterns')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#drums-and-patterns video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.drums'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.drums'])
})

interface App {
  project: { tracks: { id: string; kind: string; clips: { start: number; length: number; notes: { start: number; pitch: number }[] }[] }[] }
  armedTrackId: string | null
  transport: { playing: boolean }
  liveNoteOn(pitch: number, vel?: number): void
}
const drums = (page: Page): Promise<{ armed: boolean; clips: number[][]; hits: number[][] } | null> => page.evaluate(() => {
  const a = (window as unknown as { __tracksApp: App }).__tracksApp
  const t = a.project.tracks.find(x => x.kind === 'drums')
  if (!t) return null
  return {
    armed: a.armedTrackId === t.id,
    clips: t.clips.map(c => [c.start, c.length]),
    hits: (t.clips[0]?.notes ?? []).map(n => [n.pitch, n.start]).sort((x, y) => x[1] - y[1] || x[0] - y[0]),
  }
})

test('every gesture in the drums table does in the studio what the table says', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.clip')).toHaveCount(0)
  expect(await drums(page)).toBeNull()

  // + Drums: a drum track, armed
  await page.locator('[data-track="track.add.drums"]').click()
  await expect.poll(() => drums(page)).toEqual({ armed: true, clips: [], hits: [] })

  // Double-click the drum track's lane: a one-bar clip there, shown as squares in the Clip tab
  const lane = page.locator('.lane').nth(4)
  const box = (await lane.boundingBox())!
  await page.mouse.dblclick(box.x + 6, box.y + box.height / 2)
  await expect.poll(async () => (await drums(page))!.clips).toEqual([[0, 4]])
  const grid = page.locator('.sgrid-grid')
  await expect(grid).toBeVisible()
  await expect(page.locator('.sgrid-name')).toHaveCount(14)
  await expect(page.locator('.sgrid-name').first()).toHaveText('Kick')
  await expect(page.locator('[data-track="clip.step_bar"]')).toHaveCount(0)

  // Click a square: a hit on that step; click it again: gone
  const cell = (label: string, bar: number, step: number) => page.getByRole('button', { name: `${label}, bar ${bar}, step ${step}`, exact: true })
  await cell('Kick', 1, 1).click()
  await cell('Snare', 1, 5).click()
  await cell('Kick', 1, 9).click()
  await expect.poll(async () => (await drums(page))!.hits).toEqual([[36, 0], [38, 1], [36, 2]])
  await cell('Kick', 1, 9).click()
  await expect.poll(async () => (await drums(page))!.hits).toEqual([[36, 0], [38, 1]])

  // Click a drum's name: no hit added
  await page.locator('.sgrid-name', { hasText: /^Snare$/ }).click()
  await page.waitForTimeout(300)
  expect((await drums(page))!.hits).toEqual([[36, 0], [38, 1]])

  // Drag a clip's right edge: longer; then the Bar buttons show the second bar
  const clip = (await lane.locator('.clip').first().boundingBox())!
  await page.mouse.move(clip.x + clip.width - 3, clip.y + clip.height / 2); await page.mouse.down()
  await page.mouse.move(clip.x + 2 * clip.width - 3, clip.y + clip.height / 2, { steps: 12 }); await page.mouse.up()
  await expect.poll(async () => (await drums(page))!.clips).toEqual([[0, 8]])
  const bars = page.locator('[data-track="clip.step_bar"]')
  await expect(bars).toHaveText(['1', '2'])
  await bars.nth(1).click()
  await expect(bars.nth(1)).toHaveClass(/seg-on/)
  await cell('Kick', 2, 1).click()
  await expect.poll(async () => (await drums(page))!.hits).toEqual([[36, 0], [38, 1], [36, 4]])

  // Grid / Piano roll: the same clip in the roll, then back to the squares
  await page.locator('[data-track="clip.drum_view.roll"]').click()
  await expect(page.locator('.proll-scroll')).toBeVisible()
  await expect(grid).toBeHidden()
  await page.locator('[data-track="clip.drum_view.grid"]').click()
  await expect(grid).toBeVisible()

  // A to J and Q to U play the armed drum track; each pad on the Instrument tab shows its key
  await page.locator('[data-track="clip.panel.instrument"]').click()
  await expect(page.locator('.drum-pads-grid .pad-key')).toHaveText(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U'])
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: App & { __played: number[] } }).__tracksApp
    a.__played = []
    const on = a.liveNoteOn.bind(a)
    a.liveNoteOn = (pitch, vel) => { a.__played.push(pitch); on(pitch, vel) }
  })
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (const key of ['a', 's', 'f', 'q', 'u']) await page.keyboard.press(key)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp: { __played: number[] } }).__tracksApp.__played))
    .toEqual([36, 38, 42, 48, 75])

  // Space plays and stops the song; the hits stay as they were
  await page.keyboard.press('Space')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.transport.playing)).toBe(true)
  await page.keyboard.press('Space')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.transport.playing)).toBe(false)
  expect((await drums(page))!.hits).toEqual([[36, 0], [38, 1], [36, 4]])
})
