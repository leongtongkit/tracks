import { expect, openStudio, test } from './fixtures'

test('WAV export offers a share link', async ({ page }) => {
  await openStudio(page)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export WAV' }).click()])
  expect(download.suggestedFilename()).toMatch(/\.wav$/)
  const offer = page.getByRole('status').filter({ hasText: 'Exported. Share a link to this song?' })
  await expect(offer).toBeVisible()
  await offer.getByRole('button', { name: 'Share a link' }).click()
  await expect(page.getByRole('dialog', { name: 'Share song' })).toBeVisible()
})

test('backup reminder follows active editing and stays dismissed after reload', async ({ page }) => {
  await page.clock.install()
  await openStudio(page)
  const edit = () => page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: { project: { bpm: number }; setBpm: (bpm: number) => void } }).__tracksApp
    app.setBpm(app.project.bpm === 120 ? 121 : 120)
  })
  await edit()
  await page.clock.runFor('00:02') // autosave gives the song its id
  await edit()
  // 10 idle minutes count as 2: 2 + 17 active minutes = 19, still under 20
  await page.clock.runFor('10:00')
  for (let i = 0; i < 17; i++) { await edit(); await page.clock.runFor('01:00') }
  await expect(page.getByText('Keep a copy:')).toBeHidden()
  await edit()
  await page.clock.runFor('01:05')
  await expect(page.getByText('Keep a copy:')).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'download a backup.', exact: true }).click()])
  expect(download.suggestedFilename()).toMatch(/\.tracks\.json$/)
  await page.reload()
  await expect(page.getByText('Keep a copy:')).toBeHidden()
})
