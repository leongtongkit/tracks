import { expect, test, TRACKS_URL } from './fixtures'

// The home and help pages have a copy in each language the studio speaks (/fr/, /fr/help/, ...). Each copy says
// its language and lists every copy for search engines; the footer language picker moves between the copies and
// remembers the choice, so the studio opens in it. Pages with no copies (the blog) keep the English-only note.

const COPIES = [
  { lang: 'fr', dir: 'fr' },
  { lang: 'pt-BR', dir: 'pt-br' },
  { lang: 'ja', dir: 'ja' },
  { lang: 'de', dir: 'de' },
  { lang: 'es', dir: 'es' },
]

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: false, savedAt: new Date().toISOString() }))
  })
})

const picker = (page: import('@playwright/test').Page) => page.locator('footer').getByRole('combobox', { name: 'Language' })

for (const { lang, dir } of COPIES) {
  test(`/${dir}/ and /${dir}/help/ are in ${lang} and list every copy`, async ({ page }) => {
    for (const path of ['', 'help/']) {
      const response = await page.goto(`${TRACKS_URL}/${dir}/${path}`)
      expect(response?.status()).toBe(200)
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(lang)
      await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(7)
      await expect(page.locator('h1')).toBeVisible()
      await expect(page.locator('h1')).not.toHaveText(path ? 'Help & support' : /music studio/)
      await expect(picker(page)).toHaveValue(lang)
      await expect(page.locator(`header a[href="/${dir}/help/"]`)).toHaveCount(1)
      await expect(page.locator('header a[href="/studio"]')).toHaveCount(1)
    }
    await expect(page.locator('video[data-track="help.video.controls"]')).toHaveCount(1)
  })
}

test('the footer picker moves between the copies, keeps the section, and the studio follows', async ({ page }) => {
  await page.goto(`${TRACKS_URL}/`)
  await expect(picker(page)).toHaveValue('en')
  await Promise.all([page.waitForURL(`${TRACKS_URL}/ja/`), picker(page).selectOption('ja')])
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('ja')

  await page.goto(`${TRACKS_URL}/fr/help/#controls`)
  await Promise.all([page.waitForURL(`${TRACKS_URL}/de/help/#controls`), picker(page).selectOption('de')])
  expect(await page.evaluate(() => [document.documentElement.lang, localStorage.getItem('tracks.lang.v1')])).toEqual(['de', 'de'])
  await Promise.all([page.waitForURL(`${TRACKS_URL}/help/#controls`), picker(page).selectOption('en')])
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('en')
  await Promise.all([page.waitForURL(`${TRACKS_URL}/es/help/#controls`), picker(page).selectOption('es')])

  // the choice made on the site is the studio's language
  await page.goto(`${TRACKS_URL}/studio`)
  await expect(page.locator('.transport-bar')).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('es')
})

test('a page with no copies keeps its place and says it is in English only', async ({ page }) => {
  await page.goto(`${TRACKS_URL}/blog/`)
  await picker(page).selectOption('fr')
  await expect(page.locator('footer')).toContainText('Cette page n’existe qu’en anglais pour le moment.')
  expect(new URL(page.url()).pathname).toBe('/blog/')
})
