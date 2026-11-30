import { TRACKS_URL, expect, test } from './fixtures'

test.use({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

test('phone actions fit and open the sheet editor', async ({ page }) => {
  await page.goto(`${TRACKS_URL}/studio`)
  for (const name of ['Open the sheet music editor', 'Play a demo song', 'Send this link to my computer']) {
    const action = page.getByRole(name.startsWith('Open') ? 'link' : 'button', { name })
    await expect(action).toBeVisible()
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.getByRole('link', { name: 'Open the sheet music editor' }).tap()
  await expect(page).toHaveURL(/\/sheet-music/)
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
})

test('demo opens the player without loading the studio', async ({ page }) => {
  const requests: string[] = []
  page.on('request', request => requests.push(request.url()))
  await page.goto(`${TRACKS_URL}/studio`)
  await page.getByRole('button', { name: 'Play a demo song' }).tap()
  await expect(page.locator('.shared-player')).toBeVisible()
  await page.waitForFunction(() => window.__tracksPlayer && window.__tracksPlayer.state !== 'loading')
  expect(await page.evaluate(() => window.__tracksPlayer.state)).not.toBe('error')
  expect(requests.filter(url => /\/boot(?:-[^/]+\.js|\.ts)/.test(url))).toEqual([])
  // Back leaves the player for the phone page again (a reload, so no song keeps playing)
  await page.locator('.shared-player').getByRole('button', { name: 'Play' }).tap()
  await page.waitForFunction(() => window.__tracksPlayer.state === 'playing')
  await page.goBack()
  await page.waitForFunction(() => !window.__tracksPlayer)
  await expect(page.getByRole('button', { name: 'Play a demo song' })).toBeVisible()
  await expect(page.locator('.shared-player')).toHaveCount(0)
})

test('send uses the share sheet', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'share', { value: (data: ShareData) => { (window as unknown as { shared: ShareData }).shared = data; return Promise.resolve() } }))
  await page.goto(`${TRACKS_URL}/studio`)
  await page.getByRole('button', { name: 'Send this link to my computer' }).tap()
  expect(await page.evaluate(() => (window as unknown as { shared: ShareData }).shared.url)).toBe('https://freetracks.app/studio')
})

test('send copies when share is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: undefined })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.resolve() } })
  })
  await page.goto(`${TRACKS_URL}/studio`)
  await page.getByRole('button', { name: 'Send this link to my computer' }).tap()
  await expect(page.getByText('Link copied. Open it on your computer.')).toBeVisible()
})
