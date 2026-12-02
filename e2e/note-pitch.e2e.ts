import type { Page } from '@playwright/test'
import { detectPitch, midiOf } from '../src/daw/dsp/autotune'
import { findSungNotes } from '../src/daw/dsp/note-shift'
import { sungLine } from '../src/daw/dsp/test-sung-line'
import { expect, openSongsPanel, openStudio, test, waitForStudio } from './fixtures'

// Single sung notes: an audio clip's notes show as blocks on a pitch grid in the Clip tab. A note sung a
// semitone sharp, moved down with the arrow key, sounds at the clean take's pitch; the rest of the take
// is unchanged. Undo, redo and Reset work, a saved song keeps the take as sung, and noise has no notes.
// Its code loads only when Show notes is pressed, and the audio never leaves the page.

const RATE = 44100

function wav(samples: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

type Region = { sampleId: string; noteEdit?: { from: string; moves: { start: number; end: number; cents: number }[] } }
type W = { __tracksApp: { project: { tracks: { kind: string; clips: { audio?: Region }[] }[] }; song: { samples: { get(id: string): AudioBuffer | undefined } } }; __calls: { name: string; props: Record<string, unknown> }[] }

const region = (page: Page): Promise<Region> =>
  page.evaluate(() => {
    const audio = (window as unknown as W).__tracksApp.project.tracks.filter(t => t.kind === 'audio')
    return JSON.parse(JSON.stringify(audio[audio.length - 1].clips[0].audio))
  })

/** A take's first channel and rate, read from the studio's own sample store. */
async function take(page: Page, id: string): Promise<{ data: Float32Array; rate: number }> {
  const t = await page.evaluate(sid => {
    const b = (window as unknown as W).__tracksApp.song.samples.get(sid)
    return b ? { data: Array.from(b.getChannelData(0)), rate: b.sampleRate } : null
  }, id)
  expect(t, `sample ${id} is in the store`).not.toBeNull()
  return { data: Float32Array.from(t!.data), rate: t!.rate }
}

const pitchAt = (x: Float32Array, rate: number, at: number): number => {
  const f = detectPitch(x, Math.round(at), 2048, rate)
  return f > 0 ? midiOf(f) : 0
}
const median = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1]
/** Cents from b to a over the middle half of a note, frame by frame (the frames where both have a pitch). */
function centsApart(a: Float32Array, b: Float32Array, rate: number, n: { start: number; end: number }): number[] {
  const q = (n.end - n.start) / 4
  const out: number[] = []
  for (let at = n.start + q; at + 2048 < n.end - q; at += 512) {
    const pa = pitchAt(a, rate, at)
    const pb = pitchAt(b, rate, at)
    if (pa && pb) out.push(100 * (pa - pb))
  }
  return out
}

async function newSong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as W & { zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.clip')).toHaveCount(0)
}

async function addAudio(page: Page, name: string, samples: Float32Array): Promise<void> {
  await page.getByRole('button', { name: '+ Audio', exact: true }).click()
  await page.locator('.audio-editor input[type=file]').setInputFiles({ name, mimeType: 'audio/wav', buffer: wav(samples, RATE) })
  await expect(page.locator('[data-track="clip.notes_show"]')).toBeVisible()
}

