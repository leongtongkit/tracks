import type { Page } from '@playwright/test'
import { expect, openStudio, test, TRACKS_URL } from './fixtures'

// The sheet music how-to: a video and a key table on the help page in every language, a link from the
// studio's shortcut sheet, one usage count per viewing (help.video.sheet), and every key in the table
// doing in the editor what the table says.

const VIDEO = '/media/sheet-howto.mp4'
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

type Call = { name: string; props: Record<string, unknown> }

test('help shows the sheet music video and key table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#sheet-music')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#sheet-music video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.sheet')
  await expect(video).toHaveAttribute('poster', '/media/sheet-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/sheet-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  await expect(page.locator('#sheet-music a[href="/sheet-music"]')).toHaveCount(1)
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  expect((await request.get(TRACKS_URL + '/media/sheet-howto-poster.jpg')).status()).toBe(200)
  const vtt = await request.get(TRACKS_URL + '/media/sheet-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(11)

  // every language: the section comes after Basic controls, in the contents and on the page
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#sheet-music'), path).toBe(toc.indexOf('#mixing-effects') + 1)
    await expect(page.locator('#sheet-music video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#sheet-music table tr'), path).toHaveCount(13)
    expect(await page.locator('#mixing-effects + section').getAttribute('id'), path).toBe('sheet-music')
  }
})

test('a viewing of the sheet music video counts once as help.video.sheet', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#sheet-music')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#sheet-music video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.sheet'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.sheet'])
})

test('the studio shortcut sheet links to the how-to videos, then the full guide', async ({ page }) => {
  await openStudio(page)
  await page.locator('[data-track="toolbar.help"]').click()
  const links = page.locator('.help-card a.help-tutorial')
  await expect(links).toHaveCount(10)
  expect(await links.evaluateAll(as => as.map(a => [a.getAttribute('href'), a.getAttribute('data-track'), a.getAttribute('target')])))
    .toEqual([['/help/#controls', 'help.open_controls', '_blank'], ['/help/#sound-design', 'help.open_sound_design', '_blank'], ['/help/#mixing-effects', 'help.open_mixing', '_blank'], ['/help/#sheet-music', 'help.open_sheet', '_blank'], ['/help/#export-share', 'help.open_export', '_blank'], ['/help/#clips', 'help.open_clips', '_blank'], ['/help/#saving-backups', 'help.open_saving', '_blank'], ['/help/#drums-and-patterns', 'help.open_drums', '_blank'], ['/help/#recording-audio', 'help.open_recording', '_blank'], ['/help/', 'help.open_guide', '_blank']])
  await expect(page.locator('.help-card a[href="/help/#sheet-music"]')).toBeVisible()
})

/** the Vocal part's first bar, as text */
const firstBar = (page: Page): Promise<string> => page.evaluate(() => {
  const lines = (document.querySelector('#se-text') as HTMLTextAreaElement).value.split('\n')
  return lines.slice(lines.indexOf('V: Vocal') + 1, lines.indexOf('V: Ins')).join(' ').trim().split('|')[0]
})

test('every key in the help table does in the sheet editor what the table says', async ({ page }) => {
  await page.goto(TRACKS_URL + '/sheet-music')
  await expect(page.locator('.se-view svg')).toBeVisible()
  expect(await firstBar(page)).toBe('"C"E4G4c4G4')
  const picked = page.locator('.se-picked')
  const press = async (key: string, bar: string): Promise<void> => {
    await page.keyboard.press(key)
    await expect.poll(() => firstBar(page), key).toBe(bar)
  }

  // click a note in the sheet: it is picked, and the text on the right marks it
  await page.locator('.se-view .abcjs-note.abcjs-v0.abcjs-m0.abcjs-n1').click({ force: true })
  await expect(picked).toHaveText('Vocal part · bar 1 · G4 · quarter note')
  await expect(page.locator('.se-mirror mark')).toHaveText('G4')
  // ← / →: the previous / next note
  await page.keyboard.press('ArrowRight')
  await expect(picked).toContainText('C5')
  await page.keyboard.press('ArrowLeft')
  await expect(picked).toContainText('G4')
  // ↑ / ↓: one step in the key; Alt: a half step (sharp or flat); Shift: an octave
  await press('ArrowUp', '"C"E4A4c4G4')
  await press('ArrowDown', '"C"E4G4c4G4')
  await press('Alt+ArrowUp', '"C"E4^G4c4=G4')
  await press('Alt+ArrowDown', '"C"E4G4c4=G4')
  await press('Shift+ArrowUp', '"C"E4g4c4=G4')
  await press('Shift+ArrowDown', '"C"E4G4c4=G4')
  // 1 to 5: sixteenth to whole note (a longer note needs room in the bar)
  await press('1', '"C"E4Gz3c4=G4')
  await expect(picked).toContainText('sixteenth note')
  await page.keyboard.press('5')
  await expect(picked).toHaveText("There isn't room for that length in this bar. Shorten a later note or rest first.")
  await press('3', '"C"E4G4c4=G4')
  // . : dotted, then not dotted again
  await press('.', '"C"E4G6c2=G4')
  await expect(picked).toContainText('dotted quarter note')
  await press('.', '"C"E4G4z2c2=G4')
  // R: a rest, then a note again
  await press('r', '"C"E4z4z2c2=G4')
  await expect(picked).toContainText('quarter rest')
  await press('r', '"C"E4E4z2c2=G4')
  // I: split in two
  await press('i', '"C"E4E2E2z2c2=G4')
  await press('ControlOrMeta+z', '"C"E4E4z2c2=G4')
  // | : an empty bar after this one
  await page.keyboard.press('|')
  await expect.poll(() => page.evaluate(() => (document.querySelector('#se-text') as HTMLTextAreaElement).value)).toContain('"C"E4E4z2c2=G4|Z|"Am"')
  await press('ControlOrMeta+z', '"C"E4E4z2c2=G4')
  await expect(page.locator('#se-text')).not.toHaveValue(/\|Z\|/)
  // Delete (and the Mac's delete key, Backspace): the rest of the bar moves left; undo and redo
  await press('Delete', '"C"E4z2c2=G4z4')
  await press('ControlOrMeta+z', '"C"E4E4z2c2=G4')
  await press('Shift+ControlOrMeta+z', '"C"E4z2c2=G4z4')
  await press('ControlOrMeta+z', '"C"E4E4z2c2=G4')
  await press('Backspace', '"C"E4z2c2=G4z4')
  await press('ControlOrMeta+z', '"C"E4E4z2c2=G4')
  // C, a chord, Enter: the chord goes on the note
  await page.keyboard.press('c')
  await expect(page.locator('[data-track="sheet.chord_input"]')).toBeFocused()
  await page.keyboard.type('Dm')
  await press('Enter', '"C"E4"Dm"E4z2c2=G4')
  await expect(picked).toContainText('chord Dm')
})
