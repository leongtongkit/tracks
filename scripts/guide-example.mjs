#!/usr/bin/env node
// Makes a guide's example files from its song description (examples/guides/<slug>.json): a studio
// screenshot of the song and Tracks' own MP3 export of it, both under public/media/guides/, and
// prints the share link for "Open this example in the studio". It drives the local site the way a
// visitor does: the share link opens the player, "Remix this" loads the song into the studio, and
// the toolbar's MP3 button renders it. See docs/guide-standard.md.
//
//   npx wrangler dev --port 8787            (in another terminal)
//   node scripts/guide-example.mjs <slug> [--no-audio] [--focus "<track name>"] [--panel instrument|sounds|mixer] [--show "<control label>"] [--click "<button>"] [--pick "<menu option>"] [--write]
//
// --focus opens that track's clip in the bottom panel, so the screenshot shows its notes up close.
// --panel then switches the bottom panel to that tab; Instrument and Sounds show the armed track, which is the first one.
// --click presses the first button with that name after that (e.g. EDIT opens the first track's EQ editor).
// --pick then chooses that option in the first menu offering it (e.g. --click "Automation: draw how this track's volume, pan or effects change over time" opens the first track's lane, then --pick "Reverb send").
// --show scrolls the bottom panel until the control with that label (as written in the studio, e.g. Detune) sits in the middle.
// --write puts the share link into public/blog/<slug>.html wherever it says href="/studio#example".

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const args = process.argv.slice(2)
const slug = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--focus' && args[i - 1] !== '--panel' && args[i - 1] !== '--show' && args[i - 1] !== '--click' && args[i - 1] !== '--pick')
if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
  console.error('usage: node scripts/guide-example.mjs <slug> [--no-audio] [--focus "<track name>"] [--panel instrument|sounds|mixer] [--show "<control label>"] [--click "<button>"] [--pick "<menu option>"] [--write]')
  process.exit(1)
}
const audio = !args.includes('--no-audio')
const focus = args.includes('--focus') ? args[args.indexOf('--focus') + 1] : undefined
const panel = args.includes('--panel') ? args[args.indexOf('--panel') + 1] : undefined
const show = args.includes('--show') ? args[args.indexOf('--show') + 1] : undefined
const press = args.includes('--click') ? args[args.indexOf('--click') + 1] : undefined
const pick = args.includes('--pick') ? args[args.indexOf('--pick') + 1] : undefined
if (panel && !['instrument', 'sounds', 'mixer'].includes(panel)) {
  console.error('--panel takes instrument, sounds or mixer')
  process.exit(1)
}
const base = (process.env.TRACKS_URL ?? 'http://localhost:8787').replace(/\/+$/, '')
const root = new URL('..', import.meta.url).pathname

