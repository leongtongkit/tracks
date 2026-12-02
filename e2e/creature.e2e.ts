import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test, waitForStudio } from './fixtures'

// The creature clip: "+ Creature" adds a voice track whose clip plays one of the four creatures. Its panel loads
// only when opened: the gallery, each creature's calls, Breathe, what the keys play, the controls in pages of four,
// the drawings, and a plain message when the saved call is not the creature's. What the live voice is told is read
// from the messages the page posts to its worklet.

const LAZY = /creature-panel-[^/]*\.js/

interface Msg { type: string; id?: string; pitch?: number; level?: number; values?: Record<string, number> }
interface Clip { id: string; creature?: { id: string; params: Record<string, number>; call?: string } }
interface App {
  project: { tracks: { id: string; kind: string; clips: Clip[] }[] }
  setClipCreature(trackId: string, clipId: string, patch: Record<string, unknown>, what: string): void
}
type W = { __tracksApp: App; __msgs: Msg[]; __calls: { name: string; props: Record<string, unknown> }[]; zaraz: unknown }

const clipOf = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as W).__tracksApp
  const t = app.project.tracks.find(x => x.clips.some(c => c.creature))
  return t ? { trackId: t.id, clipId: t.clips[0].id, creature: JSON.parse(JSON.stringify(t.clips[0].creature)) as NonNullable<Clip['creature']> } : null
})
const msgs = (page: Page) => page.evaluate(() => (window as unknown as W).__msgs)

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as W
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
    w.__msgs = []
    const post = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      const m = args[0] as { type?: string } | null
      if (m && typeof m === 'object' && typeof m.type === 'string' && ['creature', 'cparams', 'call', 'stopCall', 'gate'].includes(m.type)) w.__msgs.push(JSON.parse(JSON.stringify(m)) as Msg)
      return (post as (...a: unknown[]) => void).apply(this, args)
    } as typeof MessagePort.prototype.postMessage
  })
})

