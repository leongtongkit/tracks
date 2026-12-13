import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, openStudio, PHONE, stubThirdParty, tapOutput, test, TRACKS_URL, waitAudible } from './fixtures'

// The crusher used to load its audio worklet on every track at boot, even switched off. Loading
// any audio worklet moves WebKit's rendering onto a worklet thread, and on Linux that move could
// leave the page waiting on its audio output for good, a moment into the boot. Now the studio and
// the phone player start with no audio worklet, and the crusher loads its own when switched on. The firefox and
// webkit legs run in the engines shard (their projects match this file).

const SONG = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))

// every audio worklet module the page loads, recorded in the page (chromium does not report a
// worklet's module fetch as a page request)
async function recordWorklets(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __worklets: string[] }
    w.__worklets = []
    const add = AudioWorklet.prototype.addModule
    AudioWorklet.prototype.addModule = function (this: AudioWorklet, url: string | URL, ...rest: [WorkletOptions?]) {
      w.__worklets.push(new URL(String(url), location.href).pathname)
      return add.call(this, url, ...rest)
    }
  })
  return () => page.evaluate(() => (window as unknown as { __worklets: string[] }).__worklets)
}

test('the studio boots with no audio worklet, and the crusher loads its own when switched on', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  const loads = await recordWorklets(page)
  await openStudio(page)
  // every track's sound is built once the audio engine is up
  await expect.poll(() => page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: { song: { channels: Map<string, unknown> } | null } }).__tracksApp
    return app.song?.channels.size ?? 0
  })).toBeGreaterThan(0)
  await page.waitForTimeout(500)
  expect(await loads(), 'no audio worklet is loaded at boot').toEqual([])

  // open the first track's instrument and switch its crusher on
  await page.locator('.track-name').nth(0).click()
  const crush = page.getByRole('switch', { name: 'Crush on', exact: true })
  await crush.scrollIntoViewIfNeeded()
  await crush.click()
  await expect(crush).toHaveAttribute('aria-checked', 'true')
  await expect.poll(loads, { message: 'switching the crusher on loads its worklet' }).toEqual(['/worklets/bitcrusher.js'])

  // off and on again: nothing more to load
  await crush.click()
  await expect(crush).toHaveAttribute('aria-checked', 'false')
  await crush.click()
  await expect(crush).toHaveAttribute('aria-checked', 'true')
  await page.waitForTimeout(500)
  expect(await loads()).toEqual(['/worklets/bitcrusher.js'])
})

test('the phone player opens and plays a song with no audio worklet', async ({ browser }) => {
  test.setTimeout(120_000)
  const phone = await browser.newContext(PHONE)
  await stubThirdParty(phone)
  const page = await phone.newPage()
  const loads = await recordWorklets(page)
  try {
    await tapOutput(page)
    await page.goto(TRACKS_URL + '/studio')
    await expect(page.locator('[data-choice=openfile]')).toBeVisible({ timeout: 15_000 })
    await page.setInputFiles('input[type=file]', SONG)
    const play = page.getByRole('button', { name: /^play$/i })
    await expect(play).toBeEnabled({ timeout: 30_000 })
    await play.click()
    expect(await waitAudible(page), 'the phone plays the song').toBe(true)
    expect(await loads(), 'no audio worklet is loaded on the phone').toEqual([])
  } finally {
    await phone.close()
  }
})
