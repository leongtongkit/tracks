import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// Live singing from the computer keys, as on the CHIMERA site: A W S E D F T G Y H U J K O L P ; play a piano from the
// voice's base note (C3 for a male voice), Z and X move it an octave, and a key pressed while another is held glides
// legato into the next syllable instead of ending the first one.

type Msg = { type: string; tag?: number; gestures?: { tag?: number; label?: string; targets: Record<string, number> }[]; key?: string }
type LogWindow = { __log: Msg[]; __tracksApp: any }

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    const w = window as unknown as LogWindow
    w.__log = []
    const post = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (msg: any, ...rest: any[]) {
      if (msg && (msg.type === 'schedule' || msg.type === 'release')) w.__log.push({ type: msg.type, tag: msg.tag, gestures: msg.gestures })
      return (post as any).call(this, msg, ...rest)
    }
  })
})

const log = (page: Page): Promise<Msg[]> => page.evaluate(() => (window as unknown as LogWindow).__log)
const schedules = async (page: Page): Promise<Msg[]> => (await log(page)).filter(m => m.type === 'schedule')
const waitSchedules = (page: Page, n: number) =>
  page.waitForFunction(count => (window as unknown as LogWindow).__log.filter(m => m.type === 'schedule').length >= count, n, { timeout: 30_000 })
const labels = (m: Msg): string[] => (m.gestures ?? []).map(g => g.label ?? '').filter(Boolean)
const pitches = (m: Msg): number[] => (m.gestures ?? []).map(g => g.targets.f0).filter((x): x is number => x !== undefined).map(x => Math.round(x * 10) / 10)

// the key is logged before it is pressed, so the messages after it in the log are the ones it caused
async function key(page: Page, action: 'down' | 'up', k: string): Promise<void> {
  await page.evaluate(([a, name]) => (window as unknown as LogWindow).__log.push({ type: 'key-' + a, key: name }), [action, k])
  if (action === 'down') await page.keyboard.down(k)
  else await page.keyboard.up(k)
}

async function fromTheStart(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as LogWindow
    const app = w.__tracksApp
    const track = app.project.tracks.find((t: any) => t.kind === 'voice')
    app.seekLiveSyllable(track.id, app.selectedClip?.clipId ?? track.clips[0].id, 'start')
    w.__log = []
  })
}

test('voice keys follow the site layout and overlapping keys sing legato', async ({ page }) => {
  test.setTimeout(150_000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.getByRole('button', { name: '+ Singing voice' }).click()
  await expect(page.getByRole('textbox', { name: 'Lyrics' })).toBeVisible()
  await page.evaluate(() => {
    const app = (window as unknown as LogWindow).__tracksApp
    const track = app.project.tracks.find((t: any) => t.kind === 'voice')
    track.voice = { ...track.voice, body: 'male', mix: undefined }
    app.setClipLyrics(track.id, app.selectedClip?.clipId ?? track.clips[0].id, 'hello world', false)
    app.armTrack(track.id)
    ;(document.activeElement as HTMLElement | null)?.blur()
  })

  // the first press loads the voice; a press made while it loads still sings once it is ready
  await key(page, 'down', 'a')
  await waitSchedules(page, 1)
  await key(page, 'up', 'a')
  // A = C3 for a male voice (130.8 Hz); X moves the keys up an octave, Z back
  expect(pitches((await schedules(page))[0])).toContain(130.8)
  await page.waitForTimeout(500)
  await fromTheStart(page)
  await key(page, 'down', 'x'); await key(page, 'up', 'x')
  await key(page, 'down', 'a'); await waitSchedules(page, 1); await key(page, 'up', 'a')
  expect(pitches((await schedules(page))[0])).toContain(261.6)
  await key(page, 'down', 'z'); await key(page, 'up', 'z')
  await page.waitForTimeout(500)

  // legato: A, then S while A is held, then D while S is held (HEL, LO, WORLD)
  await fromTheStart(page)
  await key(page, 'down', 'a'); await waitSchedules(page, 1)
  await key(page, 'down', 's'); await waitSchedules(page, 2)
  await key(page, 'up', 'a'); await page.waitForTimeout(150)
  await key(page, 'down', 'd'); await waitSchedules(page, 3)
  await key(page, 'up', 's'); await page.waitForTimeout(150)
  await key(page, 'up', 'd'); await waitSchedules(page, 4)
  await page.waitForTimeout(300)
  const legato = await log(page)
  const sched = legato.filter(m => m.type === 'schedule')
  expect(sched).toHaveLength(4)
  // releasing a key that is no longer sounding sends nothing
  const afterUpA = legato.slice(legato.findIndex(m => m.type === 'key-up' && m.key === 'a') + 1)
  expect(afterUpA[0]).toMatchObject({ type: 'key-down', key: 'd' })
  // the second press ends the first note's tags, then sings the next syllable at D3
  const firstTag = Math.min(...(sched[0].gestures ?? []).map(g => g.tag!))
  const atS = legato.slice(legato.findIndex(m => m.type === 'key-down' && m.key === 's') + 1)
  expect(atS.slice(0, 3).map(m => m.type === 'release' ? `release ${m.tag! - firstTag}` : m.type)).toEqual(['release 0', 'release 1', 'schedule'])
  expect(pitches(sched[1])).toContain(146.8)
  // into WORLD, the held LO carries its off-glide (u) before WORLD's vowel, then moves to E3
  const world = labels(sched[2])
  expect(world.indexOf('u')).toBeGreaterThanOrEqual(0)
  expect(world.indexOf('u')).toBeLessThan(world.indexOf('ɝ'))
  expect(pitches(sched[2])).toEqual(expect.arrayContaining([146.8, 164.8]))
  expect(labels(sched[2])).not.toContain('exhale')
  // the last release sings WORLD's coda and breathes out
  expect(labels(sched[3])).toEqual(expect.arrayContaining(['l', 'd', 'exhale']))

  // control: the same keys one at a time end LO with its own coda and breath before WORLD starts
  await page.waitForTimeout(500)
  await fromTheStart(page)
  await key(page, 'down', 'a'); await waitSchedules(page, 1); await key(page, 'up', 'a'); await page.waitForTimeout(200)
  await key(page, 'down', 's'); await waitSchedules(page, 2); await key(page, 'up', 's'); await waitSchedules(page, 3)
  await page.waitForTimeout(200)
  await key(page, 'down', 'd'); await waitSchedules(page, 4); await key(page, 'up', 'd'); await waitSchedules(page, 5)
  const detached = await schedules(page)
  expect(labels(detached[2])).toEqual(expect.arrayContaining(['u', 'exhale']))
  expect(labels(detached[3])).not.toContain('u')
  expect(errors).toEqual([])
})
