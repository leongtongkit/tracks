import type { Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { TRACKS_URL, expect, openStudio, test } from './fixtures'

// Usage counts: every control carries a stable data-track id, and one listener turns a click
// into a ui_click event (knob turns and drags into feature_use). Zaraz is replaced by a recorder.

type Call = { name: string; props: Record<string, unknown> }

async function allowAnalytics(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = {
      track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }),
      ecommerce: () => {},
      consent: { APIReady: true },
    }
  })
}

const calls = (page: Page): Promise<Call[]> => page.evaluate(() => (window as unknown as { __calls: Call[] }).__calls)
const clicked = async (page: Page): Promise<string[]> =>
  (await calls(page)).filter(c => c.name === 'ui_click').map(c => String(c.props.control))

// visible interactive elements with no usage id on themselves or a tagged parent, or still carrying a
// button helper's placeholder id ('<area>.control') that the caller should have replaced
async function untagged(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel = 'button, a[href], select, input:not([type=hidden]), textarea, [role=button], [role=tab], [role=menuitem], [role=switch], [role=slider]'
    return [...document.querySelectorAll<HTMLElement>(sel)]
      .filter(el => {
        const id = el.closest<HTMLElement>('[data-track]')?.dataset.track
        return el.getClientRects().length > 0 && (!id || id.endsWith('.control'))
      })
      .map(el => el.outerHTML.replace(/\s+/g, ' ').slice(0, 160))
  })
}

type AppApi = {
  project: { tracks: { id: string; kind: string; clips: { id: string }[] }[] }
  addTrack(kind: string): void
  armTrack(id: string): void
  selectClip(trackId: string, clipId: string): void
}

test('every visible studio control has a usage id', async ({ page }) => {
  test.setTimeout(120_000)
  await allowAnalytics(page)
  await openStudio(page)
  const missing = new Set<string>()
  const seen = new Set<string>()
  const look = async (where: string): Promise<void> => {
    for (const html of await untagged(page)) missing.add(`${where}: ${html}`)
    for (const id of await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-track]')].map(el => el.dataset.track!))) seen.add(id)
  }
  await look('studio')

  // one track of every kind, then every bottom panel tab for each track
  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: AppApi }).__tracksApp
    const have = new Set(app.project.tracks.map(t => t.kind))
    for (const kind of ['synth', 'drums', 'sampler', 'pads', 'audio', 'bus', 'soundfont', 'voice']) if (!have.has(kind)) app.addTrack(kind)
  })
  const tracks = await page.evaluate(() =>
    (window as unknown as { __tracksApp: AppApi }).__tracksApp.project.tracks.map(t => ({ id: t.id, kind: t.kind, clip: t.clips[0]?.id ?? null })),
  )
  for (const t of tracks) {
    await page.evaluate(({ id, clip }) => {
      const app = (window as unknown as { __tracksApp: AppApi }).__tracksApp
      app.armTrack(id)
      if (clip) app.selectClip(id, clip)
    }, t)
    for (const tab of ['clip', 'instrument', 'sounds', 'mixer']) {
      const button = page.locator(`[data-track="clip.panel.${tab}"]`)
      if (!(await button.isVisible())) continue
      await button.click()
      if (tab === 'sounds') await page.locator('.sounds-panel').waitFor()
      await look(`${t.kind} ${tab}`)
    }
  }

  // the pop-up panels
  const panels: [string, string][] = [
    ['toolbar.settings', 'settings.close'],
    ['toolbar.help', 'help.close'],
    ['toolbar.songs', 'menu.songs_close'],
    ['toolbar.feedback', 'feedback.close'],
    ['toolbar.share', 'menu.share_close'],
    ['toolbar.sheet', 'sheet.close'],
  ]
  for (const [id, close] of panels) {
    await page.locator(`[data-track="${id}"]:visible`).first().click()
    await page.waitForTimeout(300)
    await look(id)
    await page.locator(`[data-track="${close}"]:visible`).first().click()
    await page.waitForTimeout(200)
  }
  // UI_IDS_OUT=<file> writes every id seen, for the event catalogue
  if (process.env.UI_IDS_OUT) writeFileSync(process.env.UI_IDS_OUT, [...seen].sort().join('\n') + '\n')
  expect([...missing]).toEqual([])
})

