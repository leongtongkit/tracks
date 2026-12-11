import type { Page } from '@playwright/test'
import { expect, openSongsPanel, openStudio, test } from './fixtures'

// "Show chords": the LV-Chordia model names the chords of an imported clip, they appear in a lane
// above the timeline with the song's key, and "Add a chord track" plays them on a new instrument
// track. The chord finder (its worker, the model and the ONNX runtime) is fetched only when the
// button is pressed, and a silent clip answers with a plain message.

const CHORD_FINDER = /chord-worker|lv_chordia|chords-[\w-]+\.json|plan-\d\d-|ort-wasm/
const BPM = 100
const BAR = 4 * 60 / BPM
// the acceptance probe: C, G, Am, F, two bars each, plucked root, third, fifth and octave
const PROBES: [string, number[]][] = [
  ['C', [130.81, 164.81, 196.0, 261.63]],
  ['G', [98.0, 123.47, 146.83, 196.0]],
  ['Am', [110.0, 130.81, 164.81, 220.0]],
  ['F', [87.31, 110.0, 130.81, 174.61]],
]

function wav(samples: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

function sequenceAudio(probes: [string, number[]][], rate = 22050): Float32Array {
  const pcm = new Float32Array(Math.ceil(probes.length * 2 * BAR * rate))
  let pos = 0
  for (const [, freqs] of probes) {
    const len = Math.floor(2 * BAR * rate)
    for (let i = 0; i < len && pos + i < pcm.length; i++) {
      const t = i / rate
      let v = 0
      for (const f of freqs) v += Math.sin(2 * Math.PI * f * t)
      pcm[pos + i] = v * Math.exp(-1.6 * (t % 0.6)) * 0.22
    }
    pos += len
  }
  return pcm
}

const probeAudio = (rate = 22050): Float32Array => sequenceAudio(PROBES, rate)
// a second, distinct progression (the same four proven voicings, rotated), so
// one clip's chords can never pass for another's
const PROBES_B: [string, number[]][] = [
  ['Am', [110.0, 130.81, 164.81, 220.0]],
  ['F', [87.31, 110.0, 130.81, 174.61]],
  ['C', [130.81, 164.81, 196.0, 261.63]],
  ['G', [98.0, 123.47, 146.83, 196.0]],
]

type Call = { name: string; props?: Record<string, unknown> }
const calls = (page: Page): Promise<Call[]> => page.evaluate(() => ((window as unknown as { __calls?: Call[] }).__calls ?? []).slice())

/** Collects console errors and page errors; a chord test ends with none. */
function watchPageErrors(page: Page): string[] {
  const problems: string[] = []
  page.on('console', m => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`))
  return problems
}

async function emptySong(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const w = window as unknown as { __calls: Call[]; zaraz: unknown }
    w.__calls = []
    w.zaraz = { track: (name: string, props: Record<string, unknown>) => w.__calls.push({ name, props }), ecommerce: () => {}, consent: { APIReady: true } }
  })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start new', exact: true })
  if (await start.isVisible()) await start.click()
}

async function importClip(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.getByRole('button', { name: '+ Audio', exact: true }).click()
  await page.locator('[data-track="clip.panel.instrument"]').click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-track="clip.audio_import"]').click()
  await (await chooser).setFiles({ name, mimeType: 'audio/wav', buffer })
}

test('Show chords names an imported song\'s chords, loads only when asked, and turns them into a track', async ({ page, context }) => {
  test.setTimeout(300_000)
  const problems = watchPageErrors(page)
  const fetched: string[] = []
  context.on('request', r => { if (CHORD_FINDER.test(r.url())) fetched.push(r.url()) })
  await emptySong(page)
  await importClip(page, 'c-g-am-f.wav', wav(probeAudio(), 22050))
  await page.waitForLoadState('networkidle')
  expect(fetched, 'Show chords fetches nothing of the chord finder before the press').toEqual([])

  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  await bar.getByRole('button', { name: 'Show chords' }).click()
  // the clip panel opens on the Chords section, which runs the finder
  const status = page.locator('[data-track="clip.show_chords"] ~ [role=status]')
  await expect(status).toHaveText('4 chords found. They are shown above the timeline.', { timeout: 180_000 })
  expect(fetched.some(u => /chord-worker/.test(u)) && fetched.some(u => /lv_chordia/.test(u)), 'the worker and the model were fetched on the press').toBe(true)

  // the lane: the four chords in order, and the voted key
  const lane = page.locator('.chord-lane')
  await expect(lane).toBeVisible()
  await expect(lane.locator('.chord-block')).toHaveText(['C', 'G', 'Am', 'F'])
  await expect(page.locator('.chord-key')).toHaveText('C major')
  // nothing may cover a block: the centre of each block's VISIBLE span (clipped
  // to the timeline's viewport — a block whose far end is scrolled off-screen
  // is judged by what shows) hit-tests into the lane, never into a control
  const covered = await lane.locator('.chord-block').evaluateAll(blocks => {
    const view = document.querySelector('.lane-scroll')?.getBoundingClientRect()
    const bad: string[] = []
    for (const b of blocks) {
      const r = b.getBoundingClientRect()
      if (!view) { bad.push(b.textContent ?? '?'); continue }
      const l = Math.max(r.left, view.left), right = Math.min(r.right, view.right)
      const top = Math.max(r.top, view.top), bottom = Math.min(r.bottom, view.bottom)
      if (right - l < 8 || bottom - top < 8) continue // nothing of it shows here
      const hit = document.elementFromPoint((l + right) / 2, (top + bottom) / 2)
      if (!hit || !hit.closest('.chord-lane')) bad.push(b.textContent ?? '?')
    }
    return bad
  })
  expect(covered, 'every visible chord block is uncovered').toEqual([])

  // Add a chord track: a new instrument track playing them
  const tracksBefore = await page.evaluate(() => window.__tracksApp.project.tracks.length)
  await page.locator('[data-track="clip.chords_add"]').click()
  await expect.poll(() => page.evaluate(() => window.__tracksApp.project.tracks.length)).toBe(tracksBefore + 1)
  const made = await page.evaluate(() => {
    const track = window.__tracksApp.project.tracks.at(-1)
    const clip = track.clips[0]
    return { name: track.name, pitches: clip.notes.map(n => n.pitch), starts: clip.notes.map(n => n.start) }
  })
  expect(made.name).toBe('c-g-am-f chords')
  // one bass note under three chord tones per chord: the C, G, Am and F voicings
  expect(made.pitches).toEqual([36, 48, 52, 55, 43, 55, 59, 62, 45, 57, 60, 64, 41, 53, 57, 60])
  // every chord starts within a beat of its true place: the song stays at its
  // default 120 BPM, so the probe's 100-BPM bar pairs fall every 9.6 song beats
  const starts = [...new Set(made.starts)]
  expect(starts).toHaveLength(4)
  for (const [i, target] of [0, 9.6, 19.2, 28.8].entries()) {
    expect(Math.abs(starts[i]! - target), `chord ${i + 1} start ${starts[i]}`).toBeLessThan(1)
  }

  // the counted uses: chords_show with the seconds it took, and the track
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'chords_show', props: expect.objectContaining({ seconds: expect.any(Number) }) }))
  await expect.poll(() => calls(page)).toContainEqual(
    expect.objectContaining({ name: 'chord_track_add', props: expect.objectContaining({ count: 4 }) }))

  // × hides the lane
  await page.locator('[data-track="clip.chords_hide"]').click()
  await expect(lane).toHaveCount(0)

  // back on the audio clip, its Chords section runs the finder again when
  // pressed — and Stop cancels: the lane goes, plainly stopped
  await page.locator('.lane .clip').first().click()
  await page.locator('[data-track="clip.panel.clip"]').click()
  await page.locator('[data-track="clip.show_chords"]').click()
  await expect(lane).toBeVisible()
  await expect(lane.locator('.chord-progress')).toBeVisible()
  await page.locator('[data-track="clip.chords_stop"]').click()
  await expect(status).toHaveText('Stopped.', { timeout: 60_000 })
  // the stop is said IN the lane too, on screen, where the progress was
  const outcome = page.locator('.chord-outcome')
  await expect(outcome).toHaveText('Stopped.')
  await expect(outcome).toBeInViewport()
  await page.locator('[data-track="clip.chords_hide"]').click()
  await expect(lane).toHaveCount(0)
  expect(problems, 'the chord flow logs no console or page errors').toEqual([])
})

test('a silent clip has no chords, and the section says so plainly', async ({ page }) => {
  test.setTimeout(120_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  await importClip(page, 'quiet.wav', wav(new Float32Array(22050 * 2), 22050))
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  await bar.getByRole('button', { name: 'Show chords' }).click()
  const status = page.locator('[data-track="clip.show_chords"] ~ [role=status]')
  await expect(status).toHaveText('This clip is silent, so it has no chords.', { timeout: 30_000 })
  // the lane itself says it, on screen, where the progress was
  const outcome = page.locator('.chord-outcome')
  await expect(outcome).toHaveText('This clip is silent, so it has no chords.')
  await expect(outcome).toBeInViewport()
  await expect(page.locator('.chord-lane .chord-block')).toHaveCount(0)
  await page.locator('[data-track="clip.chords_hide"]').click()
  await expect(page.locator('.chord-lane')).toHaveCount(0)
  expect(problems, 'the silent clip logs no console or page errors').toEqual([])
})

test('a failed model download says so plainly, and the button works again', async ({ page }) => {
  test.setTimeout(180_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  await importClip(page, 'c-g-am-f.wav', wav(probeAudio(), 22050))
  // the model's download fails on the first press…
  await page.route(/lv_chordia/, route => route.abort())
  const bar = page.locator('.clip-bar')
  await expect(bar).toBeVisible({ timeout: 15_000 })
  await bar.getByRole('button', { name: 'Show chords' }).click()
  const status = page.locator('[data-track="clip.show_chords"] ~ [role=status]')
  await expect(status).toHaveText('The chord finder could not load. Check your connection and try again.', { timeout: 60_000 })
  // the lane says it too, on screen, where the progress was
  const outcome = page.locator('.chord-outcome')
  await expect(outcome).toHaveText('The chord finder could not load. Check your connection and try again.')
  await expect(outcome).toBeInViewport()
  await expect(page.locator('.chord-lane .chord-block')).toHaveCount(0)
  // …and with the network back, the same button finds the chords
  await page.unroute(/lv_chordia/)
  await page.locator('[data-track="clip.show_chords"]').click()
  await expect(status).toHaveText('4 chords found. They are shown above the timeline.', { timeout: 180_000 })
  await expect(page.locator('.chord-lane .chord-block')).toHaveText(['C', 'G', 'Am', 'F'])
  // the aborted download itself is allowed its one console line; nothing else
  expect(problems.filter(p => !/net::ERR_FAILED|NS_ERROR|lv_chordia|Failed to load resource/i.test(p))).toEqual([])
})

test('a second clip\'s chords replace the first\'s, and a run they interrupt stays interrupted', async ({ page }) => {
  test.setTimeout(240_000)
  const problems = watchPageErrors(page)
  await emptySong(page)
  // clip A: C-G-Am-F
  await importClip(page, 'a-c-g-am-f.wav', wav(probeAudio(), 22050))
  const barA = page.locator('.clip-bar')
  await expect(barA).toBeVisible({ timeout: 15_000 })
  await barA.getByRole('button', { name: 'Show chords' }).click()
  const lane = page.locator('.chord-lane')
  await expect(lane.locator('.chord-block')).toHaveText(['C', 'G', 'Am', 'F'], { timeout: 180_000 })
  // importing B must not resurrect A's analysis; B's press answers with B's
  // own chords, and nothing flips the lane back to A's afterwards
  await importClip(page, 'b-am-f-c-g.wav', wav(sequenceAudio(PROBES_B), 22050))
  const barB = page.locator('.clip-bar')
  await expect(barB).toBeVisible({ timeout: 15_000 })
  await barB.getByRole('button', { name: 'Show chords' }).click()
  await expect(lane.locator('.chord-block')).toHaveText(['Am', 'F', 'C', 'G'], { timeout: 180_000 })
  await page.waitForTimeout(2_000) // a resurrected A would land and flip the lane
  await expect(lane.locator('.chord-block')).toHaveText(['Am', 'F', 'C', 'G'])

  // now press B while A is still running: A makes way, the lane ends with B's
  await page.locator('[data-track="clip.chords_hide"]').click()
  await expect(lane).toHaveCount(0)
  await page.locator('.lane .clip').first().click() // A, the first clip in the lane
  await page.locator('[data-track="clip.panel.clip"]').click()
  await page.locator('[data-track="clip.show_chords"]').click()
  await expect(lane.locator('.chord-progress')).toBeVisible({ timeout: 30_000 })
  const clips = page.locator('.lane .clip')
  await clips.nth(1).click() // B
  await page.locator('[data-track="clip.panel.clip"]').click()
  await page.locator('[data-track="clip.show_chords"]').click()
  await expect(lane.locator('.chord-block')).toHaveText(['Am', 'F', 'C', 'G'], { timeout: 180_000 })
  await page.waitForTimeout(1_000) // A's cancelled run must not speak after B's
  await expect(lane.locator('.chord-block')).toHaveText(['Am', 'F', 'C', 'G'])
  expect(problems, 'the two-clip flow logs no console or page errors').toEqual([])
})
