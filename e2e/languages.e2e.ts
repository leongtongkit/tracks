import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { SYNTH_URL, TRACKS_URL, expect, openStudio, test } from './fixtures'

// Tracks speaks French, Portuguese (Brazil), Japanese, German and Spanish beside English: the browser's language
// picks one on the first visit, a choice in Settings is remembered, and every language fits a 1024x768 screen and a
// phone without clipped buttons.

const LANGS = [
  { lang: 'fr', locale: 'fr-FR' },
  { lang: 'pt-BR', locale: 'pt-BR' },
  { lang: 'ja', locale: 'ja-JP' },
  { lang: 'de', locale: 'de-DE' },
  { lang: 'es', locale: 'es-ES' },
] as const
const words = (lang: string): Record<string, string> => JSON.parse(readFileSync(`src/i18n/locales/${lang}.json`, 'utf8'))

/** Visible controls whose text is cut off (wider than their box), apart from ones meant to end in "…". */
const clipped = (page: Page): Promise<string[]> => page.evaluate(() => {
  const out: string[] = []
  const name = (el: HTMLElement): string => ((el.textContent ?? '').trim() || el.getAttribute('aria-label') || el.title || el.dataset.track || el.className).slice(0, 40)
  for (const el of document.querySelectorAll<HTMLElement>('button, select, label, a, [role="tab"], h1, h2, h3, .tab')) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue
    if (getComputedStyle(el).textOverflow === 'ellipsis') continue
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push(`${el.tagName.toLowerCase()} "${name(el)}" ${el.scrollWidth}>${el.clientWidth}`)
    // past the right edge counts unless a sideways-scrolling area holds it (the mixer strips scroll by design)
    const scrolls = (x: HTMLElement | null): boolean => { for (; x; x = x.parentElement) { const o = getComputedStyle(x).overflowX; if ((o === 'auto' || o === 'scroll') && x.scrollWidth > x.clientWidth) return true } return false }
    if (r.right > innerWidth + 1 && !scrolls(el.parentElement)) out.push(`${el.tagName.toLowerCase()} "${name(el)}" past the right edge`)
  }
  // rows whose contents spill past their own width: the lanes or the next panel are drawn over the spill
  for (const el of document.querySelectorAll<HTMLElement>('.track-headers, .track-head, .track-head-top, .track-head-controls, .transport-bar, .bottom-tabs, .fx-mod-head, .knob-row')) {
    if (el.getBoundingClientRect().width && el.scrollWidth > el.clientWidth + 1) out.push(`${el.className.split(' ')[0]} spills ${el.scrollWidth}>${el.clientWidth}`)
  }
  return out
})

