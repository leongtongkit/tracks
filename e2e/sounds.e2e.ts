import type { Page } from '@playwright/test'
import { expect, openStudio, test, waitForStudio } from './fixtures'

// One-tap sounds: the Sounds tab puts a finished sound on the armed track (instrument, effects, EQ and
// compressor) as one undo step, its knobs move several settings at once, and a saved song reopens with it.
// The tab's code loads on first use; when it or a sound cannot load, the track stays as it was.

interface Track { id: string; kind: string; patch: { name: string; fx: Record<string, { on: boolean; mix: number }> }; mixer: unknown; drums: unknown; sound?: { id: string; knobs: number[] } }
interface App {
  project: { tracks: Track[] }
  song: { store(id: string): { getPatch(): Track['patch'] } | undefined; collectPatches(p: unknown): void }
  armTrack(id: string): void
}

/** The track as the engine has it: the live patch, the mixer strip, the drums and the sound. */
const state = (page: Page, kind: string): Promise<string> =>
  page.evaluate(k => {
    const app = (window as unknown as { __tracksApp: App }).__tracksApp
    const t = app.project.tracks.find(x => x.kind === k)!
    return JSON.stringify({ patch: app.song.store(t.id)?.getPatch() ?? t.patch, mixer: t.mixer, drums: t.drums, sound: t.sound ?? null })
  }, kind)

const arm = (page: Page, kind: string): Promise<void> =>
  page.evaluate(k => {
    const app = (window as unknown as { __tracksApp: App }).__tracksApp
    app.armTrack(app.project.tracks.find(x => x.kind === k)!.id)
  }, kind)

const openSounds = async (page: Page): Promise<void> => {
  await page.locator('[data-track="clip.panel.sounds"]').click()
  await expect(page.locator('.sounds-panel')).toBeVisible()
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tracks.welcome.v1', '9'))
})

test('one tap sets a synth sound, undo puts the old one back in one step, and the knobs move it', async ({ page }) => {
  await openStudio(page)
  await arm(page, 'synth')
  await openSounds(page)
  const panel = page.locator('.sounds-panel')
  await expect(panel.locator('.sounds-cat')).toHaveText(['Bass', 'Keyboards', 'Pad', 'Lead'])
  await expect(panel.locator('[data-track^="instrument.sound."]')).toHaveCount(9)
  await expect(panel.locator('[data-track="instrument.sound.warm_vocal"]')).toHaveCount(0)

  const before = await state(page, 'synth')
  const pick = panel.locator('[data-track="instrument.sound.warm_electric_piano"]')
  await expect(pick).toHaveAttribute('title', /electric piano/)
  await pick.click()
  await expect(panel.locator('.sounds-knobs strong')).toHaveText('Warm electric piano')
  await expect(panel.locator('.sounds-knobs [data-track^="instrument.sound_knob."]')).toHaveCount(8)
  await expect(panel.locator('[data-track="instrument.sound.warm_electric_piano"]')).toHaveClass(/seg-on/)
  const after = JSON.parse(await state(page, 'synth'))
  expect(after.patch.name).toBe('Warm electric piano')
  expect(after.patch.fx.chorus.on).toBe(true)
  expect(after.sound).toEqual({ id: 'warm_electric_piano', knobs: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5] })

  // one undo step back to the old sound, redo forward again
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => state(page, 'synth')).toBe(before)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(async () => JSON.parse(await state(page, 'synth')).sound?.id).toBe('warm_electric_piano')

  // turn the Space knob up: the reverb grows and the knob position is kept
  await openSounds(page)
  const space = page.locator('[data-track="instrument.sound_knob.space"]')
  const box = (await space.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - i * 8)
  await page.mouse.up()
  const turned = JSON.parse(await state(page, 'synth'))
  expect(turned.sound.knobs[6]).toBeGreaterThan(0.6)
  expect(turned.patch.fx.reverb.mix).toBeGreaterThan(after.patch.fx.reverb.mix)
  expect(turned.patch.fx.reverb.on).toBe(true)
  expect(turned.patch.fx.chorus).toEqual(after.patch.fx.chorus) // other settings stay

  // the song is saved in the browser: reopened, the sound and its knobs are back
  await page.reload()
  await waitForStudio(page)
  const reopened = JSON.parse(await state(page, 'synth'))
  expect(reopened.sound).toEqual(turned.sound)
  expect(reopened.patch).toEqual(turned.patch)
  await arm(page, 'synth')
  await openSounds(page)
  await expect(page.locator('.sounds-knobs strong')).toHaveText('Warm electric piano')
})

