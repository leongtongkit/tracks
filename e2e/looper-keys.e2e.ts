import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The mic-free half of the looper suite: keyboard loops overdub and undo
// restores them exactly. It runs in every engine — WebKit and Firefox have no
// fake microphone, so their cross-engine gate is this file (the microphone
// tests live in looper.e2e.ts, Chromium-only).

interface SlotClip { notes: unknown[] }
type App = {
  project: { tracks: { id: string; kind: string; clips: SlotClip[]; session: (SlotClip | null)[] }[] }
  looperMode: boolean
  transport: { playing: boolean }
  liveNoteOn(pitch: number, vel?: number): void
  liveNoteOff(pitch: number): void
}
const app = <T>(page: Page, fn: (a: App) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

async function emptySong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
}

async function openLooper(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Looper', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeVisible()
}

const rec = (page: Page, n: number): Promise<void> =>
  page.locator('.looper-rows > .looper-row').nth(n).locator('.looper-rec').click().then()

test('a keyboard loop overdubs and undo restores it exactly', async ({ page }) => {
  await emptySong(page)
  await openLooper(page)
  // the empty song's first track is an instrument: record keys into slot 1
  const kind = await app(page, a => a.project.tracks[0].kind)
  expect(['synth', 'drums', 'sampler', 'pads']).toContain(kind)

  await page.locator('.looper-bars select').selectOption('1')
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  // play a note into the loop through the same live path the keyboard uses
  await app(page, a => { a.liveNoteOn(60, 0.8) })
  await page.waitForTimeout(300)
  await app(page, a => { a.liveNoteOff(60) })
  await page.waitForTimeout(2200) // let the bar pass
  await rec(page, 0) // finish

  const first = await app(page, a => a.project.tracks[0].session[0]?.notes.map(n => [n.start, n.dur, n.pitch]))
  expect(first?.length).toBe(1)

  // overdub a second layer
  await rec(page, 0)
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await app(page, a => { a.liveNoteOn(67, 0.7) })
  await page.waitForTimeout(250)
  await app(page, a => { a.liveNoteOff(67) })
  await page.waitForTimeout(2200)
  await rec(page, 0)

  const both = await app(page, a => a.project.tracks[0].session[0]?.notes.map(n => n.pitch))
  expect(both?.sort()).toEqual([60, 67])

  // undo restores the exact first layer
  await page.getByRole('button', { name: 'Undo layer' }).click()
  const undone = await app(page, a => a.project.tracks[0].session[0]?.notes.map(n => [n.start, n.dur, n.pitch]))
  expect(undone).toEqual(first)
})
