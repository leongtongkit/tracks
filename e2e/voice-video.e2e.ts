import { expect, openStudio, test, TRACKS_URL } from './fixtures'

const VIDEO = '/media/singing-howto.mp4'

test('help offers the video without downloading it until requested', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#singing')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#singing video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('poster', '/media/singing-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/singing-howto.en.vtt')
  await expect(captions).toHaveAttribute('srclang', 'en')
  await expect(captions).toHaveAttribute('label', 'English')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])

  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  const vtt = await request.get(TRACKS_URL + '/media/singing-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
})

test('studio opens the video on request and restores focus on close', async ({ page }) => {
  const downloads: string[] = []
  const engine: string[] = []
  page.on('request', r => {
    if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url())
    if (/voice-worker|chimera|cmudict/.test(r.url())) engine.push(r.url())
  })
  await openStudio(page)
  await page.waitForLoadState('networkidle')
  expect(engine).toEqual([])
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const watch = page.getByRole('button', { name: 'Watch how' })
  await expect(watch).toBeVisible()
  expect(downloads).toEqual([])
  await watch.click()
  const dialog = page.getByRole('dialog', { name: 'How to make Tracks sing' })
  await expect(dialog).toBeVisible()
  await expect.poll(() => dialog.locator('video').evaluate(el => (el as HTMLVideoElement).currentSrc)).toMatch(/\/media\/singing-howto\.mp4$/)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(watch).toBeFocused()
})
