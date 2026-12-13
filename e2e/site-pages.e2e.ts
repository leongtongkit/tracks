import { PHONE, expect, test } from './fixtures'

// The About, Contact, Terms and Privacy pages: each loads cleanly, and every page's footer links to all four.
const PAGES = ['/about', '/contact', '/terms', '/privacy']
const FOOTER_FROM = ['/', '/blog/', '/de/', '/ja/', ...PAGES]

for (const size of [{ name: 'desktop', use: { viewport: { width: 1280, height: 800 } } }, { name: 'phone', use: PHONE }]) {
  test.describe(`site pages, ${size.name}`, () => {
    test.use(size.use)
    // Cloudflare serves its analytics script on the live domain only; the local server has none
    test.beforeEach(async ({ context }) => { await context.route('**/cdn-cgi/zaraz/i.js', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })) })

    test('About, Contact, Terms and Privacy load with a heading and no errors', async ({ page, diag }) => {
      for (const path of PAGES) {
        const res = await page.goto(path)
        expect(res?.status(), path).toBe(200)
        await expect(page.locator('h1').first(), path).toBeVisible()
        // let the web fonts finish: Firefox logs a failed font download when a navigation cuts one off
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
      }
      await page.goto('/contact')
      await expect(page.locator('main a[href="mailto:support@ocari.co"]').first()).toBeVisible()
      expect(diag.consoleErrors).toEqual([])
      expect(diag.pageErrors).toEqual([])
    })

    test('the footer of every kind of page links to About, Contact, Privacy and Terms, and the links work', async ({ page, diag }) => {
      for (const from of FOOTER_FROM) {
        await page.goto(from)
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        for (const path of PAGES) await expect(page.locator(`footer a[href="${path}"]`).first(), `${from} -> ${path}`).toBeAttached()
      }
      await page.goto('/blog/')
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.locator('footer a[href="/terms"]').first().click()
      await expect(page).toHaveURL(/\/terms$/)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.locator('footer a[href="/about"]').first().click()
      await expect(page).toHaveURL(/\/about$/)
      expect(diag.consoleErrors).toEqual([])
      expect(diag.pageErrors).toEqual([])
    })
  })
}