// the same expansion the checker uses, so a description that fails there fails here first
const { build } = await import('esbuild')
const bundle = join(tmpdir(), `guide-example-${process.pid}.mjs`)
await build({ entryPoints: [join(root, 'src/daw/guide-example.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'error' })
const { buildExample } = await import(pathToFileURL(bundle).href)
const song = buildExample(JSON.parse(readFileSync(join(root, 'examples/guides', `${slug}.json`), 'utf8')))

// the studio's share-link format: deflate-raw, then URL-safe base64 without padding
const hash = '#s=1.' + deflateRawSync(Buffer.from(JSON.stringify(song))).toString('base64url')

const { chromium } = await import('@playwright/test')
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, colorScheme: 'light', acceptDownloads: true })
  await context.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: false, savedAt: new Date().toISOString() }))
    localStorage.setItem('tracks.tip.v1', 'dismissed')
    localStorage.setItem('tracks.welcome.v1', '9')
    const settings = JSON.parse(localStorage.getItem('tracks.settings.v1') || '{}')
    localStorage.setItem('tracks.settings.v1', JSON.stringify({ ...settings, mp3Kbps: 128 }))
  })
  // nothing leaves the local site: no analytics, ads or fonts from elsewhere
  await context.route(url => !url.href.startsWith(base), route => route.fulfill({ status: 200, body: '' }))
  const page = await context.newPage()
  await page.goto(`${base}/studio${hash}`)
  await page.getByRole('button', { name: 'Remix this' }).click()
  await page.locator('.transport-bar').waitFor({ timeout: 30_000 })
  // the studio first opens on its demo song; wait for this one to arrive
  await page.waitForFunction(name => window.__tracksApp?.project?.name === name, song.name, { timeout: 30_000 })
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  // zoom in until the song fills most of the timeline
  for (let i = 0; i < 8; i++) {
    const box = await page.locator('.clip').first().boundingBox()
    if (!box || box.x + box.width > 1280 * 0.7) break
    await page.locator('[data-track="toolbar.zoom_in"]').click()
    await page.waitForTimeout(150)
  }
  // and out until a long song fits
  for (let i = 0; i < 8; i++) {
    const box = await page.locator('.clip').first().boundingBox()
    if (!box || box.x + box.width <= 1270) break
    await page.locator('[data-track="toolbar.zoom_out"]').click()
    await page.waitForTimeout(150)
  }
  if (focus) {
    const index = song.tracks.findIndex(t => t.name === focus)
    if (index === -1) throw new Error(`no track named "${focus}" in the example`)
    await page.locator('.clip').nth(index).click()
    await page.locator('[data-track="clip.panel.clip"]').click()
    await page.waitForTimeout(400)
  }
  if (focus && song.tracks.find(t => t.name === focus).kind !== 'drums') {
    // centre the track's notes in the piano roll (it opens with the highest note near the top); drums open the drum grid instead
    const index = song.tracks.findIndex(t => t.name === focus)
    const pitches = song.tracks[index].clips[0].notes.map(n => n.pitch)
    await page.locator('.proll-scroll').evaluate((el, [lo, hi]) => {
      const KEY_H = 13, PITCH_MAX = 107 // the piano roll's row height and top pitch
      el.scrollTop = (PITCH_MAX - (lo + hi) / 2) * KEY_H - el.clientHeight / 2
    }, [Math.min(...pitches), Math.max(...pitches)])
  }
  if (panel) {
    await page.locator(`[data-track="clip.panel.${panel}"]`).click()
    await page.waitForTimeout(400)
  }
  if (press) {
    const name = new RegExp(`^${press.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') // as shown: the studio upper-cases some labels in CSS
    await page.getByRole('button', { name }).first().click()
    await page.waitForTimeout(400)
  }
  if (pick) {
    const menu = page.locator('select', { has: page.locator('option', { hasText: pick }) }).first()
    if (!(await menu.count())) throw new Error(`no menu on screen offers "${pick}"`)
    const value = await menu.evaluate((s, text) => [...s.options].find(o => o.textContent.startsWith(text)).value, pick)
    await menu.selectOption(value)
    await page.waitForTimeout(400)
  }
  if (show) {
    const label = page.getByText(show, { exact: true }).first()
    if (!(await label.count())) throw new Error(`no control labelled "${show}" on screen`)
    await label.evaluate(el => el.scrollIntoView({ block: 'center' }))
  }
  await page.waitForTimeout(800)

  const dir = join(root, 'public/media/guides')
  mkdirSync(dir, { recursive: true })
  const image = join(dir, `${slug}.jpg`)
  await page.screenshot({ path: image, type: 'jpeg', quality: 82 })
  const out = { slug, image: `/media/guides/${slug}.jpg`, imageBytes: statSync(image).size, href: `/studio${hash}` }
  if (audio) {
    // a dialog opened by --click (such as Share) would cover the export buttons
    const close = page.getByRole('dialog').getByRole('button', { name: 'Close' })
    if (await close.isVisible().catch(() => false)) await close.click()
    // the studio's own panels (Session, Songs) close with their help-close button
    const panelClose = page.locator('.help-overlay:not(.hidden) .help-close').first()
    if (await panelClose.isVisible().catch(() => false)) await panelClose.click()
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      page.getByRole('button', { name: 'MP3', exact: true }).click(),
    ])
    const file = join(dir, `${slug}.mp3`)
    await download.saveAs(file)
    Object.assign(out, { audio: `/media/guides/${slug}.mp3`, audioBytes: statSync(file).size })
  }
  if (args.includes('--write')) {
    const file = join(root, 'public/blog', `${slug}.html`)
    const html = readFileSync(file, 'utf8')
    if (!html.includes('href="/studio#example"')) throw new Error(`${slug}.html has no href="/studio#example" to fill in`)
    writeFileSync(file, html.replaceAll('href="/studio#example"', `href="${out.href}"`))
  }
  console.log(JSON.stringify(out, null, 2))
} finally {
  await browser.close()
}
