import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// Controls that now agree with each other: Shift in the piano roll selects without bending, notes copy
// and paste, the roll's Grid sets the snap, small dials take the wheel, fine drags and keys (and the
// BPM a typed number), and Delete removes whatever was picked last.

interface Note { start: number; dur: number; pitch: number }
interface App {
  project: { bpm: number; tracks: { id: string; name: string; mixer: { volume: number; pan: number }; clips: { id: string; start: number; length: number; notes: Note[] }[] }[] }
  liveBend(s: number): void
  transport: { setPosition(beat: number): void }
}
type Win = Window & { __tracksApp: App; __bends: number[] }

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

/** A new empty song with one Keys clip open in the piano roll. */
async function keysClip(page: Page): Promise<void> {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await expect(songs).toBeHidden()
  const lane = (await page.locator('.lane').nth(1).boundingBox())!
  await page.mouse.dblclick(lane.x + 60, lane.y + lane.height / 2)
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.proll-scroll')).toBeVisible()
}

const keysNotes = (page: Page): Promise<Note[]> => page.evaluate(() => {
  const app = (window as unknown as Win).__tracksApp
  const clip = app.project.tracks.find(t => t.name === 'Keys')!.clips[0]
  return clip ? clip.notes.map(n => ({ start: n.start, dur: n.dur, pitch: n.pitch })).sort((a, b) => a.start - b.start || a.pitch - b.pitch) : []
})

/** The grid's top-left corner on screen and its scale: beat 0 at x0, the top row's pitch at y0. */
async function rollGeometry(page: Page): Promise<{ x0: number; y0: number; ppb: number; keyH: number; topPitch: number }> {
  return page.locator('.proll-grid').evaluate(el => {
    const r = el.getBoundingClientRect()
    return { x0: r.left, y0: r.top, ppb: 64, keyH: 13, topPitch: 107 }
  })
}

/** Scroll the roll so this pitch sits in the middle of its view, and wait until the roll keeps it there
 *  (a freshly opened clip scrolls itself to its notes a moment after it opens). */
async function centre(page: Page, pitch: number): Promise<void> {
  const scroll = page.locator('.proll-scroll')
  await expect.poll(async () => {
    const want = await scroll.evaluate((el, row) => { el.scrollTop = row * 13 + 6 - el.clientHeight / 2; return el.scrollTop }, 107 - pitch)
    await page.waitForTimeout(250)
    return (await scroll.evaluate(el => el.scrollTop)) === want
  }, { timeout: 10_000 }).toBe(true)
}

/** The screen point of a beat (inside the clip) and a pitch. */
async function at(page: Page, beat: number, pitch: number): Promise<{ x: number; y: number }> {
  const g = await rollGeometry(page)
  return { x: g.x0 + beat * g.ppb, y: g.y0 + (g.topPitch - pitch) * g.keyH + g.keyH / 2 }
}

test('Shift over the piano roll selects notes and leaves the pitch alone', async ({ page }) => {
  await keysClip(page)
  await centre(page, 61)
  for (const [beat, pitch] of [[1, 60], [2, 62]] as const) {
    const p = await at(page, beat + 0.1, pitch)
    await page.mouse.click(p.x, p.y)
  }
  await expect(page.locator('.proll-note')).toHaveCount(2)
  await page.evaluate(() => {
    const w = window as unknown as Win
    w.__bends = []
    const bend = w.__tracksApp.liveBend.bind(w.__tracksApp)
    w.__tracksApp.liveBend = s => { w.__bends.push(s); bend(s) }
  })
  const bends = (): Promise<number[]> => page.evaluate(() => (window as unknown as Win).__bends)

  // over the roll: Shift + a box selects both notes, and nothing bends
  const from = await at(page, 0.5, 64)
  const to = await at(page, 2.6, 59)
  await page.mouse.move(from.x, from.y)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect(page.locator('.proll-note-sel')).toHaveCount(2)
  expect(await bends()).toEqual([])

  // away from the roll, Left Shift still bends down
  const lane = (await page.locator('.lane').nth(2).boundingBox())!
  await page.mouse.move(lane.x + 300, lane.y + lane.height / 2)
  await page.keyboard.down('Shift')
  expect(await bends()).toEqual([-2])
  // held on into the roll, a shift-click there is a selection: the bend lets go
  const note = await at(page, 1.1, 60)
  await page.mouse.move(note.x, note.y, { steps: 4 })
  await page.mouse.down()
  expect(await bends()).toEqual([-2, 0])
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
  expect(await bends()).toEqual([-2, 0])
})

test('Copy, paste and duplicate act on the selected notes when the piano roll has them', async ({ page }) => {
  await keysClip(page)
  await centre(page, 61)
  for (const [beat, pitch] of [[0, 60], [1, 62]] as const) {
    const p = await at(page, beat + 0.1, pitch)
    await page.mouse.click(p.x, p.y)
  }
  expect(await keysNotes(page)).toEqual([{ start: 0, dur: 0.25, pitch: 60 }, { start: 1, dur: 0.25, pitch: 62 }])
  const clipCount = (): Promise<number> => page.evaluate(() => (window as unknown as Win).__tracksApp.project.tracks.reduce((n, t) => n + t.clips.length, 0))

  // both selected: Cmd/Ctrl+D puts a copy of them straight after themselves, in the same clip
  const from = await at(page, -0.0, 63)
  const to = await at(page, 1.6, 59)
  await page.mouse.move(from.x + 2, from.y)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect(page.locator('.proll-note-sel')).toHaveCount(2)
  await page.keyboard.press('ControlOrMeta+d')
  expect(await clipCount()).toBe(1)
  expect(await keysNotes(page)).toEqual([
    { start: 0, dur: 0.25, pitch: 60 }, { start: 1, dur: 0.25, pitch: 62 },
    { start: 1.25, dur: 0.25, pitch: 60 }, { start: 2.25, dur: 0.25, pitch: 62 },
  ])
  // the copies are the selection now
  await expect(page.locator('.proll-note-sel')).toHaveCount(2)

  // one note copied, pasted at the playhead (inside the clip) on the grid
  await page.keyboard.press('Escape')
  await expect(page.locator('.proll-note-sel')).toHaveCount(0)
  const first = await at(page, 0.1, 60)
  await page.keyboard.down('Shift')
  await page.mouse.click(first.x, first.y)
  await page.keyboard.up('Shift')
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+c')
  await page.evaluate(() => {
    const app = (window as unknown as Win).__tracksApp
    const clip = app.project.tracks.find(t => t.name === 'Keys')!.clips[0]
    app.transport.setPosition(clip.start + 3.1)
  })
  await page.keyboard.press('ControlOrMeta+v')
  expect(await clipCount()).toBe(1)
  expect((await keysNotes(page)).filter(n => n.start === 3)).toEqual([{ start: 3, dur: 0.25, pitch: 60 }])
  expect(await keysNotes(page)).toHaveLength(5)

  // with no notes selected the keys still copy the clip
  await page.locator('.clip').first().click()
  await page.keyboard.press('ControlOrMeta+d')
  expect(await clipCount()).toBe(2)
})
