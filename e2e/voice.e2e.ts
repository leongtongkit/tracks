import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'
import { parseWav } from './wav'

// A singing voice track: typed lyrics, one syllable per note. The engine is downloaded only once
// a song has a voice track.

const LINE = 'Hello there, I am a voice made of air'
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
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Female', pressed: true })).toBeVisible()
  await page.getByRole('button', { name: 'Male', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Male', pressed: true })).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Vibrato', exact: true })).toHaveValue('35')
  await expect(page.getByRole('slider', { name: 'Breathiness' })).toHaveValue('15')
  await expect(page.locator('.voice-credit')).toHaveText('Voice engine: CHIMERA by Jameson Hodge (MIT licence).')

  // a clip, eight notes, and the words
  const track = await voiceTrack(page)
  expect(track?.clips).toHaveLength(1)
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const lyrics = page.getByRole('textbox', { name: 'Lyrics' })
  await expect(lyrics).toBeVisible()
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
  const endSec = startSec + (8 * 60) / state!.bpm // eight quarter notes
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

test('exports a singing part for the CHIMERA plugin', async ({ page }) => {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'Singing demo', exact: true }).click()
  await page.locator('.track-name').first().click()
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  await page.getByRole('button', { name: 'For your music app (CHIMERA plugin)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Sing this part in your music app' })
  const lyrics = dialog.getByRole('textbox', { name: 'Lyrics for the plugin' })
  // the export reads the lyrics back through the voice engine, which first finishes rendering the demo (slow on CI)
  await expect(lyrics).toHaveValue('We sing beneath the summer sun and let the music take us home', { timeout: 60_000 })
  const collect = async () => {
    const found: import('@playwright/test').Download[] = []
    for (let i = 0; i < 4; i++) found.push(await page.waitForEvent('download', { timeout: 30_000 }))
    return found
  }
  const pending = collect()
  await dialog.getByRole('button', { name: 'Download files' }).click()
  const downloads = await pending
  expect(downloads.map(d => d.suggestedFilename())).toEqual(expect.arrayContaining([
    expect.stringMatching(/-chimera\.mid$/), expect.stringMatching(/-chimera-lyrics\.txt$/),
    expect.stringMatching(/-chimera-settings\.txt$/), expect.stringMatching(/-chimera-how-to\.txt$/),
  ]))
  const midi = downloads.find(d => d.suggestedFilename().endsWith('.mid'))!
  const text = downloads.find(d => d.suggestedFilename().endsWith('-lyrics.txt'))!
  expect((await readFile((await midi.path())!)).subarray(0, 4).toString()).toBe('MThd')
  expect(await readFile((await text.path())!, 'utf8')).toBe(await lyrics.inputValue())
})

test('adjusts the body blend with the keyboard and restores a preset', async ({ page }) => {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('button', { name: 'Instrument', exact: true }).click()
  const pad = page.getByRole('slider', { name: 'Body between male, female and child' })
  await pad.focus()
  await page.keyboard.press('Home')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown')
  await expect(pad).toHaveAttribute('aria-valuetext', 'Male 72 · Female 18 · Child 10 %')
  for (const name of ['Male', 'Female', 'Child']) await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Female', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Female', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(pad).toHaveAttribute('aria-valuetext', 'Adult female')
})

test('a lone hyphen holds a syllable on a new voice track', async ({ page }) => {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const lyrics = page.getByRole('textbox', { name: 'Lyrics' })
  await lyrics.fill('Hap - py')
  await page.getByRole('button', { name: 'Make notes from my words' }).click()
  await expect.poll(async () => (await voiceTrack(page))?.clips[0].notes, { timeout: 60_000 }).toBe(3)
  await expect(page.locator('.voice-sung')).toHaveText('Sings: Hap ~ py', { timeout: 60_000 })
})

test('syllable chips follow playback and seek while stopped or playing', async ({ page }) => {
  test.setTimeout(90_000)
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const lyrics = page.getByRole('textbox', { name: 'Lyrics' })
  await lyrics.fill('Hello there I am a voice')
  await lyrics.press('Enter')
  const chips = page.locator('.voice-sung button')
  await expect(chips).toHaveCount(8, { timeout: 60_000 })
  const state = () => page.evaluate(() => {
    const app = (window as any).__tracksApp
    const clip = app.project.tracks.find((t: any) => t.kind === 'voice').clips[0]
    return { playing: app.transport.playing, beat: app.transport.positionBeat(), start: clip.start, notes: clip.notes.map((n: any) => n.start) }
  })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(chips.nth(0)).toHaveClass(/now/, { timeout: 10000 })
  await expect(chips.nth(1)).toHaveClass(/now/, { timeout: 10000 })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await chips.nth(2).click()
  await expect.poll(async () => (await state()).playing).toBe(true)
  let s = await state()
  expect(s.beat).toBeGreaterThanOrEqual(s.start + s.notes[2] - 0.15)
  expect(s.beat).toBeLessThan(s.start + s.notes[2] + 0.8)
  await chips.nth(0).click()
  s = await state()
  expect(s.playing).toBe(true)
  expect(s.beat).toBeGreaterThanOrEqual(s.start + s.notes[0] - 0.15)
  expect(s.beat).toBeLessThan(s.start + s.notes[0] + 0.8)
})