test('a creature clip: the four creatures, calls, Breathe, keys, controls and drawings', async ({ page, context }) => {
  test.setTimeout(240_000)
  const lazy: string[] = []
  context.on('request', r => { if (LAZY.test(r.url())) lazy.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForLoadState('networkidle')
  expect(lazy, 'the creature panel loads only when a creature clip is opened').toEqual([])

  await page.getByRole('button', { name: '+ Creature' }).click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  const panel = page.locator('.creature-panel')
  await expect(panel.locator('.creature-pick')).toHaveCount(4)
  expect(lazy.length).toBeGreaterThan(0)
  let clip = (await clipOf(page))!
  expect(clip.creature).toEqual({ id: 'songbird', params: {} })
  await expect(panel.getByRole('group', { name: 'What this clip does' }).getByRole('button', { name: 'Creature', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('.creature-view')).toBeVisible()
  await expect(panel.locator('.creature-airway')).toBeVisible()
  await expect(panel.locator('.creature-spectrogram')).toBeVisible()
  await expect(panel.locator('.creature-note')).toHaveText('')

  // each creature: its calls (4, 4, 4, 3), its pages (3, 2, 2, 2), and the controls start from its own defaults
  const shapes: [string, string, number, number][] = [['songbird', 'Songbird', 4, 3], ['seal', 'Seal', 4, 2], ['alligator', 'Alligator', 4, 2], ['elephant', 'Elephant', 3, 2]]
  for (const [id, name, calls, pages] of shapes) {
    await panel.locator(`.creature-pick[data-creature="${id}"]`).click()
    await expect(panel.locator(`.creature-pick[data-creature="${id}"]`)).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.locator('.creature-title strong')).toHaveText(name)
    await expect(panel.locator('[data-track="voice.creature_call"]')).toHaveCount(calls)
    await expect(panel.locator('[data-track="voice.creature_page"]')).toHaveCount(pages)
    await expect(panel.locator('[data-track="voice.creature_control"]')).toHaveCount(4)
    await expect(panel.locator('[data-track="voice.creature_keys"] option')).toHaveCount(calls + 1)
    expect((await clipOf(page))!.creature).toEqual({ id, params: {} })
  }
  // the creature went to the live voice too
  await expect.poll(async () => (await msgs(page)).filter(m => m.type === 'creature').map(m => m.id)).toEqual(['seal', 'alligator', 'elephant'])

  // the seal: a call plays, and pressed while it sounds it stops
  await panel.locator('.creature-pick[data-creature="seal"]').click()
  const trill = panel.locator('[data-track="voice.creature_call"][data-call="trill"]')
  await expect(trill).toHaveText('Descending trill')
  const mark = (await msgs(page)).length
  await trill.click()
  await expect.poll(async () => (await msgs(page)).slice(mark).filter(m => m.type === 'call')).toEqual([{ type: 'call', id: 'trill' }])
  await expect(trill).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 })
  await expect(trill).toHaveText('Stop')
  await expect(panel.locator('.creature-readouts')).not.toHaveText('')
  await trill.click()
  await expect.poll(async () => (await msgs(page)).slice(mark).filter(m => m.type === 'stopCall').length).toBe(1)
  await expect(trill).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 })

  // Breathe: the gate opens, then closes
  const breathe = panel.locator('[data-track="voice.creature_breathe"]')
  const before = (await msgs(page)).length
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'true')
  await breathe.click()
  await expect(breathe).toHaveAttribute('aria-pressed', 'false')
  const gates = (await msgs(page)).slice(before).filter(m => m.type === 'gate').map(m => m.level)
  expect(gates.slice(-2)).toEqual([1, 0])

  // what the keys play: a call is saved in the clip, and a computer key plays it at the key's pitch
  await panel.locator('[data-track="voice.creature_keys"]').selectOption('zap')
  await expect.poll(async () => (await clipOf(page))!.creature.call).toBe('zap')
  await expect(panel.locator('[data-track="voice.creature_keys"]')).toHaveValue('zap')
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  const keyMark = (await msgs(page)).length
  await page.keyboard.press('a')
  await expect.poll(async () => (await msgs(page)).slice(keyMark).filter(m => m.type === 'call')).toEqual([{ type: 'call', id: 'zap', pitch: expect.any(Number) }])

  // a control: saved in the clip, sent to the live voice, and the drawing follows
  const view = panel.locator('canvas.creature-view')
  const shot = () => view.evaluate((c: HTMLCanvasElement) => c.toDataURL())
  await panel.locator('[data-track="voice.creature_page"][data-page="2"]').click()
  const mouth = panel.locator('[data-control="mouth"]')
  await expect(mouth).toBeVisible()
  await page.waitForTimeout(800)
  const still = await shot()
  const cp = (await msgs(page)).length
  await mouth.fill('1000')
  await expect.poll(async () => (await clipOf(page))!.creature.params.mouth).toBeCloseTo(1, 3)
  expect((await msgs(page)).slice(cp).filter(m => m.type === 'cparams').pop()).toEqual({ type: 'cparams', values: { mouth: expect.closeTo(1, 3) } })
  await expect.poll(shot, { timeout: 20_000 }).not.toBe(still)
  await expect(panel.locator('[data-control="mouth"]')).toHaveValue('1000')
  // and it goes on drawing once the control is saved (the panel's redraw once left it frozen after a frame or two)
  const frames = (): Promise<number> => view.evaluate(async (c: HTMLCanvasElement) => {
    const ctx = c.getContext('2d')!, own = ctx.clearRect
    let n = 0
    ctx.clearRect = function (...a: Parameters<typeof own>) { n++; return own.apply(this, a) }
    await new Promise(r => setTimeout(r, 1000))
    ctx.clearRect = own
    return n
  })
  await page.waitForTimeout(500)
  expect(await frames()).toBeGreaterThan(5)
  // Home puts it back to the default, which leaves the song with nothing to remember
  await panel.locator('[data-control="mouth"]').focus()
  await page.keyboard.press('Home')
  await expect.poll(async () => (await clipOf(page))!.creature.params).toEqual({})
  // the page stays while the panel redraws
  await expect(panel.locator('[data-track="voice.creature_page"][data-page="2"]')).toHaveAttribute('aria-pressed', 'true')

  // Labels and Sound pressure: view settings that stay while the panel redraws
  const labels = panel.locator('[data-track="voice.creature_labels"]')
  const pressure = panel.locator('[data-track="voice.creature_pressure"]')
  await expect(labels).toHaveAttribute('aria-pressed', 'true')
  await expect(pressure).toHaveAttribute('aria-pressed', 'true')
  await labels.click()
  await pressure.click()
  await expect(labels).toHaveAttribute('aria-pressed', 'false')
  await expect(pressure).toHaveAttribute('aria-pressed', 'false')
  await panel.locator('[data-control="mouth"]').fill('500')
  await expect.poll(async () => (await clipOf(page))!.creature.params.mouth).toBeCloseTo(0.5, 2)
  await expect(panel.locator('[data-track="voice.creature_labels"]')).toHaveAttribute('aria-pressed', 'false')
  await expect(panel.locator('[data-track="voice.creature_pressure"]')).toHaveAttribute('aria-pressed', 'false')
  await panel.locator('[data-track="voice.creature_labels"]').click()
  await panel.locator('[data-track="voice.creature_pressure"]').click()

  // a saved call that is not one of this creature's calls: a plain message, never silence
  clip = (await clipOf(page))!
  await page.evaluate(([t, c]) => (window as unknown as W).__tracksApp.setClipCreature(t, c, { call: 'moo' }, 'test'), [clip.trackId, clip.clipId])
  await expect(panel.locator('.creature-note')).toHaveText('“moo” is not one of the Seal’s calls. Its notes play the held voice.')
  await panel.locator('[data-track="voice.creature_keys"]').selectOption('')
  await expect(panel.locator('.creature-note')).toHaveText('')
  expect((await clipOf(page))!.creature.call).toBeUndefined()

  // the Instrument tab says where a creature clip's controls are
  await page.locator('[data-track="clip.panel.instrument"]').click()
  await expect(page.getByText('A creature clip uses its own controls in the Clip tab.')).toBeVisible()
  await page.locator('[data-track="clip.panel.clip"]').click()

  // the control ids reached analytics
  const controls = await page.evaluate(() => (window as unknown as W).__calls.filter(c => c.name === 'ui_click').map(c => String(c.props.control)))
  expect(controls).toEqual(expect.arrayContaining([
    'track.add.creature', 'voice.creature_pick', 'voice.creature_call', 'voice.creature_breathe', 'voice.creature_keys',
    'voice.creature_page', 'voice.creature_labels', 'voice.creature_pressure',
  ]))
})

test('a creature clip is kept when the song reloads', async ({ page }) => {
  test.setTimeout(180_000)
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Creature' }).click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  const panel = page.locator('.creature-panel')
  await panel.locator('.creature-pick[data-creature="elephant"]').click()
  await panel.locator('[data-track="voice.creature_keys"]').selectOption('trumpet')
  await panel.locator('[data-track="voice.creature_control"]').first().fill('900')
  await expect.poll(async () => Object.keys((await clipOf(page))!.creature.params).length).toBe(1)
  const saved = (await clipOf(page))!.creature
  expect(saved).toMatchObject({ id: 'elephant', call: 'trumpet' })
  await page.waitForTimeout(3000) // autosave
  await page.reload()
  await waitForStudio(page)
  await expect.poll(async () => (await clipOf(page))?.creature).toEqual(saved)
})
