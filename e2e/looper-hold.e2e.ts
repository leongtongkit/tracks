import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// A performer presses exactly when the grid moves: on the bar line, as a pass
// begins or ends, while another slot launches. Every control here is held
// (press-and-hold, >=150 ms) across a state change that redraws the looper
// surface, then released — the press must still land. These tests run in every
// desktop engine; they need no microphone.

interface SlotClip { notes: { start: number; dur: number; pitch: number; vel: number }[] }
type App = {
  project: {
    tracks: { id: string; name: string; kind: string; mixer: { mute: boolean; volume: number }; session: (SlotClip | null)[] }[]
  }
  looperNotice: string | null
  looperPass: { trackId: string; state: string } | null
  isSlotPlaying(trackId: string, scene: number): boolean
  launchSlot(trackId: string, scene: number): void
  liveNoteOn(pitch: number, vel?: number): void
  liveNoteOff(pitch: number): void
  emit(...events: string[]): void
  transport: { playing: boolean; positionBeat(): number; setPosition(beat: number): void }
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

async function emptySong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
  })
  await page.goto('/studio')
  await expect(page.locator('.transport-bar')).toBeVisible()
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) {
    await scrim.click({ position: { x: 5, y: 5 } })
    await expect(scrim).toBeHidden()
  }
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Songs' })).toBeVisible()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
}

async function openLooper(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Looper', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeVisible()
}

const rowLoc = (page: Page, n: number) => page.locator('.looper-rows > .looper-row').nth(n)
const recLoc = (page: Page, n: number) => rowLoc(page, n).locator('.looper-rec')

/** press a control and keep the button down; `during` runs mid-hold */
async function hold(page: Page, target: ReturnType<Page['locator']>, during: () => Promise<void>): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error('control not visible')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await during()
  await page.waitForTimeout(160) // a human press lasts ~100 ms; hold past it
  await page.mouse.up()
}

test('holding ● across a redraw still arms the pass (first press)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  // mid-hold state change: the same emit the pass's bar line produces
  await hold(page, recLoc(page, 0), () => app(page, a => a.emit('transport')))
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
})

test('holding ● across the pass bar line still finishes it (second press)', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await recLoc(page, 0).click()
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await hold(page, recLoc(page, 0), async () => {
    // the pass begins on the bar line WHILE the button is held: the redraw lands mid-press
    await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  })
  // nothing was played: the finished pass says so (a lost press would leave the pass recording forever)
  await expect(page.locator('.looper-notice')).not.toBeEmpty()
})

test('holding a pad across another slot launching still launches it', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('1')
  // a one-bar keys loop on row 1 (fixed length stops itself)
  await recLoc(page, 0).click()
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(72, 0.8) })
  await page.waitForTimeout(200)
  await app(page, a => { a.liveNoteOff(72) })
  await expect.poll(() => app(page, a => (a.project.tracks[0].session[0] ? 1 : 0)), { timeout: 12_000 }).toBe(1)
  // and on row 2, so another slot can launch mid-hold
  await page.locator('.looper-bars select').selectOption('1')
  await recLoc(page, 1).click()
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(60, 0.8) })
  await page.waitForTimeout(200)
  await app(page, a => { a.liveNoteOff(60) })
  await expect.poll(() => app(page, a => (a.project.tracks[1].session[0] ? 1 : 0)), { timeout: 12_000 }).toBe(1)
  // hold row 1's pad while row 2 launches (tracks + transport redraw mid-press)
  await hold(page, rowLoc(page, 0).locator('.looper-pad'), () => app(page, a => a.launchSlot(a.project.tracks[1].id, 0)))
  await expect.poll(() => app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0)), { timeout: 15_000 }).toBe(true)
})

test('holding M across a redraw still mutes', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await hold(page, rowLoc(page, 0).locator('.looper-mute'), () => app(page, a => a.emit('transport')))
  expect(await app(page, a => a.project.tracks[0].mixer.mute)).toBe(true)
})

test('a volume drag across a redraw still reaches its end', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  const vol = rowLoc(page, 0).locator('.looper-vol')
  const box = await vol.boundingBox()
  if (!box) throw new Error('volume slider not visible')
  const thumbX = box.x + box.width * 0.8 // the slider sits at 0.8
  await page.mouse.move(thumbX, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2, { steps: 1 }) // first step only
  await app(page, a => a.emit('transport')) // the redraw lands mid-drag
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2, { steps: 5 })
  await page.waitForTimeout(160)
  await page.mouse.up()
  expect(await app(page, a => a.project.tracks[0].mixer.volume)).toBeLessThan(0.25)
})

/** The studio's Tab is the pitch-bend lever (input/keyboard.ts — it never
 * moves focus), so a focused looper control comes from a mouse click,
 * assistive tech or script; any of them may take Enter. */
async function keyboardFocusRec(page: Page, row = 0): Promise<void> {
  await page.locator('.looper-rows > .looper-row').nth(row).locator('.looper-rec').focus()
}

test('Enter on a focused ● arms one pass and a second Enter finishes it, never rewinding', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await app(page, a => a.transport.setPosition(16)) // far from 0: a rewind would snap to it
  await keyboardFocusRec(page, 0)
  await page.keyboard.press('Enter')
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  expect(await page.locator('.looper-notice').textContent()).toBe('') // exactly one action, not two
  expect(await app(page, a => a.transport.positionBeat())).toBeGreaterThan(4) // Enter never rewound
  await page.keyboard.press('Enter')
  await expect(page.locator('.looper-notice')).not.toBeEmpty()
  expect(await app(page, a => a.transport.positionBeat())).toBeGreaterThan(4)
})

test('after a mouse click on ●, Space plays and stops the song and the pass survives', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await recLoc(page, 0).click() // a real mouse click: the control keeps focus
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  const trackId = await app(page, a => a.project.tracks[0].id)
  const wasPlaying = await app(page, a => a.transport.playing)
  await page.keyboard.press('Space')
  await expect.poll(() => app(page, a => a.transport.playing)).toBe(!wasPlaying) // the song answers
  expect(await app(page, a => a.looperPass?.trackId)).toBe(trackId) // the pass was not finished...
  expect(await app(page, a => a.looperNotice)).toBe(null) // ...so no notice was ever shown
  await page.keyboard.press('Space')
  await expect.poll(() => app(page, a => a.transport.playing)).toBe(wasPlaying)
  expect(await app(page, a => a.looperPass?.trackId)).toBe(trackId)
  expect(await app(page, a => a.looperNotice)).toBe(null)
})

test('after a mouse click on a pad, Space plays and stops the song and the loop survives', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await page.locator('.looper-bars select').selectOption('1')
  await recLoc(page, 0).click()
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(72, 0.8) })
  await page.waitForTimeout(200)
  await app(page, a => { a.liveNoteOff(72) })
  await expect.poll(() => app(page, a => (a.project.tracks[0].session[0] ? 1 : 0)), { timeout: 12_000 }).toBe(1)
  await rowLoc(page, 0).locator('.looper-pad').click() // a real mouse click launches it
  await expect.poll(() => app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0))).toBe(true)
  const wasPlaying = await app(page, a => a.transport.playing)
  await page.keyboard.press('Space')
  await expect.poll(() => app(page, a => a.transport.playing)).toBe(!wasPlaying) // the song answers
  expect(await app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0))).toBe(true) // the loop was not stopped by Space
  await page.keyboard.press('Space')
  await expect.poll(() => app(page, a => a.transport.playing)).toBe(wasPlaying)
  expect(await app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0))).toBe(true)
})
