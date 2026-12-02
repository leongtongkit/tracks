import type { Locator, Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// The add-track buttons stay under the pointer when a track is added (the list scrolls by the new row),
// so a second click at the same point adds the same kind of track again. On Apple browsers, where the
// Opus export is withheld on purpose, a note in its place says why.

type Win = Window & { __tracksApp: { project: { tracks: { kind: string }[] } } }
const kinds = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as Win).__tracksApp.project.tracks.map(t => t.kind))

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

// On a real network the web fonts arrive up to a second after the studio opens and the toolbar and
// track heads grow a few pixels when they do. Read the button only once the fonts are in and it holds
// still, so the test measures what the click does and not the page settling.
async function steadyBox(page: Page, button: Locator): Promise<{ x: number; y: number }> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  let last = (await button.boundingBox())!
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(100)
    const now = (await button.boundingBox())!
    if (now.x === last.x && now.y === last.y) return now
    last = now
  }
  return last
}

async function clickTwiceInPlace(page: Page, kind: string): Promise<void> {
  const button = page.locator(`.track-headers [data-track="track.add.${kind}"]`)
  await button.scrollIntoViewIfNeeded()
  const box = await steadyBox(page, button)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const before = await kinds(page)
  await page.mouse.click(x, y)
  await expect.poll(async () => (await kinds(page)).length).toBe(before.length + 1)
  await page.waitForTimeout(200) // let the layout settle (two frames and more)
  const after = (await button.boundingBox())!
  expect(Math.abs(after.x - box.x), `${kind}: x before ${box.x}, after ${after.x}`).toBeLessThanOrEqual(2)
  expect(Math.abs(after.y - box.y), `${kind}: y before ${box.y}, after ${after.y}`).toBeLessThanOrEqual(2)
  // a quick second click at the same point adds the same kind again
  await page.mouse.click(x, y)
  await expect.poll(async () => (await kinds(page)).length).toBe(before.length + 2)
  expect((await kinds(page)).slice(-2)).toEqual([kind, kind])
  await page.waitForTimeout(200)
  const again = (await button.boundingBox())!
  expect(Math.abs(again.y - box.y), `${kind}: y before ${box.y}, after the second click ${again.y}`).toBeLessThanOrEqual(2)
}

test('the demo song: each add button stays under the pointer and a second click adds the same kind', async ({ page }) => {
  test.setTimeout(90_000)
  await openStudio(page)
  for (const kind of ['voice', 'synth', 'drums', 'sampler']) await clickTwiceInPlace(page, kind)
})

test('a new empty song: the buttons stay put while the list is short, and once it fills the pane', async ({ page }) => {
  test.setTimeout(90_000)
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await expect(songs).toBeHidden()
  for (const kind of ['audio', 'pads', 'bus', 'soundfont', 'synth', 'drums']) await clickTwiceInPlace(page, kind)
  // the first track can still be scrolled back into view, and the lanes follow the headers
  await page.locator('.track-headers').evaluate(el => { el.scrollTop = 0 })
  await expect(page.locator('.track-head').first()).toBeInViewport()
  await expect.poll(() => page.locator('.lane-scroll').evaluate(el => el.scrollTop)).toBe(0)
})

test('Apple browsers: a note says why there is no Opus; other browsers see no note', async ({ browser }) => {
  for (const apple of [true, false]) {
    const context = await browser.newContext()
    await context.addInitScript(isApple => {
      localStorage.setItem('tracks.welcome.v1', '9')
      if (isApple) Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' })
    }, apple)
    const page = await context.newPage()
    await openStudio(page)
    const note = page.locator('[data-track="toolbar.opus_note"]')
    const opus = page.locator('[data-track="toolbar.export_opus"]')
    if (apple) {
      await expect(note).toBeVisible()
      await expect(note).toHaveText('No Opus in Safari')
      await expect(note).toHaveAttribute('title', "Opus isn't offered in Safari: its encoder cuts the bass. M4A plays everywhere.")
      await expect(opus).toBeHidden()
      // the note fits in the toolbar row: nothing spills out or overlaps the buttons beside it
      const fit = await page.locator('.bar-space').evaluate(bar => {
        const boxes = [...bar.children].filter(e => (e as HTMLElement).offsetParent).map(e => e.getBoundingClientRect())
        const r = bar.getBoundingClientRect()
        return { spill: bar.scrollWidth - bar.clientWidth, outside: boxes.filter(b => b.left < r.left - 1 || b.right > r.right + 1).length,
          overlaps: boxes.filter((b, i) => boxes.some((c, j) => j !== i && b.left < c.right - 1 && c.left < b.right - 1 && b.top < c.bottom - 1 && c.top < b.bottom - 1)).length }
      })
      expect(fit).toEqual({ spill: 0, outside: 0, overlaps: 0 })
      await note.click()
      await expect(page.locator('.toast').last()).toHaveText("Opus isn't offered in Safari: its encoder cuts the bass. M4A plays everywhere.")
    } else {
      await expect(note).toBeHidden()
    }
    await context.close()
  }
})
