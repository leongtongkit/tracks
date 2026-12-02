import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The beatbox: "+ Beatbox" adds a voice track whose clip beatboxes. Its panel loads only when opened:
// the seven presets (pattern, swing and the song's tempo), the ten pads (keys 1 to 0), a step grid
// paged by bar, the beat as text (a mistake says what is wrong and leaves the beat as it was), swing,
// Mic FX and the length. It plays in the song's time.

const LAZY = /beat-editor-[^/]*\.js/

interface BeatStep { id: string; note?: number; accent?: number }
interface App {
  project: { bpm: number; tracks: { id: string; kind: string; name: string; voice?: { body: string }; clips: { start: number; length: number; notes: unknown[]; beat?: { steps: (BeatStep | null)[]; swing: number; mic: boolean; preset?: string } }[] }[] }
  armedTrackId: string | null
  beatPad(trackId: string, id: string): void
  song: { masterPeak(): number }
}
const beatTrack = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as { __tracksApp: App }).__tracksApp
  const t = app.project.tracks.find(x => x.clips.some(c => c.beat))
  return t ? { id: t.id, kind: t.kind, name: t.name, body: t.voice?.body, bpm: app.project.bpm, armed: app.armedTrackId === t.id, clip: JSON.parse(JSON.stringify(t.clips[0])) as App['project']['tracks'][number]['clips'][number] } : null
})
const beat = async (page: Page) => (await beatTrack(page))!.clip.beat!

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

