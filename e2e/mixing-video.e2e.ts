import { expect, openStudio, test, TRACKS_URL } from './fixtures'

// The mixing and effects how-to: a video and a table on the help page in every language,
// right after the sound design section, one usage count per viewing (help.video.mixing),
// and every gesture in the table doing in the studio what the table says.

const VIDEO = '/media/mixing-howto.mp4'
const HELP_PAGES = ['/help/', '/de/help/', '/fr/help/', '/es/help/', '/ja/help/', '/pt-br/help/']

interface App {
  project: { tracks: { id: string; kind: string; mixer: { volume: number; pan: number; sendA: number; eq: { freq: number; gain: number; q: number; on: boolean }[]; comp: { on: boolean; threshold: number } }; auto: Record<string, { beat: number; value: number }[]> }[] }
}
const app = <T>(page: import('@playwright/test').Page, fn: (a: App) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.__tracksApp)`) as Promise<T>

test('help shows the mixing and effects video and table without downloading the video', async ({ page, request }) => {
  const downloads: string[] = []
  page.on('request', r => { if (new URL(r.url()).pathname === VIDEO) downloads.push(r.url()) })
  await page.goto(TRACKS_URL + '/help/#mixing-effects')
  await page.waitForLoadState('networkidle')
  const video = page.locator('#mixing-effects video')
  await expect(video).toHaveAttribute('preload', 'none')
  await expect(video).toHaveAttribute('data-track', 'help.video.mixing')
  await expect(video).toHaveAttribute('poster', '/media/mixing-howto-poster.jpg')
  await expect(video.locator('source')).toHaveAttribute('src', VIDEO)
  await expect(video.locator('source')).toHaveAttribute('type', 'video/mp4')
  const captions = video.locator('track')
  await expect(captions).toHaveAttribute('kind', 'captions')
  await expect(captions).toHaveAttribute('src', '/media/mixing-howto.en.vtt')
  await expect(captions).toHaveAttribute('default', '')
  expect(downloads).toEqual([])
  const full = await request.get(TRACKS_URL + VIDEO)
  expect(full.status()).toBe(200)
  expect(full.headers()['content-type']).toMatch(/^video\/mp4\b/)
  const range = await request.get(TRACKS_URL + VIDEO, { headers: { Range: 'bytes=0-99' } })
  expect(range.status()).toBe(206)
  const vtt = await request.get(TRACKS_URL + '/media/mixing-howto.en.vtt')
  expect(vtt.status()).toBe(200)
  expect(vtt.headers()['content-type']).toMatch(/^text\/vtt\b/)
  expect((await vtt.text()).match(/-->/g)?.length).toBe(13)
  for (const path of HELP_PAGES) {
    await page.goto(TRACKS_URL + path)
    const toc = await page.locator('#help-toc-nav a').evaluateAll(as => as.map(a => a.getAttribute('href')))
    expect(toc.indexOf('#mixing-effects'), path).toBe(toc.indexOf('#sound-design') + 1)
    await expect(page.locator('#mixing-effects video source'), path).toHaveAttribute('src', VIDEO)
    await expect(page.locator('#mixing-effects table tr'), path).toHaveCount(14)
    expect(await page.locator('#sound-design + section').getAttribute('id'), path).toBe('mixing-effects')
  }
})

test('a viewing of the mixing and effects video counts once as help.video.mixing', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: { name: string; props: Record<string, unknown> }[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await page.goto(TRACKS_URL + '/help/#mixing-effects')
  await page.waitForLoadState('networkidle')
  const plays = async (): Promise<string[]> =>
    (await page.evaluate(() => (window as unknown as { __calls: { name: string; props: Record<string, unknown> }[] }).__calls))
      .filter(c => c.name === 'ui_click' && String(c.props.control).startsWith('help.video.'))
      .map(c => String(c.props.control))
  const fire = (type: string): Promise<void> => page.locator('#mixing-effects video').evaluate((el, t) => { el.dispatchEvent(new Event(t)) }, type)
  await fire('play')
  await expect.poll(plays).toEqual(['help.video.mixing'])
  await fire('pause')
  await page.waitForTimeout(1100)
  await fire('play')
  await page.waitForTimeout(300)
  expect(await plays()).toEqual(['help.video.mixing'])
})

test('every gesture in the mixing table does in the studio what the table says', async ({ page }) => {
  test.setTimeout(150_000)
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
  await openStudio(page)
  const tb = (n: string) => page.locator(`[data-track="${n}"]`)
  const strip = page.locator('.mix-strip').nth(1)
  const mix = <T>(expr: string): Promise<T> => page.evaluate(`(a => ${expr})(window.__tracksApp)`) as Promise<T>

  await tb('clip.panel.mixer').click()
  await expect(page.locator('.mix-strip')).toHaveCount(6)

  // fader: drag changes volume, double-click resets
  const fader = strip.locator('.fader-rail')
  const fb = (await fader.boundingBox())!
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2)
  await page.mouse.down()
  await page.mouse.move(fb.x + fb.width / 2, fb.y - 50, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => mix('a.project.tracks[1].mixer.volume')).toBeGreaterThan(0.82)
  await page.mouse.dblclick(fb.x + fb.width / 2, fb.y + fb.height / 2)
  await expect.poll(() => mix('a.project.tracks[1].mixer.volume')).toBe(0.8)

  // dial: drag, Shift fine, double-click reset
  const pan = strip.locator('.mini-dial-chip[data-track="mixer.pan"]')
  const pb = (await pan.boundingBox())!
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2)
  await page.mouse.down(); await page.mouse.move(pb.x + pb.width / 2, pb.y - 40, { steps: 5 }); await page.mouse.up()
  await expect.poll(() => mix('a.project.tracks[1].mixer.pan')).toBeGreaterThan(0.05)
  await page.mouse.dblclick(pb.x + pb.width / 2, pb.y + pb.height / 2)
  await expect.poll(() => mix('a.project.tracks[1].mixer.pan')).toBe(0)

  // EQ editor: add, drag, wheel, bypass
  await strip.locator('[data-track="mixer.eq_open"]').click()
  const canvas = page.locator('.help-overlay:not(.hidden) .eq-canvas')
  await canvas.waitFor()
  const cb = (await canvas.boundingBox())!
  const count = () => mix('a.project.tracks[1].mixer.eq.length')
  const n0 = await count()
  await page.mouse.click(cb.x + cb.width * 0.25, cb.y + cb.height * 0.4)
  await expect.poll(count).toBe(n0 + 1)
  await page.mouse.move(cb.x + cb.width * 0.25, cb.y + cb.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(cb.x + cb.width * 0.6, cb.y + cb.height * 0.25, { steps: 6 })
  await page.mouse.up()
  await page.mouse.wheel(0, -240)
  await page.waitForTimeout(300)
  const moved = await mix('a.project.tracks[1].mixer.eq.map(b => [Math.round(b.freq), Math.round(b.gain * 10) / 10, Math.round(b.q * 100) / 100])')
  expect(moved).not.toEqual([])
  await page.mouse.dblclick(cb.x + cb.width * 0.6, cb.y + cb.height * 0.25)
  await expect.poll(() => mix('a.project.tracks[1].mixer.eq.some(b => b.on === false)')).toBe(true)
  await page.mouse.click(40, 240) // close on a click outside the card
  await expect(canvas).toBeHidden()

  // compressor and sends
  await strip.locator('[data-track="mixer.compressor_toggle"]').click()
  await expect.poll(() => mix('a.project.tracks[1].mixer.comp.on')).toBe(true)
  const thr = strip.locator('.mini-dial-chip[data-track="mixer.compressor_threshold"]')
  const thb = (await thr.boundingBox())!
  await page.mouse.move(thb.x + thb.width / 2, thb.y + thb.height / 2)
  await page.mouse.down(); await page.mouse.move(thb.x + thb.width / 2, thb.y + 44, { steps: 5 }); await page.mouse.up()
  await expect.poll(() => mix('a.project.tracks[1].mixer.comp.threshold')).toBeLessThan(-20)
  const rev = strip.locator('.mini-dial-chip[data-track="mixer.send_reverb"]')
  await rev.scrollIntoViewIfNeeded()
  const rb = (await rev.boundingBox())!
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2)
  await page.mouse.down(); await page.mouse.move(rb.x + rb.width / 2, rb.y - 44, { steps: 5 }); await page.mouse.up()
  await expect.poll(() => mix('a.project.tracks[1].mixer.sendA')).toBeGreaterThan(0.05)

  // automation: A, click to add, drag, double-click deletes
  await page.locator('.track-head').nth(1).locator('[data-track="track.automation"]').click()
  const lane = page.locator('.auto-lane').first()
  await lane.waitFor()
  const lb = (await lane.boundingBox())!
  const pts = () => app(page, a => (a.project.tracks[1].auto.volume ?? []).length)
  for (const fx of [0.5, 0.35, 0.62]) {
    await page.mouse.click(lb.x + lb.width * fx, lb.y + lb.height * 0.6)
    if (await pts() === 1) break
    await page.waitForTimeout(300)
  }
  await expect.poll(pts).toBe(1)
  await page.mouse.move(lb.x + lb.width * 0.5, lb.y + lb.height * 0.6)
  await page.mouse.down()
  await page.mouse.move(lb.x + lb.width * 0.65, lb.y + lb.height * 0.25, { steps: 5 })
  await page.mouse.up()
  await page.locator('.auto-lane .auto-dot').first().dblclick()
  await expect.poll(pts).toBe(0)

  // W: dial moves during playback are written
  await tb('toolbar.automation_write').click()
  await page.keyboard.press('Space')
  await page.waitForTimeout(600)
  await rev.scrollIntoViewIfNeeded()
  const rb2 = (await rev.boundingBox())!
  const cx = rb2.x + rb2.width / 2, cy = rb2.y + rb2.height / 2
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  // three moves a quarter second apart (about half a beat at the demo's 112 BPM), so each
  // lands well past the 16th-note window in which a new write replaces the last point
  for (const dy of [15, 30, 45]) {
    await page.mouse.move(cx, cy - dy)
    await page.waitForTimeout(250)
  }
  await page.mouse.up()
  await page.waitForTimeout(500)
  await page.keyboard.press('Space')
  await tb('toolbar.automation_write').click()
  await expect.poll(() => app(page, a => (a.project.tracks[1].auto.sendA ?? []).length)).toBeGreaterThan(2)
})
