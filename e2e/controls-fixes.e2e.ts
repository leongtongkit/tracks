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

/** The screen point of a beat (inside the clip) and a pitch. The roll is rebuilt after each edit and gets
 *  its scroll back on the next frame, so this waits for two frames before it measures. */
async function at(page: Page, beat: number, pitch: number): Promise<{ x: number; y: number }> {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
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

test("The roll's Grid sets where notes land when you draw, move and resize them, down to 1/32", async ({ page }) => {
  await keysClip(page)
  await centre(page, 61)
  const grid = page.locator('[data-track="clip.note_grid"]')
  const step = 64 / 8 // one 1/32 step on screen

  // 1/32: a click lands on the 1/32 step under the pointer
  await grid.selectOption('0.125')
  let p = await at(page, 0.15, 60)
  await page.mouse.click(p.x, p.y)
  expect(await keysNotes(page)).toEqual([{ start: 0.125, dur: 0.125, pitch: 60 }])

  // made longer by two 1/32 steps from its right edge
  await at(page, 0, 60)
  const edge = (await page.locator('.proll-note .proll-note-grip').first().boundingBox())!
  const ex = edge.x + edge.width / 2
  const ey = edge.y + edge.height / 2
  await page.mouse.move(ex, ey)
  await page.mouse.down()
  await page.mouse.move(ex + step, ey, { steps: 2 })
  await page.mouse.move(ex + 2 * step, ey, { steps: 2 })
  await page.mouse.up()
  expect(await keysNotes(page)).toEqual([{ start: 0.125, dur: 0.375, pitch: 60 }])

  // moved by two 1/32 steps (pressed near its left end, away from the edge that resizes)
  p = await at(page, 0.125 + 0.08, 60)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x + step, p.y, { steps: 2 })
  await page.mouse.move(p.x + 2 * step, p.y, { steps: 2 })
  await page.mouse.up()
  expect(await keysNotes(page)).toEqual([{ start: 0.375, dur: 0.375, pitch: 60 }])

  // 1/4: a click lands on the beat, and a drawn note grows a beat at a time
  await grid.selectOption('1')
  p = await at(page, 1.6, 62)
  await page.mouse.click(p.x, p.y)
  p = await at(page, 2.1, 64)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  const end = await at(page, 3.6, 64)
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up()
  expect(await keysNotes(page)).toEqual([
    { start: 0.375, dur: 0.375, pitch: 60 }, { start: 1, dur: 1, pitch: 62 }, { start: 2, dur: 2, pitch: 64 },
  ])
})

