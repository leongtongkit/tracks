import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// Drum and sampler pads play by key position, so each pad shows the letter printed on that key in the
// visitor's keyboard layout (the browser's layout map), QWERTY where the browser has none or refuses it.
// The Instrument tab's line for drums points at the step grid, in every language.

const QWERTY_DRUMS = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U']
const QWERTY_PADS = ['Z', 'X', 'C', 'V', 'A', 'S', 'D', 'F', 'Q', 'W', 'E', 'R', '1', '2', '3', '4']
const HINT = 'Tap a pad or press its key to hear it. To write a beat, make a drum clip and click squares in its grid.'

// French AZERTY: A and Q swap, Z and W swap, M sits right of L; the digit row types symbols unshifted
const AZERTY: Record<string, string> = {}
for (const c of 'abcdefghijklmnopqrstuvwxyz') AZERTY['Key' + c.toUpperCase()] = c
Object.assign(AZERTY, { KeyQ: 'a', KeyA: 'q', KeyW: 'z', KeyZ: 'w', KeyM: ',', Semicolon: 'm', Digit1: '&', Digit2: 'é', Digit3: '"', Digit4: "'" })

type Played = { __tracksApp: { liveNoteOn(pitch: number, vel?: number): void; __played: number[] } }

async function newSong(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
  await expect(page.locator('.clip')).toHaveCount(0)
}

async function drumPads(page: Page) {
  await page.locator('[data-track="track.add.drums"]').click()
  await page.locator('[data-track="clip.panel.instrument"]').click()
  const pads = page.locator('.drum-pads-grid .pad-cell')
  await expect(pads).toHaveCount(14)
  return pads
}

test('on an AZERTY keyboard each drum and sampler pad shows the letter on the key that plays it', async ({ page }) => {
  await page.addInitScript(map => {
    Object.defineProperty(navigator, 'keyboard', { configurable: true, value: { getLayoutMap: async () => new Map(Object.entries(map)) } })
  }, AZERTY)
  await newSong(page)
  const pads = await drumPads(page)
  await expect(pads.locator('.pad-key')).toHaveText(['Q', 'S', 'D', 'F', 'G', 'H', 'J', 'A', 'Z', 'E', 'R', 'T', 'Y', 'U'])
  await expect(pads.first().locator('.pad-name')).toHaveText('Kick')
  await expect(pads.first()).toHaveAttribute('title', /"Q"/)
  await expect(pads.nth(7).locator('.pad-name')).toHaveText('Tom Hi')
  await expect(pads.nth(7)).toHaveAttribute('title', /"A"/)

  // the key in the spot the pad names plays that pad: the AZERTY Q key (code KeyA) is Kick, its A key (KeyQ) is Tom Hi
  await page.evaluate(() => {
    const a = (window as unknown as Played).__tracksApp
    a.__played = []
    const on = a.liveNoteOn.bind(a)
    a.liveNoteOn = (pitch, vel) => { a.__played.push(pitch); on(pitch, vel) }
  })
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('KeyA')
  await page.keyboard.press('KeyQ')
  await expect.poll(() => page.evaluate(() => (window as unknown as Played).__tracksApp.__played)).toEqual([36, 48])

  // the sampler pads too; their digit keys keep the digit printed on the key
  await page.locator('[data-track="track.add.pads"]').click()
  await page.locator('[data-track="clip.panel.instrument"]').click()
  await expect(page.locator('.pads-grid:not(.drum-pads-grid) .pad-key')).toHaveText(['W', 'X', 'C', 'V', 'Q', 'S', 'D', 'F', 'A', 'Z', 'E', 'R', '1', '2', '3', '4'])
})

for (const mode of ['no layout map', 'a refused layout map'] as const) {
  test(`with ${mode} (as in a cross-origin embed), the pads show QWERTY letters`, async ({ page }) => {
    await page.addInitScript(refuse => {
      Object.defineProperty(navigator, 'keyboard', {
        configurable: true,
        value: refuse ? { getLayoutMap: () => Promise.reject(new DOMException('Not allowed in this frame', 'SecurityError')) } : undefined,
      })
    }, mode === 'a refused layout map')
    await newSong(page)
    const pads = await drumPads(page)
    await expect(pads.locator('.pad-key')).toHaveText(QWERTY_DRUMS)
    await expect(pads.first()).toHaveAttribute('title', /"A"/)
    await page.locator('[data-track="track.add.pads"]').click()
    await page.locator('[data-track="clip.panel.instrument"]').click()
    await expect(page.locator('.pads-grid:not(.drum-pads-grid) .pad-key')).toHaveText(QWERTY_PADS)
  })
}

for (const { lang, locale } of [
  { lang: 'en', locale: 'en-US' },
  { lang: 'de', locale: 'de-DE' },
  { lang: 'es', locale: 'es-ES' },
  { lang: 'fr', locale: 'fr-FR' },
  { lang: 'ja', locale: 'ja-JP' },
  { lang: 'pt-BR', locale: 'pt-BR' },
]) {
  test.describe(`${lang} browser`, () => {
    test.use({ locale })
    test(`the Instrument tab's drums line points at the step grid (${lang})`, async ({ page }) => {
      const words: Record<string, string> = lang === 'en' ? {} : JSON.parse(readFileSync(`src/i18n/locales/${lang}.json`, 'utf8'))
      const line = lang === 'en' ? HINT : words[HINT]
      expect(line, 'translated').toBeTruthy()
      await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
      await openStudio(page)
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe(lang)
      await page.locator('[data-track="track.add.drums"]').click()
      await page.locator('[data-track="clip.panel.instrument"]').click()
      await expect(page.locator('.drum-pads-grid')).toBeVisible()
      await expect(page.getByText(line, { exact: true })).toBeVisible()
    })
  })
}
