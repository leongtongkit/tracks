import { COFFEE_URL } from '../src/feedback/coffee'
import type { Page, Request } from '@playwright/test'
import { TRACKS_URL, expect, openStudio, test } from './fixtures'

// The Feedback button (studio, sheet music editor), the /feedback page site footers link to, and
// the one "how was it?" card as a desktop visitor leaves the studio.

const PROMPT = 'Before you go: how was Tracks today?'
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const TABLET_UA = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

/** Answer /api/feedback here instead of storing anything, and keep what was sent. */
async function stubFeedback(page: Page): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = []
  await page.route('**/api/feedback', route => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  })
  return sent
}

/** The mouse leaves the page through the top, heading for the tabs or the close button. */
async function leaveThroughTop(page: Page): Promise<void> {
  await page.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 600, clientY: -4, relatedTarget: null })))
}

async function play(page: Page): Promise<void> {
  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: { togglePlay(): void; transport: { playing: boolean } } }).__tracksApp
    app.togglePlay()
    if (app.transport.playing) app.togglePlay()
  })
}

const remembered = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('tracks.feedback.v1') || '{}'))

test('feedback and coffee sit at the top right', async ({ page }) => {
  await openStudio(page)
  await expect(page.locator('.bar-top-right').getByRole('link')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const layout = await page.evaluate(() => {
    const bar = document.querySelector('.transport-bar')!
    const rect = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect()
      return { left, right, top, bottom }
    }
    const controls = [...bar.querySelectorAll('button, a, select, input, output')]
      .filter(element => {
        const box = element.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden'
      }).map(rect)
    const rows: number[] = []
    for (const control of controls) {
      const center = (control.top + control.bottom) / 2
      if (!rows.some(row => Math.abs(row - center) <= 6)) rows.push(center)
    }
    const overlaps: number[][] = []
    controls.forEach((a, i) => controls.slice(i + 1).forEach((b, j) => {
      if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) overlaps.push([i, i + j + 1])
    }))
    return {
      controls, rows, overlaps, width: innerWidth,
      bar: rect(bar), play: rect(bar.querySelector('.transport-play')!),
      feedback: rect(bar.querySelector('.bar-top-right button')!),
      coffee: rect(bar.querySelector('.bar-top-right a')!),
    }
  })
  expect(layout.rows).toHaveLength(2)
  expect(Math.abs(layout.feedback.top - layout.play.top)).toBeLessThanOrEqual(6)
  expect(Math.abs(layout.coffee.top - layout.play.top)).toBeLessThanOrEqual(6)
  expect(layout.bar.right - layout.coffee.right).toBeLessThanOrEqual(20)
  expect(layout.coffee.left - layout.feedback.right).toBeGreaterThanOrEqual(0)
  expect(layout.coffee.left - layout.feedback.right).toBeLessThanOrEqual(8)
  expect(layout.overlaps).toEqual([])
  for (const control of layout.controls) {
    expect(control.left).toBeGreaterThanOrEqual(0)
    expect(control.top).toBeGreaterThanOrEqual(0)
    expect(control.right).toBeLessThanOrEqual(layout.width)
  }
})

