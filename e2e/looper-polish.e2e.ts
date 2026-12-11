import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

// The two performer fixes before go-live (wi-14a82ca2): a looper notice must
// not move the controls, and an undo must not stop a playing loop whose clip
// survives it. Runs in every desktop engine; no microphone needed.

interface SlotClip { id: string; notes: { start: number; dur: number; pitch: number; vel: number }[] }
type App = {
  project: {
    tracks: { id: string; kind: string; mixer: { mute: boolean; volume: number }; session: (SlotClip | null)[] }[]
  }
  looperNotice: string | null
  isSlotPlaying(trackId: string, scene: number): boolean
  liveNoteOn(pitch: number, vel?: number): void
  liveNoteOff(pitch: number): void
  emit(...events: string[]): void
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

/** one fixed one-bar keys loop on row 1, launched */
async function launchedLoop(page: Page): Promise<string> {
  await page.locator('.looper-bars select').selectOption('1')
  const rec = page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-rec')
  await rec.click()
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(72, 0.8) })
  await page.waitForTimeout(200)
  await app(page, a => { a.liveNoteOff(72) })
  await expect.poll(() => app(page, a => (a.project.tracks[0].session[0] ? 1 : 0)), { timeout: 12_000 }).toBe(1)
  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-pad').click()
  await expect.poll(() => app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0))).toBe(true)
  return app(page, a => a.project.tracks[0].id)
}

test('a notice shows and clears without moving any control', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  const pad = page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-pad')
  const before = await pad.boundingBox()
  // an empty pass shows the notice (second press before the bar)
  await page.locator('.looper-bars select').selectOption('0')
  const rec = page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-rec')
  await rec.click()
  await expect.poll(() => page.locator('.looper-rec-armed, .looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await rec.click()
  await expect(page.locator('.looper-notice')).not.toBeEmpty()
  const during = await pad.boundingBox()
  await page.waitForTimeout(3000) // the notice clears on its own
  await expect(page.locator('.looper-notice')).toBeEmpty()
  const after = await pad.boundingBox()
  expect(during).toEqual(before)
  expect(after).toEqual(before)
})

test('undo of a mute keeps the playing loop playing', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  await launchedLoop(page)
  await page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-mute').click()
  await expect.poll(() => app(page, a => a.project.tracks[0].mixer.mute)).toBe(true)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => app(page, a => a.project.tracks[0].mixer.mute)).toBe(false) // the mute reverted
  expect(await app(page, a => a.isSlotPlaying(a.project.tracks[0].id, 0))).toBe(true) // and the loop is still playing
  expect(await app(page, a => (a.project.tracks[0].session[0] ? `${a.project.tracks[0].session[0].length}:${a.project.tracks[0].session[0].notes.length}` : null))).toBe('4:1') // its clip untouched
})
