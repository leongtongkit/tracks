import { expect, openStudio, test } from './fixtures'

// A microphone problem shows wherever the person is (wi-c74bfb03, point 3): this file
// launches without the fake-microphone flags, so getUserMedia is denied outright.

interface App { armedTrackId: string | null }

test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } })

test('a microphone problem shows on the transport bar, wherever the person is', async ({ page }) => {
  test.setTimeout(90_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const tb = (n: string) => page.locator(`[data-track="${n}"]`)
  await tb('track.add.audio').click()
  // sit on the Mixer tab — not the audio editor where the message already lived
  await tb('clip.panel.mixer').click()
  await tb('toolbar.record').click()
  const notice = page.locator('.mic-error-notice')
  await expect(notice).toBeVisible({ timeout: 15_000 })
  await expect(notice).toContainText(/microphone/i)
})