test('the studio Feedback button sends a message', async ({ page, diag }, info) => {
  // one real message per run, from one browser size; the other checks what would be sent
  const real = info.project.name === 'chromium-1280'
  const sent = real ? [] : await stubFeedback(page)
  await openStudio(page)
  const button = page.getByRole('button', { name: 'Feedback', exact: true })
  await expect(button).toBeVisible()
  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Send feedback' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Message' })).toBeFocused()

  // nothing goes without a message
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Please write a message.')
  await expect(dialog.getByRole('group', { name: /What's it about/ })).toBeVisible()
  await dialog.getByLabel('I want a new feature').check()
  await expect(dialog.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'What should Tracks do for you?')
  await expect(dialog.getByLabel(/Email me when it's built/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Good' }).click()
  await expect(dialog.getByRole('button', { name: 'Good' })).toHaveAttribute('aria-pressed', 'true')
  const message = `TEST e2e studio feedback ${new Date().toISOString()}`
  await dialog.getByRole('textbox', { name: 'Message' }).fill(message)
  await expect(dialog.getByText(`${message.length} / 2000`)).toBeVisible()
  await dialog.getByRole('textbox', { name: /Email/ }).fill('not an email')
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect(dialog.getByRole('alert')).toHaveText("That email address doesn't look right.")
  await dialog.getByRole('textbox', { name: /Email/ }).fill('')

  const [request] = await Promise.all([
    page.waitForRequest(r => r.url().endsWith('/api/feedback') && r.method() === 'POST'),
    dialog.getByRole('button', { name: 'Send' }).click(),
  ])
  const body = (request as Request).postDataJSON()
  expect(body).toMatchObject({ source: 'button', rating: 'good', topic: 'feature', message, path: '/studio', website: '' })
  expect(body.screen).toMatch(/^\d+x\d+$/)
  expect(body).not.toHaveProperty('email')
  if (real) expect((await request.response())?.status()).toBe(200)
  else expect(sent).toHaveLength(1)
  await expect(dialog.getByRole('status')).toHaveText('Thanks, we read every one.')
  expect((await remembered(page)).sent).toBeGreaterThan(0)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
  await expect(button).toBeFocused()

  expect(diag.pageErrors).toEqual([])
  expect(diag.consoleErrors).toEqual([])
})

test('the form works from the keyboard, and Esc or a click outside closes it', async ({ page, diag }) => {
  await openStudio(page)
  const button = page.getByRole('button', { name: 'Feedback', exact: true })
  await button.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Send feedback' })
  await expect(dialog).toBeVisible()
  // typing here never reaches the studio's shortcuts (Space would play)
  await page.keyboard.type('TEST a space and a ? here')
  expect(await page.evaluate(() => (window as unknown as { __tracksApp: { transport: { playing: boolean } } }).__tracksApp.transport.playing)).toBe(false)
  await expect(page.locator('.help-overlay:not(.hidden)')).toHaveCount(0)
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.locator('input[type=radio]:focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(button).toBeFocused()

  await button.click()
  await expect(dialog).toBeVisible()
  await page.mouse.click(5, 5) // outside the form
  await expect(dialog).toBeHidden()
  expect(diag.pageErrors).toEqual([])
})

test('the sheet music editor has the same form', async ({ page, diag }) => {
  const sent = await stubFeedback(page)
  await page.goto(`${TRACKS_URL}/sheet-music`)
  await page.getByRole('button', { name: 'Feedback', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Send feedback' })
  await dialog.getByRole('button', { name: 'Bad' }).click()
  await dialog.getByRole('textbox', { name: 'Message' }).fill('TEST e2e the sheet editor')
  await dialog.getByRole('textbox', { name: /Email/ }).fill('reply@example.com')
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Thanks, we read every one.')
  expect(sent).toEqual([expect.objectContaining({ source: 'button', rating: 'bad', message: 'TEST e2e the sheet editor', email: 'reply@example.com', path: '/sheet-music' })])
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(diag.pageErrors).toEqual([])
  expect(diag.consoleErrors).toEqual([])
})

test('site footers link the feedback page, which sends the page you came from', async ({ page, diag }) => {
  const sent = await stubFeedback(page)
  for (const path of ['/help/', '/blog/', '/community/', '/blog/808-vs-909-drum-machine']) {
    await page.goto(TRACKS_URL + path)
    await expect(page.locator('footer').getByRole('link', { name: 'Send feedback' })).toHaveAttribute('href', '/feedback')
  }
  await page.goto(`${TRACKS_URL}/help/`)
  await page.locator('footer').getByRole('link', { name: 'Send feedback' }).click()
  await expect(page).toHaveURL(/\/feedback$/)
  await expect(page.getByRole('heading', { name: 'Send feedback', level: 1 })).toBeVisible()
  const form = page.getByRole('form', { name: 'Send feedback' })
  await form.getByRole('textbox', { name: 'Message' }).fill('TEST e2e from the help page')
  await form.getByRole('button', { name: 'Send' }).click()
  await expect(form.getByRole('status')).toHaveText('Thanks, we read every one.')
  expect(sent).toEqual([expect.objectContaining({ source: 'page', message: 'TEST e2e from the help page', path: '/help/' })])
  await form.getByRole('button', { name: 'Close' }).click()
  await expect(page).toHaveURL(/\/help\/$/)
  expect(diag.pageErrors).toEqual([])
  expect(diag.consoleErrors).toEqual([])
})

test.describe('the leaving card', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '1'))
  })
  test('desktop: only after 3 minutes and an edit or play, then never again', async ({ page, diag }) => {
    const sent = await stubFeedback(page)
    await page.clock.install()
    await openStudio(page)
    const card = page.getByRole('dialog', { name: PROMPT })

    await leaveThroughTop(page) // straight away, nothing done yet
    await play(page)
    await leaveThroughTop(page) // played, but under 3 minutes
    await page.clock.fastForward('02:50')
    await leaveThroughTop(page)
    await expect(card).toHaveCount(0)

    await page.clock.fastForward('00:15')
    const focused = await page.evaluate(() => document.activeElement?.tagName)
    await leaveThroughTop(page)
    await expect(card).toBeVisible()
    await expect(card.getByRole('button', { name: 'Good' })).toBeVisible()
    // it covers nothing and takes no focus: the studio keeps working behind it
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(focused)
    expect(await page.evaluate(() => document.elementFromPoint(20, innerHeight - 40)?.closest('dialog'))).toBeNull()
    expect((await remembered(page)).prompted).toBeGreaterThan(0)

    // a face is kept at once; a comment can follow
    await card.getByRole('button', { name: 'OK' }).click()
    await expect(card.getByRole('textbox', { name: /Anything to add/ })).toBeVisible()
    expect(sent).toEqual([expect.objectContaining({ source: 'leave', rating: 'ok', message: '', path: '/studio' })])
    await card.getByRole('textbox', { name: /Anything to add/ }).fill('TEST e2e leaving comment')
    await card.getByRole('button', { name: 'Send' }).click()
    await expect(card.getByRole('status')).toHaveText('Thanks, we read every one.')
    expect(sent[1]).toMatchObject({ source: 'leave', rating: 'ok', message: 'TEST e2e leaving comment' })
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)

    // once shown, not again: not in this visit, not on the next
    await leaveThroughTop(page)
    await page.reload()
    await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
    await play(page)
    await page.clock.fastForward('04:00')
    await leaveThroughTop(page)
    await expect(card).toHaveCount(0)
    expect(diag.pageErrors).toEqual([])
    expect(diag.consoleErrors).toEqual([])
  })

  test('closes with the X or a click elsewhere; shows again only after 90 days', async ({ page }) => {
    await stubFeedback(page)
    const day = 24 * 3600_000
    await page.clock.install()
    await page.addInitScript(d => localStorage.setItem('tracks.feedback.v1', JSON.stringify({ prompted: Date.now() - d })), 89 * day)
    await openStudio(page)
    const card = page.getByRole('dialog', { name: PROMPT })
    await play(page)
    await page.clock.fastForward('03:05')
    await leaveThroughTop(page)
    await expect(card).toHaveCount(0)

    await page.evaluate(d => localStorage.setItem('tracks.feedback.v1', JSON.stringify({ prompted: Date.now() - d })), 91 * day)
    await leaveThroughTop(page)
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Close' }).click()
    await expect(card).toHaveCount(0)
  })

  test('never after feedback was sent with the button', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('tracks.feedback.v1', JSON.stringify({ sent: Date.now() - 1000 })))
    await page.clock.install()
    await openStudio(page)
    await play(page)
    await page.clock.fastForward('10:00')
    await leaveThroughTop(page)
    await expect(page.getByRole('dialog', { name: PROMPT })).toHaveCount(0)
  })

  test('never on a blog page', async ({ page, diag }) => {
    await page.clock.install()
    await page.goto(`${TRACKS_URL}/blog/808-vs-909-drum-machine`)
    await page.mouse.wheel(0, 600)
    await page.clock.fastForward('10:00')
    await leaveThroughTop(page)
    await expect(page.getByRole('dialog', { name: PROMPT })).toHaveCount(0)
    expect(await page.evaluate(() => performance.getEntriesByType('resource').some(e => /feedback|prompt/.test(e.name)))).toBe(false)
    expect(diag.pageErrors).toEqual([])
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: PHONE_UA })

  test('the studio shows its phone page, and never the leaving card', async ({ page }) => {
    await page.clock.install()
    await page.goto(`${TRACKS_URL}/studio`)
    await expect(page.getByText("Tracks Studio isn't available on phones.")).toBeVisible()
    await page.clock.fastForward('10:00')
    await leaveThroughTop(page)
    await expect(page.getByRole('dialog', { name: PROMPT })).toHaveCount(0)
  })

  test('the sheet music editor: the Feedback form fits the screen, and the leaving card never shows', async ({ page, diag }) => {
    const sent = await stubFeedback(page)
    await page.clock.install()
    await page.goto(`${TRACKS_URL}/sheet-music`)
    await page.getByRole('button', { name: 'Play', exact: true }).tap()
    const button = page.getByRole('button', { name: 'Feedback', exact: true })
    await button.scrollIntoViewIfNeeded()
    await button.tap()
    const dialog = page.getByRole('dialog', { name: 'Send feedback' })
    await expect(dialog).toBeVisible()
    const box = await dialog.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    expect(box!.height).toBeLessThanOrEqual(844)
    await dialog.getByRole('textbox', { name: 'Message' }).fill('TEST e2e from a phone')
    await dialog.getByRole('button', { name: 'Send' }).tap()
    await expect(dialog.getByRole('status')).toHaveText('Thanks, we read every one.')
    expect(sent).toEqual([expect.objectContaining({ source: 'button', path: '/sheet-music', screen: '390x844' })])
    await dialog.getByRole('button', { name: 'Close' }).tap()
    await page.evaluate(() => localStorage.removeItem('tracks.feedback.v1')) // as if never sent
    await page.clock.fastForward('10:00')
    await leaveThroughTop(page)
    await expect(page.getByRole('dialog', { name: PROMPT })).toHaveCount(0)
    expect(diag.pageErrors).toEqual([])
  })
})