for (const { lang, locale } of LANGS) {
  test.describe(`${lang} browser`, () => {
    test.use({ locale })

    test(`the studio opens in ${lang}, fits 1024x768, and Settings switches language`, async ({ page }) => {
      const w = words(lang)
      await page.setViewportSize({ width: 1024, height: 768 })
      await openStudio(page)
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe(lang)
      for (const key of ['Settings', 'Songs', 'Feedback']) {
        expect(w[key], `${key} is translated`).toBeTruthy()
        await expect(page.getByRole('button', { name: w[key], exact: true })).toBeVisible()
      }
      expect(await clipped(page)).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      // the bottom panel's other views fit too
      for (const key of ['Mixer', 'Clip', 'Instrument']) {
        await page.locator('.bottom-tabs').getByRole('button', { name: w[key], exact: true }).click()
        expect(await clipped(page), `${key} view`).toEqual([])
      }

      // Settings: the panel fits too, and choosing a language reloads into it and is remembered
      await page.getByRole('button', { name: w['Settings'], exact: true }).click()
      const picker = page.getByRole('combobox', { name: w['Language'] })
      await expect(picker).toHaveValue(lang)
      expect(await clipped(page)).toEqual([])
      await Promise.all([page.waitForEvent('load'), picker.selectOption('en')])
      await expect(page.locator('.transport-bar')).toBeVisible()
      expect(await page.evaluate(() => [document.documentElement.lang, localStorage.getItem('tracks.lang.v1')])).toEqual(['en', 'en'])
      await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    })

    test(`the creature panel fits in ${lang}: every creature, every page of controls`, async ({ page }) => {
      const w = words(lang)
      await page.setViewportSize({ width: 1024, height: 768 })
      await openStudio(page)
      await page.getByRole('button', { name: w['+ Creature'], exact: true }).click()
      await page.locator('[data-track="clip.panel.clip"]').click()
      const panel = page.locator('.creature-panel')
      for (const id of ['songbird', 'seal', 'alligator', 'elephant']) {
        await panel.locator(`.creature-pick[data-creature="${id}"]`).click()
        await expect(panel.locator(`.creature-pick[data-creature="${id}"]`)).toHaveAttribute('aria-pressed', 'true')
        const pages = panel.locator('.creature-pages [data-page]')
        const n = await pages.count()
        for (let i = 0; i < Math.max(1, n); i++) {
          if (n > 1) await pages.nth(i).click()
          expect(await clipped(page), `${id}, controls page ${i + 1}`).toEqual([])
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    })

    test(`the sheet music editor and feedback form open in ${lang}`, async ({ page }) => {
      const w = words(lang)
      await page.setViewportSize({ width: 1024, height: 768 })
      await page.goto(`${TRACKS_URL}/sheet-music`)
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe(lang)
      await expect(page.getByRole('button', { name: w['Play'], exact: true }).first()).toBeVisible()
      expect(await clipped(page), 'sheet music').toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.goto(`${TRACKS_URL}/feedback`)
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe(lang)
      await expect(page.getByRole('heading', { name: w['Send feedback'] }).first()).toBeVisible()
      await expect(page.getByRole('button', { name: w['Send'], exact: true }).first()).toBeVisible()
      expect(await clipped(page), 'feedback').toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    })
  })

  test.describe(`${lang} phone`, () => {
    test.use({ locale, viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

    test(`the phone page speaks ${lang} and fits`, async ({ page }) => {
      const w = words(lang)
      await page.goto(`${TRACKS_URL}/studio`)
      for (const name of ['Open the sheet music editor', 'Play a demo song', 'Send this link to my computer']) {
        const action = page.getByRole(name.startsWith('Open') ? 'link' : 'button', { name: w[name] })
        await expect(action).toBeVisible()
        expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
      for (const width of [320, 390, 430]) {
        await page.setViewportSize({ width, height: 844 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        expect(await clipped(page)).toEqual([])
      }
    })
  })
}

test.describe('a remembered choice', () => {
  test.use({ locale: 'fr-FR' })
  test('wins over the browser language, and an unknown browser language gets English', async ({ page, browser }) => {
    await page.addInitScript(() => localStorage.setItem('tracks.lang.v1', 'de'))
    await openStudio(page)
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('de')
    await expect(page.getByRole('button', { name: words('de')['Settings'], exact: true })).toBeVisible()
    const ru = await browser.newContext({ locale: 'ru-RU' })
    const p2 = await ru.newPage()
    await p2.goto(`${TRACKS_URL}/sheet-music`)
    expect(await p2.evaluate(() => document.documentElement.lang)).toBe('en')
    await ru.close()
  })
})

test('the synth and the embed player stay in English for a French browser', async ({ browser }) => {
  const ctx = await browser.newContext({ locale: 'fr-FR' })
  const page = await ctx.newPage()
  for (const url of [`${SYNTH_URL}/`, `${TRACKS_URL}/embed.html`]) {
    expect((await page.goto(url))?.status()).toBe(200)
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('en')
    expect(await page.evaluate(() => performance.getEntriesByType('resource').some(r => /\/(fr|pt-BR|ja|de|es)-[\w-]+\.js$/.test(r.name)))).toBe(false)
  }
  await ctx.close()
})