test('Small dials take the wheel, a Shift fine drag and the arrow keys, and the BPM takes a typed number', async ({ page }) => {
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await expect(songs).toBeHidden()
  const bpm = (): Promise<number> => page.evaluate(() => (window as unknown as Win).__tracksApp.project.bpm)
  const volume = (): Promise<number> => page.evaluate(() => (window as unknown as Win).__tracksApp.project.tracks[0].mixer.volume)
  // keys the dials keep never reach the page's own shortcuts (notes, octave); those skip typing boxes
  await page.evaluate(() => {
    const w = window as unknown as { __keys: string[] }
    w.__keys = []
    window.addEventListener('keydown', e => {
      if (e.key !== 'Shift' && (e.target as Element).tagName !== 'INPUT') w.__keys.push(e.key)
    })
  })
  const pageKeys = (): Promise<string[]> => page.evaluate(() => (window as unknown as { __keys: string[] }).__keys)

  const chip = page.locator('[data-track="toolbar.tempo"]')
  const start = await bpm()

  // the wheel: 3% of 40-240 a notch, Shift for 0.5%
  await chip.hover()
  await page.mouse.wheel(0, -100)
  await expect.poll(bpm).toBe(start + 6)
  await expect(chip).toHaveAttribute('role', 'slider')
  await page.keyboard.down('Shift')
  await page.mouse.wheel(0, -100)
  await page.keyboard.up('Shift')
  await expect.poll(bpm).toBe(start + 7)

  // a Shift drag is six times finer than a plain one
  const box = (await chip.boundingBox())!
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await page.mouse.move(cx, cy)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(cx, cy - 30, { steps: 10 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  const fine = await bpm() - (start + 7)
  expect(fine).toBeGreaterThanOrEqual(5)
  expect(fine).toBeLessThanOrEqual(8)

  // arrow keys on the focused chip: 2% a press, Shift for 0.5%, Home resets
  await expect(chip).toBeFocused()
  const before = await bpm()
  await page.keyboard.press('ArrowUp')
  await expect.poll(bpm).toBe(before + 4)
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(bpm).toBe(before + 3)
  await page.keyboard.press('Home')
  await expect.poll(bpm).toBe(120)

  // typed: a digit opens a box, Enter sets it; out of range is held to the range; Escape keeps the old value
  await page.keyboard.press('9')
  const box2 = page.locator('.mini-dial-input')
  await expect(box2).toBeFocused()
  await page.keyboard.type('5')
  await page.keyboard.press('Enter')
  await expect(box2).toHaveCount(0)
  await expect.poll(bpm).toBe(95)
  await expect(chip).toBeFocused()
  await expect(chip).toHaveText('95')
  await page.keyboard.press('Enter')
  await expect(box2).toHaveValue('95')
  await page.keyboard.type('300')
  await page.keyboard.press('Enter')
  await expect.poll(bpm).toBe(240)
  await page.keyboard.press('Enter')
  await page.keyboard.type('70')
  await page.keyboard.press('Escape')
  await expect(box2).toHaveCount(0)
  expect(await bpm()).toBe(240)
  expect(await pageKeys()).toEqual([])

  // a track's Vol dial: the wheel and the keys too
  const vol = page.locator('[data-track="track.volume"]').first()
  const v0 = await volume()
  await vol.hover()
  await page.mouse.wheel(0, 100)
  await expect.poll(volume).toBeCloseTo(v0 - 0.03, 5)
  await vol.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(volume).toBeCloseTo(v0 - 0.01, 5)
  expect(await pageKeys()).toEqual([])
})

test('Delete removes whatever was picked last: the notes picked in the roll, or the clip', async ({ page }) => {
  await keysClip(page)
  await centre(page, 61)
  for (const [beat, pitch] of [[0, 60], [1, 62], [2, 64]] as const) {
    const p = await at(page, beat + 0.1, pitch)
    await page.mouse.click(p.x, p.y)
  }
  const clips = (): Promise<number> => page.evaluate(() => (window as unknown as Win).__tracksApp.project.tracks.reduce((n, t) => n + t.clips.length, 0))
  const shiftClick = async (beat: number, pitch: number): Promise<void> => {
    const p = await at(page, beat, pitch)
    await page.keyboard.down('Shift')
    await page.mouse.click(p.x, p.y)
    await page.keyboard.up('Shift')
  }

  // notes picked, then the keys go elsewhere (the BPM chip): Delete still takes the notes, not the clip
  await shiftClick(0.1, 60)
  await page.locator('[data-track="toolbar.tempo"]').click()
  await page.keyboard.press('Delete')
  expect(await clips()).toBe(1)
  expect((await keysNotes(page)).map(n => n.pitch)).toEqual([62, 64])

  // a picked note moved: Delete takes the note
  await shiftClick(1.1, 62)
  const from = await at(page, 1.1, 62)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 64, from.y, { steps: 4 })
  await page.mouse.up()
  expect(await keysNotes(page)).toEqual([{ start: 2, dur: 0.25, pitch: 62 }, { start: 2, dur: 0.25, pitch: 64 }])
  await page.keyboard.press('Delete')
  expect(await clips()).toBe(1)
  expect((await keysNotes(page)).map(n => n.pitch)).toEqual([64])

  // a note picked, then the clip: Delete takes the clip
  await shiftClick(2.1, 64)
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
  await page.locator('.clip').first().click()
  await page.keyboard.press('Delete')
  expect(await clips()).toBe(0)
})

test('A plain click on a note selects just that note: Delete, copy and paste act on it', async ({ page }) => {
  await keysClip(page)
  await centre(page, 61)
  for (const [beat, pitch] of [[0, 60], [1, 62], [2, 64]] as const) {
    const p = await at(page, beat + 0.1, pitch)
    await page.mouse.click(p.x, p.y)
  }
  const clips = (): Promise<number> => page.evaluate(() => (window as unknown as Win).__tracksApp.project.tracks.reduce((n, t) => n + t.clips.length, 0))
  const click = async (beat: number, pitch: number): Promise<void> => {
    const p = await at(page, beat, pitch)
    await page.mouse.click(p.x, p.y)
  }
  await expect(page.locator('.proll-note-sel')).toHaveCount(0)

  // click a note, Delete: only that note goes, the clip stays
  await click(1.1, 62)
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
  await expect(page.locator('.proll-bar-hint')).toHaveText('1 of 3 notes selected — click or shift-drag to select, Delete removes')
  await page.keyboard.press('Delete')
  expect(await clips()).toBe(1)
  expect((await keysNotes(page)).map(n => n.pitch)).toEqual([60, 64])

  // click a note, Cmd/Ctrl+C, then V: one note pasted at the playhead
  await click(0.1, 60)
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+c')
  await page.evaluate(() => {
    const app = (window as unknown as Win).__tracksApp
    const clip = app.project.tracks.find(t => t.name === 'Keys')!.clips[0]
    app.transport.setPosition(clip.start + 3.1)
  })
  await page.keyboard.press('ControlOrMeta+v')
  expect(await clips()).toBe(1)
  expect(await keysNotes(page)).toEqual([{ start: 0, dur: 0.25, pitch: 60 }, { start: 2, dur: 0.25, pitch: 64 }, { start: 3, dur: 0.25, pitch: 60 }])

  // a click on another note picks it instead
  await click(2.1, 64)
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
  expect(await page.locator('.proll-note-sel').evaluate(el => (el as HTMLElement).style.left)).toBe(`${2 * 64}px`)

  // a click on empty space clears the selection (and draws a note there, as before): Delete leaves the notes
  await click(1.1, 66)
  await expect(page.locator('.proll-note-sel')).toHaveCount(0)
  const drawn = await keysNotes(page)
  expect(drawn).toHaveLength(4)
  await page.keyboard.press('Delete')
  expect(await clips()).toBe(1)
  expect(await keysNotes(page)).toEqual(drawn)
})

test('A double-click still removes a note, and a drag still moves it (picked) or the picked group', async ({ page }) => {
  await keysClip(page)
  await centre(page, 61)
  for (const [beat, pitch] of [[0, 60], [1, 62]] as const) {
    const p = await at(page, beat + 0.1, pitch)
    await page.mouse.click(p.x, p.y)
  }
  // double-click removes it, and leaves nothing picked: Delete then removes nothing
  const first = await at(page, 0.1, 60)
  await page.mouse.dblclick(first.x, first.y)
  expect(await keysNotes(page)).toEqual([{ start: 1, dur: 0.25, pitch: 62 }])
  await expect(page.locator('.proll-note-sel')).toHaveCount(0)
  await page.keyboard.press('Delete')
  expect(await keysNotes(page)).toEqual([{ start: 1, dur: 0.25, pitch: 62 }])

  // a drag moves the note and picks it
  const from = await at(page, 1.1, 62)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 64, from.y, { steps: 4 })
  await page.mouse.up()
  expect(await keysNotes(page)).toEqual([{ start: 2, dur: 0.25, pitch: 62 }])
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)

  // two notes picked with a Shift box: dragging one moves both; a click without moving picks that one alone
  const again = await at(page, 0.1, 60)
  await page.mouse.click(again.x, again.y)
  const a = await at(page, 0, 63)
  const b = await at(page, 2.6, 59)
  await page.mouse.move(a.x + 2, a.y)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect(page.locator('.proll-note-sel')).toHaveCount(2)
  const grab = await at(page, 0.1, 60)
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  await page.mouse.move(grab.x + 64, grab.y, { steps: 4 })
  await page.mouse.up()
  expect(await keysNotes(page)).toEqual([{ start: 1, dur: 0.25, pitch: 60 }, { start: 3, dur: 0.25, pitch: 62 }])
  await expect(page.locator('.proll-note-sel')).toHaveCount(2)
  await page.mouse.click(grab.x + 64, grab.y)
  await expect(page.locator('.proll-note-sel')).toHaveCount(1)
})
