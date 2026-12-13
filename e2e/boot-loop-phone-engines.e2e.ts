import { expect, test } from './fixtures'

// Boots the studio in WebKit over and over (run with --repeat-each) to catch the rare boot where the
// page stops answering; the hang watch records each WebKit process's stacks when one does.
test('the studio boots and keeps answering', async ({ page }) => {
  test.setTimeout(45_000)
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  expect(await page.evaluate(() => 1)).toBe(1)
})
