import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'
import { parseWav } from './wav'

// A singing voice track: typed lyrics, one syllable per note. The engine is downloaded only once
// a song has a voice track.

const LINE = 'Hello there, I am a voice made of air'
const MELODY = [0, 2, 4, 2, 0, 4, 2, 0] // semitones up from the lowest note (fits a short piano roll)
const ENGINE = /voice-worker|chimera|cmudict/

interface VoiceTrackState {
  id: string
  bpm: number
  body: string
  clips: { start: number; notes: number; lyrics?: string }[]
}

async function voiceTrack(page: Page): Promise<VoiceTrackState | null> {
  return page.evaluate(() => {
    type T = { id: string; kind: string; voice?: { body: string }; clips: { start: number; notes: unknown[]; lyrics?: string }[] }
    const app = (window as unknown as { __tracksApp: { project: { bpm: number; tracks: T[] } } }).__tracksApp
    const t = app.project.tracks.find(x => x.kind === 'voice')
    return t
      ? { id: t.id, bpm: app.project.bpm, body: t.voice!.body, clips: t.clips.map(c => ({ start: c.start, notes: c.notes.length, lyrics: c.lyrics })) }
      : null
  })
}

/** Eight half-beat notes, each drawn by dragging in the piano roll. */
async function drawMelody(page: Page): Promise<void> {
  const layer = page.locator('.proll-notes')
  const scroll = await page.locator('.proll-scroll').boundingBox()
  const box = await layer.boundingBox()
  if (!scroll || !box) throw new Error('piano roll not on screen')
  const y0 = scroll.y + scroll.height - 10
  for (let i = 0; i < MELODY.length; i++) {
    const x = box.x + i * 32 + 2 // 64 px a beat
    const y = y0 - MELODY[i] * 13 // 13 px a semitone
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 28, y)
    await page.mouse.up()
  }
  await expect(page.locator('.proll-note')).toHaveCount(MELODY.length)
}

test('a singing voice track sings typed lyrics, plays, exports and shares', async ({ page, context, diag }) => {
  test.setTimeout(150_000)
  const engine: string[] = []
  context.on('request', r => {
    if (ENGINE.test(r.url())) engine.push(r.url())
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForLoadState('networkidle')
  expect(engine, 'a song with no voice track does not download the engine').toEqual([])

  // the track and its instrument panel
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await expect(page.getByRole('button', { name: 'Female', pressed: true })).toBeVisible()
  await page.getByRole('button', { name: 'Male', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Male', pressed: true })).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Vibrato' })).toHaveValue('35')
  await expect(page.getByRole('slider', { name: 'Breathiness' })).toHaveValue('15')
  await expect(page.locator('.voice-credit')).toHaveText('Voice engine: CHIMERA by Jameson Hodge (MIT licence).')

  // a clip, eight notes, and the words
  const track = await voiceTrack(page)
  expect(track?.clips).toEqual([])
  const lane = await page.locator(`.lane[data-track-id="${track!.id}"]`).boundingBox()
  if (!lane) throw new Error('voice lane not on screen')
  await page.mouse.dblclick(lane.x + 60, lane.y + lane.height / 2)
  const lyrics = page.getByRole('textbox', { name: 'Lyrics' })
  await expect(lyrics).toBeVisible()
  await drawMelody(page)
  await lyrics.fill(LINE)
  await lyrics.press('Enter')
  // ten syllables, eight notes: "of air" wait for a next clip
  await expect(page.locator('.voice-sung')).toHaveText('Sings: Hel lo there I am a voice made', { timeout: 60_000 })
  expect(engine.some(u => u.includes('chimera')), 'the engine loads once a voice track has notes').toBe(true)
  const state = await voiceTrack(page)
  expect(state).toMatchObject({ body: 'male', clips: [{ notes: 8, lyrics: LINE }] })
  await expect(page.locator('.clip-lyrics')).toHaveText(LINE)

  // it plays: the studio's output carries the singing
  const startSec = (state!.clips[0].start * 60) / state!.bpm
  const endSec = startSec + (4 * 60) / state!.bpm // eight half-beat notes
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  let loudest = 0
  await expect
    .poll(
      async () => {
        loudest = Math.max(loudest, await page.evaluate(() => (window as unknown as { __tracksApp: { song: { masterPeak(): number } } }).__tracksApp.song.masterPeak()))
        return loudest
      },
      { timeout: 15_000, intervals: [100] },
    )
    .toBeGreaterThan(0.02)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()

  // the WAV export has singing over the notes' time span
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('button', { name: 'Export WAV' }).click(),
  ])
  const wav = parseWav(await readFile((await download.path())!))
  const windows = wav.halfSecondPeaks.slice(Math.ceil(startSec * 2), Math.floor(endSec * 2))
  expect(windows.length, 'the notes span whole half seconds').toBeGreaterThanOrEqual(3)
  for (const p of windows) expect(p, 'every half second of the notes has sound').toBeGreaterThan(0.02)
  expect(wav.halfSecondPeaks.slice(0, Math.max(0, Math.floor(startSec * 2) - 1)).every(p => p < 0.01), 'quiet before the clip').toBe(true)

  // a share link opens in the player and sings there too
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const link = await page.getByRole('dialog', { name: 'Share song' }).getByRole('textbox', { name: 'Link', exact: true }).inputValue()
  const player = await context.newPage()
  await player.goto(link)
  await player.waitForFunction(() => (window as unknown as { __tracksPlayer?: { state: string } }).__tracksPlayer?.state === 'ready', null, { timeout: 60_000 })
  expect(await player.evaluate(() => (window as unknown as { __tracksPlayer: { peak: number } }).__tracksPlayer.peak)).toBeGreaterThan(0.02)
  await player.close()

  expect(diag.pageErrors).toEqual([])
  expect(diag.consoleErrors).toEqual([])
})