test('a beatbox track: presets, the beat as text, the grid, Mic FX and the pads', async ({ page, context }) => {
  test.setTimeout(180_000)
  const lazy: string[] = []
  context.on('request', r => { if (LAZY.test(r.url())) lazy.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForLoadState('networkidle')
  expect(lazy, 'the beatbox panel loads only when a beat clip is opened').toEqual([])

  await page.getByRole('button', { name: '+ Beatbox' }).click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  const text = page.locator('[data-track="voice.beat_text"]')
  await expect(text).toHaveValue('B . t . | Pf . t . | B . t . | Pf . t .')
  expect(lazy.length).toBeGreaterThan(0)
  let track = (await beatTrack(page))!
  // the site's Beatbox starts on its default body, male
  expect(track).toMatchObject({ kind: 'voice', name: 'Beatbox', body: 'male', armed: true, clip: { length: 8, notes: [], beat: { swing: 0, mic: true, preset: 'Boots and cats' } } })
  expect(track.clip.beat!.steps).toHaveLength(16)
  const kinds = page.getByRole('group', { name: 'What this clip does' })
  await expect(kinds.getByRole('button', { name: 'Beatbox', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.lane .clip .clip-label').last()).toHaveText('B . t . | Pf . t . | B . t . | Pf . t .')
  await expect(page.locator('.beat-pad')).toHaveCount(10)
  await expect(page.locator('.beat-pad .beat-pad-key')).toHaveText(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'])
  await expect(page.locator('.beat-grid .sgrid-name')).toHaveCount(10)

  // a preset: its pattern and swing in the clip, its tempo as the song's
  await page.locator('[data-track="voice.beat_preset"]').selectOption('Hum bass')
  await expect(text).toHaveValue('B m . m:43 | Pf . m:45 . | B m:40 . m | Pf . t kch')
  expect(await beat(page)).toMatchObject({ swing: 0.1, preset: 'Hum bass' })
  expect((await beatTrack(page))!.bpm).toBe(92)
  await expect(page.locator('.beat-range output').first()).toHaveText('92 BPM')
  await expect(page.locator('.beat-range output').nth(1)).toHaveText('10%')
  // the hum steps show their notes in the grid
  await expect(page.locator('.beat-grid .seq-on', { hasText: 'G2' })).toHaveCount(1)

  // a mistake in the text: a plain message, and the beat stays as it was
  const before = await beat(page)
  await text.fill('B . xyz .')
  await text.press('Enter')
  await expect(page.locator('.beat-text-status')).toHaveText('“xyz” is not a beatbox sound. Use B t tss Pf K ^K ! P! kch m, and . for a rest.')
  await expect(page.locator('.beat-text-status')).toHaveClass(/beat-text-error/)
  expect(await beat(page)).toEqual(before)
  await text.fill('B m:200')
  await text.press('Enter')
  await expect(page.locator('.beat-text-status')).toHaveText('“m:200”: a hum note goes from 0 to 127.')
  expect(await beat(page)).toEqual(before)

  // a 32-step beat with pitched hums and accents: read, kept, and written back the same
  const long = 'B> m:36 . t | Pf . m:38 t | B . m:41> . | Pf t kch . | B m:43 . t | Pf . m:45 t | ^K . ! P! | B> . tss .'
  await text.fill(long)
  await text.press('Enter')
  await expect(text).toHaveValue(long)
  await expect(page.locator('.beat-text-status')).toHaveText('')
  const got = await beat(page)
  expect(got.steps).toHaveLength(32)
  expect(got.preset).toBeUndefined()
  expect(got.steps.filter(s => s?.id === 'm').map(s => s!.note)).toEqual([36, 38, 41, 43, 45])
  expect(got.steps[0]).toEqual({ id: 'B', accent: 1.3 })
  await expect(page.locator('[data-track="voice.beat_preset"]')).toHaveValue('')
  await expect(page.locator('[data-track="voice.beat_length"]')).toHaveValue('32')

  // the grid: bar 2, then a square puts that sound on the step, and the same square takes it off
  await page.locator('[data-track="voice.beat_bar"]').nth(1).click()
  await page.getByRole('button', { name: 'Kick, bar 2, step 2', exact: true }).click()
  expect((await beat(page)).steps[17]).toEqual({ id: 'B' })
  await expect(text).toHaveValue('B> m:36 . t | Pf . m:38 t | B . m:41> . | Pf t kch . | B B . t | Pf . m:45 t | ^K . ! P! | B> . tss .')
  await page.getByRole('button', { name: 'Kick, bar 2, step 2', exact: true }).click()
  expect((await beat(page)).steps[17]).toBeNull()

  // swing, Mic FX and the length
  await page.locator('[data-track="voice.beat_swing"]').fill('40')
  await expect.poll(async () => (await beat(page)).swing).toBe(0.4)
  await page.locator('[data-track="voice.beat_mic"]').click()
  await expect(page.locator('[data-track="voice.beat_mic"]')).toHaveAttribute('aria-pressed', 'false')
  expect((await beat(page)).mic).toBe(false)
  await page.locator('[data-track="voice.beat_length"]').selectOption('16')
  expect((await beat(page)).steps).toHaveLength(16)

  // the pads: a click, and keys 1 to 0 on the armed beatbox track, play the sound now
  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: App & { __pads: string[] } }).__tracksApp
    app.__pads = []
    const pad = app.beatPad.bind(app)
    app.beatPad = (trackId: string, id: string) => { app.__pads.push(id); pad(trackId, id) }
  })
  const pads = () => page.evaluate(() => (window as unknown as { __tracksApp: { __pads: string[] } }).__tracksApp.__pads)
  await page.locator('.beat-pad[data-sound="Pf"]').click()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  for (const key of ['1', '2', '0']) await page.keyboard.press(key)
  await expect.poll(pads).toEqual(['Pf', 'B', 't', 'm'])
  let loudest = 0
  await expect.poll(async () => {
    await page.keyboard.press('1')
    loudest = Math.max(loudest, await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.song.masterPeak()))
    return loudest
  }, { timeout: 30_000, intervals: [250] }).toBeGreaterThan(0.005)
})

test('a beat clip plays in the song’s time', async ({ page }) => {
  test.setTimeout(180_000)
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Beatbox' }).click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  await page.locator('[data-track="voice.beat_preset"]').selectOption('Four on the floor')
  expect((await beatTrack(page))!.bpm).toBe(122)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  let loudest = 0
  await expect.poll(async () => {
    loudest = Math.max(loudest, await page.evaluate(() => (window as unknown as { __tracksApp: App }).__tracksApp.song.masterPeak()))
    return loudest
  }, { timeout: 60_000, intervals: [100] }).toBeGreaterThan(0.02)
  // the grid's playhead follows the song
  await expect(page.locator('.beat-grid .sgrid-head').first()).toBeVisible({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
})
