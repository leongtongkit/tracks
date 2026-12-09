import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, waitForStudio } from './fixtures'

// The drum grid's Pattern button fills one row with an even rhythm (one undo step), and Chance mode
// gives a lit step a 75 / 50 / 25 percent chance of playing. Both survive a reload.

type Call = { name: string; props?: Record<string, unknown> }
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => ((window as unknown as { __calls?: Call[] }).__calls ?? []).slice())
const tb = (page: Page, n: string) => page.locator(`[data-track="${n}"]`)
const cell = (page: Page, label: string, step: number) => page.getByRole('button', { name: `${label}, bar 1, step ${step}`, exact: true })

async function litSteps(page: Page, label: string): Promise<number[]> {
  const out: number[] = []
  for (let s = 1; s <= 16; s++) if ((await cell(page, label, s).getAttribute('aria-pressed')) === 'true') out.push(s - 1)
  return out
}

test('Pattern fills a row, Chance thins a step, and undo and reload keep it right', async ({ page }) => {
  test.setTimeout(120_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()

  await tb(page, 'track.add.drums').click()
  const lane = page.locator('.lane').nth(4)
  const box = (await lane.boundingBox())!
  await page.mouse.dblclick(box.x + 6, box.y + box.height / 2)
  await expect(page.locator('.sgrid-grid')).toBeVisible()

  // a hit on another row must stay put
  await cell(page, 'Snare', 5).click()

  // Pattern on the Kick row: 3 hits in 8 steps, no turn
  await tb(page, 'clip.step_pattern').first().click()
  const pop = page.locator('.sgrid-pop')
  await expect(pop).toBeVisible()
  await pop.getByLabel('Hits').fill('3')
  await pop.getByLabel('Steps').fill('8')
  await pop.getByLabel('Turn').fill('0')
  // Esc closes it, and it opens again
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  await tb(page, 'clip.step_pattern').first().click()
  await page.locator('.sgrid-pop').getByLabel('Hits').fill('3')
  await page.locator('.sgrid-pop').getByLabel('Steps').fill('8')
  await page.locator('.sgrid-pop').getByLabel('Turn').fill('0')
  await tb(page, 'clip.step_pattern_fill').click()
  await expect(pop).toHaveCount(0)
  expect(await litSteps(page, 'Kick')).toEqual([0, 3, 6, 8, 11, 14])
  expect(await litSteps(page, 'Snare')).toEqual([4])
  expect((await calls(page)).find(c => c.name === 'drum_pattern_fill')?.props).toEqual({ hits: 3, steps: 8, turn: 0 })

  // the last row's popover opens inside the grid (above its button when there is no room below)
  const lastPattern = tb(page, 'clip.step_pattern').last()
  await lastPattern.scrollIntoViewIfNeeded()
  await lastPattern.click()
  await expect(pop).toBeVisible()
  await expect(pop).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => {
    const p = document.querySelector('.sgrid-pop')!.getBoundingClientRect(), g = document.querySelector('.sgrid')!.getBoundingClientRect()
    return p.top >= g.top - 0.5 && p.bottom <= g.bottom + 0.5 && p.left >= g.left - 0.5 && p.right <= g.right + 0.5
  })).toBe(true)
  await tb(page, 'clip.step_pattern_fill').click({ trial: true })
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  await page.locator('.sgrid-scroll').evaluate(el => { el.scrollTop = 0 })

  // a click outside closes the popover
  await tb(page, 'clip.step_pattern').first().click()
  await expect(pop).toBeVisible()
  await page.locator('.sgrid-hint').click()
  await expect(pop).toHaveCount(0)

  // Chance mode: two clicks on a lit step take it to 50%
  const chanceBtn = tb(page, 'clip.step_chance_mode')
  await chanceBtn.click()
  await expect(chanceBtn).toHaveAttribute('aria-pressed', 'true')
  const kick4 = cell(page, 'Kick', 4)
  await kick4.click()
  await kick4.click()
  await expect(kick4).toHaveAttribute('data-chance', '0.5')
  await expect(kick4).toHaveAttribute('title', 'Chance 50%')
  const opacity = Number(await kick4.evaluate(el => getComputedStyle(el).opacity))
  expect(opacity).toBeLessThan(0.8)
  expect(opacity).toBeGreaterThan(0.5)
  expect(await litSteps(page, 'Kick')).toEqual([0, 3, 6, 8, 11, 14]) // still lit
  expect((await calls(page)).filter(c => c.name === 'step_chance_set').map(c => c.props?.chance)).toEqual([0.75, 0.5])
  await chanceBtn.click()

  // let the autosave land, then reload: the pattern and the chance are still there
  await page.waitForTimeout(2500)
  await page.reload()
  await waitForStudio(page)
  await page.locator('.lane .clip').first().click()
  await expect(page.locator('.sgrid-grid')).toBeVisible({ timeout: 20_000 })
  expect(await litSteps(page, 'Kick')).toEqual([0, 3, 6, 8, 11, 14])
  await expect(cell(page, 'Kick', 4)).toHaveAttribute('data-chance', '0.5')

  // one undo after a fill puts the row back
  await tb(page, 'clip.step_pattern').first().click()
  await page.locator('.sgrid-pop').getByLabel('Hits').fill('8')
  await page.locator('.sgrid-pop').getByLabel('Steps').fill('8')
  await tb(page, 'clip.step_pattern_fill').click()
  expect(await litSteps(page, 'Kick')).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
  await page.evaluate(() => (window as unknown as { __tracksApp: { undo(): void } }).__tracksApp.undo())
  await expect.poll(() => litSteps(page, 'Kick')).toEqual([0, 3, 6, 8, 11, 14])
  await expect(cell(page, 'Kick', 4)).toHaveAttribute('data-chance', '0.5')
})
