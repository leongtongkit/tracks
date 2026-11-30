import type { Page } from '@playwright/test'
import { expect, openStudio, test, waitForStudio } from './fixtures'

// Light mode: a Settings toggle that is remembered, and a switch that turns itself on when playing stutters.
// The stutter is fed to the app's own counter callback, so the rule is tested without needing a slow machine.

type Snap = { dropouts: number; slowFrames: number; playSeconds: number }
type PerfWindow = { __tracksPerf: { onChange: (s: Snap) => void; snapshot: () => Snap } }

const html = (page: Page) => page.locator('html')
const stored = (page: Page): Promise<string | null> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('tracks.settings.v1') ?? '{}') as { lightMode?: string }).lightMode ?? null)
const feed = (page: Page, s: Snap): Promise<void> =>
  page.evaluate(snap => (window as unknown as PerfWindow).__tracksPerf.onChange(snap), s)

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const toggle = page.locator('[data-track="settings.light_mode"]')
  await expect(toggle).toBeVisible()
  return toggle
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

test('the light mode toggle is remembered across visits', async ({ page }) => {
  await openStudio(page)
  await expect(html(page)).toHaveAttribute('data-light', 'off')
  let toggle = await openSettings(page)
  await expect(toggle).not.toBeChecked()

  await toggle.check()
  await expect(html(page)).toHaveAttribute('data-light', 'on')
  expect(await stored(page)).toBe('on')

  await page.reload()
  await waitForStudio(page)
  await expect(html(page)).toHaveAttribute('data-light', 'on')
  toggle = await openSettings(page)
  await expect(toggle).toBeChecked()

  await toggle.uncheck()
  await expect(html(page)).toHaveAttribute('data-light', 'off')
  await page.reload()
  await waitForStudio(page)
  await expect(html(page)).toHaveAttribute('data-light', 'off')
  expect(await stored(page)).toBe('off')
})

test('light mode turns itself on when playing stutters, for this visit only', async ({ page }) => {
  await openStudio(page)
  // the counter follows the transport
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  const played = await page.evaluate(() => (window as unknown as PerfWindow).__tracksPerf.snapshot().playSeconds)
  expect(played).toBeGreaterThan(1)

  // under 10 s of playing is too soon to judge
  await feed(page, { dropouts: 5, slowFrames: 40, playSeconds: 9.9 })
  await expect(html(page)).toHaveAttribute('data-light', 'off')
  // 10 s with 3 dropouts crosses the line
  await feed(page, { dropouts: 3, slowFrames: 0, playSeconds: 10 })
  await expect(html(page)).toHaveAttribute('data-light', 'on')
  await expect(page.locator('.toast').filter({ hasText: 'Light mode is on to keep playback smooth' })).toHaveCount(1)
  expect(await stored(page)).not.toBe('on')
  await expect(await openSettings(page)).toBeChecked()

  // the next visit measures again
  await page.reload()
  await waitForStudio(page)
  await expect(html(page)).toHaveAttribute('data-light', 'off')
})

test('light mode set to off never turns itself on', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('tracks.settings.v1', JSON.stringify({ lightMode: 'off' }))
      sessionStorage.setItem('seeded', '1')
    }
  })
  await openStudio(page)
  await feed(page, { dropouts: 9, slowFrames: 300, playSeconds: 60 })
  await page.waitForTimeout(300)
  await expect(html(page)).toHaveAttribute('data-light', 'off')
  await expect(page.locator('.toast')).toHaveCount(0)
})