test.describe('on a tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, screen: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, userAgent: TABLET_UA })

  test('the studio never shows the leaving card', async ({ page }) => {
    await page.clock.install()
    await openStudio(page)
    await play(page)
    await page.clock.fastForward('10:00')
    await leaveThroughTop(page)
    await expect(page.getByRole('dialog', { name: PROMPT })).toHaveCount(0)
  })
})


test('welcome card appears for returning visitors and coffee links open Stripe', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tracks.seen.v1', String(Date.now() - 2 * 24 * 3600_000)))
  await openStudio(page)
  const coffee = page.getByRole('link', { name: /^Buy (the creator|me) a coffee$/ }).first()
  await expect(coffee).toHaveAttribute('href', COFFEE_URL)
  await expect(coffee).toHaveAttribute('target', '_blank')
  const card = page.getByRole('region', { name: 'Tracks is now built on your feedback!' })
  await expect(card).toBeVisible({ timeout: 10000 })
  await card.getByRole('button', { name: 'Send feedback' }).click()
  await expect(page.getByRole('dialog', { name: 'Send feedback' })).toBeVisible()
})

test('welcome card does not appear on a fresh profile', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.clock.install()
  await page.goto(`${TRACKS_URL}/sheet-music`)
  await page.clock.fastForward('00:06')
  await expect(page.getByRole('region', { name: 'Tracks is now built on your feedback!' })).toHaveCount(0)
  await context.close()
})

test('welcome card does not appear for a recent visitor', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => localStorage.setItem('tracks.seen.v1', String(Date.now() - 60_000)))
  await page.goto(`${TRACKS_URL}/sheet-music`)
  await page.clock.fastForward('00:06')
  await expect(page.getByRole('region', { name: 'Tracks is now built on your feedback!' })).toHaveCount(0)
})

test.describe('welcome on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: PHONE_UA })
  test('shows a bottom bar in the sheet editor', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('tracks.seen.v1', String(Date.now() - 2 * 24 * 3600_000)))
    await page.goto(`${TRACKS_URL}/sheet-music`)
    const card = page.getByRole('region', { name: 'Tracks is now built on your feedback!' })
    await expect(card).toBeVisible({ timeout: 10000 })
    const box = await card.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    expect(box!.y + box!.height).toBeGreaterThan(800)
  })
})