test('a click in each studio area sends its control id, and a knob turn sends one event', async ({ page }) => {
  await allowAnalytics(page)
  await openStudio(page)
  const click = async (id: string): Promise<void> => {
    await page.locator(`[data-track="${id}"]:visible`).first().click()
    await page.waitForTimeout(50)
  }
  await click('toolbar.zoom_in')
  await click('track.mute')
  await click('clip.panel.mixer')
  await click('mixer.solo')
  await click('clip.panel.instrument')
  const synth = await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: AppApi }).__tracksApp
    const t = app.project.tracks.find(x => x.kind === 'synth')
    if (t) app.armTrack(t.id)
    return Boolean(t)
  })
  expect(synth, 'the demo song has a synth track').toBe(true)
  {
    const knob = page.locator('[data-track-drag="knob"]:visible').first()
    const box = (await knob.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - i * 4)
    await page.mouse.up()
  }
  await click('toolbar.settings')
  await click('settings.close')
  await click('toolbar.help')
  await click('help.close')
  await click('toolbar.songs')
  await click('menu.songs_close')

  const ids = await clicked(page)
  for (const id of ['toolbar.zoom_in', 'track.mute', 'clip.panel.mixer', 'mixer.solo', 'toolbar.settings', 'settings.close', 'toolbar.help', 'help.close', 'toolbar.songs', 'menu.songs_close'])
    expect(ids).toContain(id)
  const all = await calls(page)
  expect(all.find(c => c.name === 'ui_click' && c.props.control === 'track.mute')?.props).toEqual({ control: 'track.mute', area: 'track', method: 'click' })
  expect(all.filter(c => c.name === 'feature_use' && c.props.feature === 'zoom' && c.props.action === 'in')).toHaveLength(1)
  {
    const knobs = all.filter(c => c.name === 'feature_use' && c.props.feature === 'knob')
    expect(knobs).toHaveLength(1) // one per gesture, never per pixel
    expect(knobs[0].props).toMatchObject({ action: 'change', method: 'drag' })
    expect(String(knobs[0].props.control)).toMatch(/^instrument\./)
  }
})

test('playing the computer keys sounds and sends one live_keys event with the note count', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await allowAnalytics(page)
  await openStudio(page)
  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: AppApi }).__tracksApp
    app.armTrack(app.project.tracks.find(x => x.kind === 'synth')!.id)
  })
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  for (let i = 0; i < 3; i++) {
    await page.keyboard.down('z')
    await page.waitForTimeout(80)
    await page.keyboard.up('z')
  }
  expect((await calls(page)).filter(c => c.props?.feature === 'live_keys'), 'nothing until the player stops').toEqual([])
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const live = (await calls(page)).filter(c => c.name === 'feature_use' && c.props.feature === 'live_keys')
  expect(live.map(c => c.props)).toEqual([{ feature: 'live_keys', action: 'play', method: 'key', count: 3 }])
  expect(errors, 'counting never breaks playing').toEqual([])
})

test('typed words never leave in an event', async ({ page }) => {
  await allowAnalytics(page)
  await openStudio(page)
  await page.locator('[data-track="track.add.voice"]').click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  const lyrics = page.locator('[data-track="voice.lyrics"]:visible').first()
  await lyrics.fill('Zebra quietly sings tangerine')
  await lyrics.blur()
  await page.locator('.song-name').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Private Marmalade Song')
  await page.keyboard.press('Enter')
  await page.locator('[data-track="toolbar.feedback"]').click()
  const message = page.locator('[data-track="feedback.message"]:visible').first()
  await message.fill('Personal note about kumquats')
  await message.blur()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const all = await calls(page)
  expect(all.some(c => c.name === 'feature_use' && c.props.feature === 'text')).toBe(true)
  const text = JSON.stringify(all)
  for (const word of ['Zebra', 'tangerine', 'Marmalade', 'kumquats']) expect(text).not.toContain(word)
  for (const c of all.filter(c => c.name === 'ui_click' || c.name === 'feature_use'))
    for (const v of Object.values(c.props)) if (typeof v === 'string') expect(v).toMatch(/^[a-z0-9_.]+$/)
})

test('sheet editor: every control has an id and a click is counted', async ({ page }) => {
  await allowAnalytics(page)
  await page.goto(`${TRACKS_URL}/sheet-music`)
  await expect(page.locator('[data-track="sheet.length_8"]').first()).toBeVisible()
  expect(await untagged(page)).toEqual([])
  await page.locator('[data-track="sheet.length_8"]').first().click()
  await expect.poll(() => clicked(page)).toContain('sheet.length_8')
})

test.describe('phone page', () => {
  test.use({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('every control has an id and a tap is counted as touch', async ({ page }) => {
    await allowAnalytics(page)
    await page.goto(`${TRACKS_URL}/studio`)
    await expect(page.locator('[data-track="phone.demo"]')).toBeVisible()
    expect(await untagged(page)).toEqual([])
    await page.locator('[data-track="phone.demo"]').tap()
    await expect.poll(async () => (await calls(page)).find(c => c.name === 'ui_click' && c.props.control === 'phone.demo')?.props)
      .toEqual({ control: 'phone.demo', area: 'phone', method: 'touch' })
  })
})
