import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// "Watch how": each studio panel with a how-to video has a small link that opens that panel's own video in a
// player on top of the studio (poster, mp4 and English captions), counts the first play of each opening as
// help_video_play from "panel", and closes with Escape, the Close button or a click outside.

type Call = { name: string; props: Record<string, unknown> }
type App = {
  project: { tracks: { id: string; kind: string; clips: { id: string }[] }[] }
  addTrack(kind: string): { id: string }
  addClip(trackId: string, start: number, length?: number): { id: string } | null
  armTrack(id: string): void
  selectClip(trackId: string, clipId: string): void
}

// a short silent WAV to import as an audio clip
const WAV_FILE = join(mkdtempSync(join(tmpdir(), 'tracks-help-video-')), 'tone.wav')
{
  const rate = 8000, n = rate * 2, pcm = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  writeFileSync(WAV_FILE, Buffer.concat([h, pcm]))
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
})

const plays = async (page: Page, video: string): Promise<Call[]> =>
  (await page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls)).filter(c => c.name === 'help_video_play' && c.props.video === video)

const withApp = <T>(page: Page, fn: (app: App) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

const dialog = (page: Page): Locator => page.getByRole('dialog', { name: 'How-to video' })

/** Click the link in `scope`, check the player, count a play once, and close it with Escape (then once more with Close). */
async function watch(page: Page, scope: Locator | Page, name: string, file: string): Promise<void> {
  const link = scope.locator(`[data-track="help.panel_video.${name}"]:visible`)
  await expect(link).toHaveCount(1)
  await expect(link).toHaveText('Watch how')
  await link.click()
  const player = dialog(page)
  await expect(player).toBeVisible()
  const video = player.locator('video')
  await expect(video).toHaveAttribute('poster', `/media/${file}-howto-poster.jpg`)
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video.locator('source')).toHaveAttribute('src', `/media/${file}-howto.mp4`)
  await expect(video.locator('track')).toHaveAttribute('src', `/media/${file}-howto.en.vtt`)
  await expect(video.locator('track')).toHaveAttribute('kind', 'captions')
  const before = (await plays(page, name)).length
  await video.evaluate((el: HTMLVideoElement) => { el.muted = true; void el.play().catch(() => {}) })
  await expect.poll(async () => (await plays(page, name)).slice(before)).toEqual([{ name: 'help_video_play', props: { video: name, from: 'panel' } }])
  await video.evaluate((el: HTMLVideoElement) => { el.pause(); el.dispatchEvent(new Event('play')) })
  expect(await plays(page, name)).toHaveLength(before + 1)
  await page.keyboard.press('Escape')
  await expect(player).toBeHidden()
  // a second opening counts again, and Close works too
  await link.click()
  await expect(player).toBeVisible()
  await player.getByRole('button', { name: 'Close' }).click()
  await expect(player).toBeHidden()
}

const tab = (page: Page, name: string): Locator => page.locator(`[data-track="clip.panel.${name}"]`)

test('the bottom panel links to the video for what it shows', async ({ page }) => {
  test.setTimeout(120_000)
  await openStudio(page)
  const ids = await withApp(page, app => {
    const ids: Record<string, { track: string; clip: string }> = {}
    for (const kind of ['synth', 'drums', 'voice', 'audio']) {
      const tr = app.addTrack(kind)
      const clip = kind === 'audio' ? null : app.addClip(tr.id, 0, 4)
      ids[kind] = { track: tr.id, clip: clip?.id ?? '' }
    }
    return ids
  })
  const pick = (kind: string, clip: boolean) =>
    page.evaluate(({ t, c, useClip }) => {
      const app = (window as unknown as { __tracksApp: App }).__tracksApp
      app.armTrack(t)
      if (useClip) app.selectClip(t, c)
    }, { t: ids[kind].track, c: ids[kind].clip, useClip: clip })

  // Instrument tab: synth -> sound design, voice -> singing, audio -> recording, drums -> drums
  await pick('synth', false); await tab(page, 'instrument').click()
  await watch(page, page.locator('.bottom-tabs'), 'sound_design', 'sound-design')
  await pick('voice', false); await tab(page, 'instrument').click()
  await watch(page, page.locator('.bottom-tabs'), 'singing', 'singing')
  await pick('audio', false); await tab(page, 'instrument').click()
  await watch(page, page.locator('.bottom-tabs'), 'recording', 'recording')
  await pick('drums', false); await tab(page, 'instrument').click()
  await watch(page, page.locator('.bottom-tabs'), 'drums', 'drums')

  // Clip tab: a note clip -> clips, a drum clip -> drums
  await pick('synth', true); await tab(page, 'clip').click()
  await watch(page, page.locator('.bottom-tabs'), 'clips', 'clips')
  await pick('drums', true); await tab(page, 'clip').click()
  await watch(page, page.locator('.bottom-tabs'), 'drums', 'drums')

  // Mixer tab -> mixing
  await tab(page, 'mixer').click()
  await watch(page, page.locator('.bottom-tabs'), 'mixing', 'mixing')

  // Sounds tab has no video and so no link
  await tab(page, 'sounds').click()
  await expect(page.locator('.bottom-tabs .watch-how')).toHaveCount(0)

  // an imported audio clip, on the Clip tab -> recording
  await pick('audio', false); await tab(page, 'instrument').click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-track="clip.audio_import"]').click()
  await (await chooser).setFiles(WAV_FILE)
  await expect.poll(() => withApp(page, app => app.project.tracks.find(t => t.kind === 'audio')!.clips.length)).toBe(1)
  await tab(page, 'clip').click()
  await watch(page, page.locator('.bottom-tabs'), 'recording', 'recording')
})

test('the Songs panel links to the saving video', async ({ page }) => {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await watch(page, songs, 'saving', 'saving')
  // the Songs panel is still open behind the closed player
  await expect(songs).toBeVisible()
})

test('the Sheet music dialog links to the sheet video, and Escape closes only the player', async ({ page }) => {
  await openStudio(page)
  await page.locator('[data-track="toolbar.sheet"]:visible').first().click()
  const sheet = page.getByRole('dialog', { name: 'Sheet music' })
  await expect(sheet).toBeVisible()
  await watch(page, sheet, 'sheet', 'sheet')
  await expect(sheet).toBeVisible()
})

test('the Share dialog links to the exporting and sharing video', async ({ page }) => {
  await openStudio(page)
  await page.locator('[data-track="toolbar.share"]:visible').first().click()
  const share = page.getByRole('dialog', { name: 'Share song' })
  await expect(share).toBeVisible()
  await watch(page, share, 'export', 'export')
  await expect(share).toBeVisible()
})

test('clicking outside the player closes it and stops the video', async ({ page }) => {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.locator('[data-track="help.panel_video.saving"]').click()
  const player = dialog(page)
  await expect(player).toBeVisible()
  await page.mouse.click(5, 5)
  await expect(player).toBeHidden()
  await expect(page.locator('.help-video-overlay')).toHaveCount(0)
})