test('drum and vocal tracks get their own sounds; other tracks say what sounds are for', async ({ page }) => {
  await openStudio(page)
  await arm(page, 'drums')
  await openSounds(page)
  const panel = page.locator('.sounds-panel')
  await expect(panel.locator('.sounds-cat')).toHaveText(['Drums'])
  // the list sits right under the line above it, not pushed down the panel by empty space (a tall
  // window gives the panel the most room to spread out in)
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.waitForTimeout(300)
  const intro = (await panel.locator('.sounds-intro').boundingBox())!
  const first = (await panel.locator('[data-track^="instrument.sound."]').first().boundingBox())!
  expect(first.y - (intro.y + intro.height), 'gap between the intro line and the first sound').toBeLessThan(24)
  await panel.locator('[data-track="instrument.sound.tight_808_kick"]').click()
  const drums = JSON.parse(await state(page, 'drums'))
  expect(drums.drums.kit).toBe('808')
  expect(drums.drums.drums.kick).toEqual({ tune: -2, decay: 0.55, level: 0.75 })
  expect(drums.mixer.comp.on).toBe(true)
  await expect(panel.locator('[data-track^="instrument.sound_knob."]')).toHaveCount(7)

  await page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: App & { addTrack(kind: string): void } }).__tracksApp
    app.addTrack('voice')
    app.addTrack('sampler')
  })
  await arm(page, 'voice')
  await openSounds(page)
  await expect(page.locator('.sounds-panel .sounds-cat')).toHaveText(['Vocal'])
  await page.locator('[data-track="instrument.sound.bright_pop_vocal"]').click()
  const voice = JSON.parse(await state(page, 'voice'))
  expect(voice.mixer.deEss.on).toBe(true)
  expect(voice.patch.fx.delay.on).toBe(true)

  await arm(page, 'sampler')
  await openSounds(page)
  await expect(page.locator('.sounds-intro')).toHaveText('Sounds are for synth, drum, audio and singing voice tracks.')
  await expect(page.locator('[data-track^="instrument.sound."]')).toHaveCount(0)
})

test('when the sounds cannot load, the studio says so and the track is unchanged', async ({ page }) => {
  await page.route(/\/assets\/sounds-panel-[\w-]+\.js$/, route => route.abort())
  await openStudio(page)
  await arm(page, 'synth')
  const before = await state(page, 'synth')
  await page.locator('[data-track="clip.panel.sounds"]').click()
  await expect(page.locator('.bottom-hint')).toHaveText('Could not load the sounds. Check your connection and try again.')
  expect(await state(page, 'synth')).toBe(before)
})

test('a broken sound gives a plain message and leaves the track unchanged', async ({ page }) => {
  // the electric piano sound arrives naming an instrument that does not exist
  let broken = false
  await page.route(/\/assets\/sounds-panel-[\w-]+\.js$/, async route => {
    const res = await route.fetch()
    const body = await res.text()
    const bad = body.replace(/(["'])EP Glow\1/, '$1No Such Preset$1')
    broken = bad !== body
    await route.fulfill({ response: res, body: bad })
  })
  await openStudio(page)
  await arm(page, 'synth')
  const before = await state(page, 'synth')
  await openSounds(page)
  expect(broken, 'the sound was broken on its way to the page').toBe(true)
  await page.locator('[data-track="instrument.sound.warm_electric_piano"]').click()
  await expect(page.locator('.sounds-msg')).toHaveText('That sound could not be loaded, so the track is unchanged.')
  expect(await state(page, 'synth')).toBe(before)
  await page.locator('[data-track="instrument.sound.bright_lead"]').click() // the other sounds still work
  await expect.poll(async () => JSON.parse(await state(page, 'synth')).sound?.id).toBe('bright_lead')
})
