// The sheet music editor sings its Vocal part with the lyrics typed under the score, loads the singing
// voice only when asked to, keeps lyrics out of the saved score, and hands them to the studio.
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test, waitForStudio } from './fixtures'

const ENGINE = /voice-worker|chimera|cmudict/
const LYRICS = '[Verse]\nHello there I am a voice\n\n[Chorus]\nsinging from the page'
const WORDS = ['Hel', 'lo', 'there', 'I', 'am', 'a', 'voice', 'sin', 'ging', 'from', 'the', 'page']

interface SheetHook { state: string; peak: number; sung?: string[]; voiceLevels?: () => Promise<number[]> }
const hook = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as { __tracksSheet: SheetHook }).__tracksSheet
  return { state: h.state, peak: h.peak, sung: h.sung ?? null }
})

test('sings the Vocal part of a two-part MIDI file, saves a score YuE2 takes, and sends the singing to the studio', async ({ page, diag }) => {
  test.setTimeout(180_000)
  const engine: string[] = []
  page.on('request', r => { if (ENGINE.test(r.url())) engine.push(r.url()) })

  await page.goto('/sheet-music')
  await expect(page.locator('.se-view svg')).toBeVisible()
  await page.locator('.se-files input[type=file]').setInputFiles('e2e/yue2/two-part.mid')
  await expect(page.locator('.se-name')).toHaveText('two-part.abc · G major · 4/4 · 88 BPM')

  // without Sing lyrics: the instruments play and the voice never loads
  const play = page.getByRole('button', { name: 'Play', exact: true })
  await play.click()
  await expect.poll(async () => (await hook(page)).state, { timeout: 30_000 }).toBe('playing')
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  expect(engine, 'no singing voice before it is asked for').toEqual([])

  await page.getByRole('textbox', { name: 'Lyrics' }).fill(LYRICS)
  await page.getByLabel('Sing lyrics').check()
  await play.click()
  await expect.poll(async () => (await hook(page)).state, { timeout: 90_000 }).toBe('playing')
  const { sung, peak } = await hook(page)
  expect(engine.some(u => u.includes('chimera')), 'the voice loads once singing is asked for').toBe(true)
  expect(sung!.slice(0, WORDS.length)).toEqual(WORDS) // one syllable per Vocal note, tags not sung
  expect(sung!.slice(WORDS.length).every(s => s === '~'), 'notes past the lyrics hold the last vowel').toBe(true)
  expect(peak).toBeGreaterThan(0.02)
  await expect(page.locator('.se-picked')).toHaveText(`Singing ${sung!.length} notes of the Vocal part.`)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()

  // the singing on its own is clearly audible
  const levels = await page.evaluate(() => (window as unknown as { __tracksSheet: SheetHook }).__tracksSheet.voiceLevels!())
  expect(Math.max(...levels)).toBeGreaterThan(0.02)
  expect(levels.filter(l => l > 0.01).length).toBeGreaterThan(4)

  // the saved score has no lyric lines (YuE2 refuses them) and YuE2's checker takes it
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download .abc' }).click()])
  const file = join(await mkdtemp(join(tmpdir(), 'sheet-sings-')), 'two-part.abc')
  await download.saveAs(file)
  expect(await readFile(file, 'utf8')).not.toMatch(/^w:/m)
  expect(spawnSync('python3', ['-I', 'e2e/yue2/abc_tools.py', 'inspect', file], { encoding: 'utf8' }).status).toBe(0)

  // Send to studio: the Vocal part arrives as a Singing voice track with the lyrics
  await page.getByRole('button', { name: 'Send to studio' }).click()
  await page.waitForURL(url => url.pathname === '/studio' && !url.search)
  await waitForStudio(page)
  await expect(page.locator('.toast')).toContainText('The Vocal part sings your lyrics.')
  const tracks = await page.evaluate(() =>
    (window as unknown as { __tracksApp: { project: { tracks: { name: string; kind: string; clips: { lyrics?: string }[] }[] } } }).__tracksApp.project.tracks.map(t => ({
      name: t.name,
      kind: t.kind,
      lyrics: t.clips.map(c => c.lyrics).filter(Boolean),
    })),
  )
  expect(tracks).toEqual([
    { name: 'Vocal Melody', kind: 'voice', lyrics: ['Hello there I am a voice singing from the page'] },
    { name: 'Ins Melody', kind: 'synth', lyrics: [] },
  ])
  expect(diag.pageErrors).toEqual([])
})
