import { expect, openStudio, test, waitForStudio } from './fixtures'

test('add track buttons fit at each channels width', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await openStudio(page)
  await page.evaluate(() => document.fonts.ready)
  const handle = page.getByRole('separator', { name: 'Resize channels' })
  const headers = page.locator('.track-headers')
  const width = async (): Promise<number> => (await headers.boundingBox())!.width

  for (const target of [216, 300, 396, 480]) {
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + target - await width(), box.y + 40, { steps: 10 })
    await page.mouse.up()
    await expect.poll(width).toBeCloseTo(target, 0)
    const buttons = await page.locator('.add-track-row button').evaluateAll(elements => elements.map(button => ({
      height: button.getBoundingClientRect().height,
      scrollWidth: button.scrollWidth,
      clientWidth: button.clientWidth,
    })))
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      expect(button.height).toBe(buttons[0].height)
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth)
    }
    if (target === 216) {
      const columns = await page.locator('.add-track-row').evaluate(row => getComputedStyle(row).gridTemplateColumns.split(' ').length)
      expect(columns).toBe(2)
    }
  }
})

test('resize channels with pointer and keyboard and remember the width', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  await openStudio(page)
  const handle = page.getByRole('separator', { name: 'Resize channels' })
  const headers = page.locator('.track-headers')
  const width = async (): Promise<number> => (await headers.boundingBox())!.width
  const drag = async (distance: number): Promise<void> => {
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + distance, box.y + 40, { steps: 10 })
    await page.mouse.up()
  }
  expect(await width()).toBeCloseTo(216, 0)
  await drag(120)
  await expect.poll(width).toBeCloseTo(336, 0)
  const tops = await page.evaluate(() => [
    document.querySelector('.track-head')!.getBoundingClientRect().top,
    document.querySelector('.lane')!.getBoundingClientRect().top,
  ])
  expect(tops[0]).toBeCloseTo(tops[1], 0)
  await drag(-1000)
  await expect.poll(width).toBeCloseTo(216, 0)
  // Exercise the extra selector as well as the normal mixer controls.
  await page.locator('.track-head-controls .seg-btn').first().click()
  const clipped = await page.locator('.track-head').evaluateAll(heads => heads.flatMap(head => {
    const bounds = head.getBoundingClientRect()
    return Array.from(head.querySelectorAll('.track-head-controls > *')).filter(child => {
      const rect = child.getBoundingClientRect()
      return rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom
    }).map(child => child.outerHTML)
  }))
  expect(clipped).toEqual([])
  await drag(1000)
  await expect.poll(width).toBeCloseTo(480, 0)
  await page.reload()
  await waitForStudio(page)
  await expect.poll(width).toBeCloseTo(480, 0)
  await handle.dblclick()
  await expect.poll(width).toBeCloseTo(216, 0)
  await handle.focus()
  await page.evaluate(() => {
    const keys: string[] = []
    ;(window as Window & { observedKeys: string[] }).observedKeys = keys
    window.addEventListener('keydown', event => keys.push(event.key))
  })
  await page.keyboard.press('ArrowRight')
  await expect.poll(width).toBeCloseTo(232, 0)
  expect(await page.evaluate(() => (window as Window & { observedKeys: string[] }).observedKeys)).toEqual([])
  await page.keyboard.press('ArrowRight')
  await expect.poll(width).toBeCloseTo(248, 0)
})