test('a sharp sung note moves back onto its pitch; undo, redo, Reset and a saved song keep the take', async ({ page, context }) => {
  test.setTimeout(120_000)
  const requests: string[] = []
  context.on('request', r => requests.push(r.url()))
  await newSong(page)
  await addAudio(page, 'sung.wav', sungLine(RATE, undefined, { sharp: [2, 100] }))
  expect(requests.filter(u => /note-pitch/.test(u)), 'the note view is not fetched with the studio').toEqual([])
  const sung = (await region(page)).sampleId

  const sent = requests.length
  await page.locator('[data-track="clip.notes_show"]').click()
  const blocks = page.locator('.note-grid .note-block')
  await expect(blocks).toHaveCount(5)
  await expect(page.locator('.audio-editor [role=status]').filter({ hasText: '5 notes. Drag one up or down' })).toBeVisible()
  const names = (await blocks.allTextContents()).map(s => s.split(' ')[0])
  expect(names).toEqual(['A3', 'C4', 'D♯4', 'E4', 'D4'])
  expect(requests.slice(sent).every(u => new URL(u).pathname.startsWith('/assets/')), 'only the note view’s own code is fetched').toBe(true)
  expect(requests.slice(sent).some(u => /note-pitch/.test(u))).toBe(true)

  // the sharp D♯4 down one semitone with the arrow key
  await blocks.nth(2).focus()
  await page.keyboard.press('ArrowDown')
  await expect(blocks.nth(2)).toHaveText(/^D4/)
  await expect(blocks.nth(2)).toHaveClass(/note-moved/)
  await expect(blocks.nth(2)).toBeFocused()
  await expect(page.locator('.note-grid .note-ghost')).toHaveCount(1)
  const a = await region(page)
  expect(a.noteEdit?.from).toBe(sung)
  expect(a.noteEdit?.moves).toHaveLength(1)
  expect(Math.abs(a.noteEdit!.moves[0].cents + 100)).toBeLessThan(10)

  // by ear: the moved note is within 10 cents of the clean take, the other notes within 5 of it
  const before = await take(page, sung)
  const after = await take(page, a.sampleId)
  const cleanTake = sungLine(before.rate) // made here at the page's own rate (the browser may have resampled the file)
  const notes = findSungNotes([before.data], before.rate)
  expect(notes).toHaveLength(5)
  const moved = centsApart(after.data, cleanTake, before.rate, notes[2])
  expect(moved.length).toBeGreaterThan(5)
  expect(Math.abs(median(moved))).toBeLessThan(10)
  for (const i of [0, 1, 3, 4]) for (const c of centsApart(after.data, cleanTake, before.rate, notes[i])) expect(Math.abs(c)).toBeLessThan(5)

  // a second note, E4 dragged up a row with the mouse
  const box = (await blocks.nth(3).boundingBox())!
  const row = Number.parseFloat(await page.locator('.note-grid').evaluate(el => getComputedStyle(el).getPropertyValue('--row')))
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - row * 0.6, { steps: 4 })
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - row * 1.1, { steps: 4 })
  await page.mouse.up()
  await expect(blocks.nth(3)).toHaveText(/^F4/)
  const b = await region(page)
  expect(b.noteEdit?.moves).toHaveLength(2)
  expect(b.noteEdit?.from).toBe(sung)

  // undo brings back the first move's take exactly, redo the second's
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await region(page)).sampleId).toBe(a.sampleId)
  expect((await take(page, a.sampleId)).data).toEqual(after.data)
  await expect(blocks.nth(3)).toHaveText(/^E4/)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(async () => (await region(page)).sampleId).toBe(b.sampleId)

  // Reset puts the take as sung back
  await page.locator('[data-track="clip.notes_reset"]').click()
  await expect.poll(async () => (await region(page)).sampleId).toBe(sung)
  expect((await region(page)).noteEdit).toBeUndefined()
  await expect(page.locator('.note-grid .note-moved')).toHaveCount(0)
  await expect(page.locator('[data-track="clip.notes_reset"]')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await region(page)).sampleId).toBe(b.sampleId)

  // finding, moving, undoing and resetting notes sent nothing anywhere: the only requests were for the view's own code
  expect(requests.slice(sent).filter(u => !new URL(u).pathname.startsWith('/assets/')), 'the audio never leaves the page').toEqual([])

  // the counts: a click on Show notes, the notes found, a move by key and one by drag; no new event name
  const calls = await page.evaluate(() => (window as unknown as W).__calls)
  expect(calls.filter(c => c.name === 'ui_click').map(c => c.props.control)).toEqual(expect.arrayContaining(['clip.notes_show', 'clip.notes_reset']))
  const notePitch = calls.filter(c => c.name === 'feature_use' && c.props.feature === 'note_pitch').map(c => `${c.props.action}/${c.props.method}/${c.props.control ?? c.props.count}`)
  expect(notePitch).toEqual(expect.arrayContaining(['shown/click/5', 'change/key/clip.note_move', 'change/drag/clip.note_move']))
  for (const c of calls) if (/note/.test(JSON.stringify(c.props))) expect(['ui_click', 'feature_use']).toContain(c.name)

  // a saved song keeps the moved take and the take as sung, so Reset still works after a reload
  await page.waitForTimeout(2500) // autosave
  await page.reload()
  await waitForStudio(page)
  await expect.poll(async () => (await region(page)).sampleId).toBe(b.sampleId)
  await page.locator('.lane .clip').first().click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  await page.locator('[data-track="clip.notes_show"]').click()
  await expect(page.locator('.note-grid .note-moved')).toHaveCount(2)
  await page.locator('[data-track="clip.notes_reset"]').click()
  await expect.poll(async () => (await region(page)).sampleId).toBe(sung)
  expect((await take(page, sung)).data).toEqual(before.data)
})

test('noise has no notes: a plain message and no blocks', async ({ page }) => {
  await newSong(page)
  let seed = 3
  const noise = new Float32Array(RATE * 2).map(() => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.6)
  await addAudio(page, 'noise.wav', noise)
  await page.locator('[data-track="clip.notes_show"]').click()
  await expect(page.getByText('No sung notes found in this clip. Notes are found in one voice singing or humming.', { exact: true })).toBeVisible()
  await expect(page.locator('.note-grid')).toHaveCount(0)
  const calls = await page.evaluate(() => (window as unknown as W).__calls)
  expect(calls.some(c => c.name === 'feature_use' && c.props.feature === 'note_pitch' && c.props.action === 'none' && c.props.count === 0)).toBe(true)
})
