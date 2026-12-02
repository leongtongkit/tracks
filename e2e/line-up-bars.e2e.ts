import { expect, openSongsPanel, openStudio, test } from './fixtures'
import { groove, GROOVE_RATE } from '../src/daw/tempo/test-groove'

// "Line up bars", offered once Match tempo has set the song to a clip's tempo: the Beat This! model
// finds the clip's downbeats, the clip moves so the first sits on a bar line, and the song takes the
// clip's beats to a bar. The bar finder (its worker, the model and the ONNX runtime) is fetched only
// when the button is pressed. Beats that all sound alike have no bars: a plain message, nothing moved.

const BAR_FINDER = /beat-worker|beat_this|ort-wasm/

function wav(samples: Float32Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(GROOVE_RATE, 24)
  b.writeUInt32LE(GROOVE_RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

/** The same kick on every beat: a steady tempo, but no bars. */
function kicks(bpm: number, seconds: number): Float32Array {
  const a = new Float32Array(Math.round(seconds * GROOVE_RATE))
  for (let b = 0; (b * 60) / bpm < seconds; b++) {
    const at = Math.round(((b * 60) / bpm) * GROOVE_RATE)
    for (let i = 0; i < 2000 && at + i < a.length; i++) a[at + i] += 0.7 * Math.sin((2 * Math.PI * 60 * i) / GROOVE_RATE) * Math.exp(-i / 200)
  }
  return a
}

test('Line up bars puts a clip\'s downbeats on the bar lines, sets the meter, and loads only when asked', async ({ page, context }) => {
  test.setTimeout(240_000)
  const fetched: string[] = []
  context.on('request', r => { if (BAR_FINDER.test(r.url())) fetched.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  const match = page.locator('[data-track="clip.match_tempo"]')
  const status = page.locator('[data-track="clip.match_tempo"] ~ [role=status]')
  const bars = page.locator('[data-track="clip.line_up_bars"]')
  const state = () => page.evaluate(() => {
    const app = window.__tracksApp
    const clip = app.project.tracks.filter(t => t.kind === 'audio').at(-1)!.clips[0]
    return { bpm: app.project.bpm, timeSig: { ...app.project.timeSig }, start: clip.start }
  })
  const load = async (name: string, samples: Float32Array, bpm: number) => {
    await page.getByRole('button', { name: '+ Audio', exact: true }).click()
    await page.locator('.audio-editor input[type=file]').setInputFiles({ name, mimeType: 'audio/wav', buffer: wav(samples) })
    await expect(match).toHaveText('Match tempo')
    await match.click()
    await expect(status).toHaveText(new RegExp(`(at about ${bpm} BPM|now at ${bpm} BPM)`), { timeout: 30_000 })
  }

  // a 4/4 groove at 100 BPM, its first downbeat 0.26 s in
  await load('groove-100.wav', groove(100, 12, 4), 100)
  await page.waitForLoadState('networkidle')
  expect(fetched, 'Match tempo fetches nothing of the bar finder').toEqual([])
  const before = await state()
  await bars.click()
  await expect(status).toHaveText(/^Bars lined up: the clip’s first downbeat is on bar \d+\.$/, { timeout: 60_000 })
  expect(fetched.some(u => /beat-worker/.test(u)) && fetched.some(u => /beat_this/.test(u)), 'the worker and the model were fetched on the press').toBe(true)
  const four = await state()
  expect(four.timeSig).toEqual({ num: 4, den: 4 })
  const down = four.start + 0.26 / (60 / 100) // the first downbeat, in beats
  expect(Math.abs(down - Math.round(down / 4) * 4)).toBeLessThan(0.04) // on a bar line, within 20 ms
  const bar = Math.round(down / 4) + 1
  await expect(status).toHaveText(`Bars lined up: the clip’s first downbeat is on bar ${bar}.`)
  // one undo step puts the clip back
  await page.evaluate(() => window.__tracksApp.undo())
  expect((await state()).start).toBeCloseTo(before.start, 6)
  await page.evaluate(() => window.__tracksApp.redo())

  // a groove the model hears in bars of 2 (its pattern repeats every 6 beats, its downbeat every 2):
  // a 4/4 song already holds them, so it stays in 4/4 and the downbeat lands on a bar line
  await load('twos-100.wav', groove(100, 12, 6), 100)
  await bars.click()
  await expect(status).toHaveText(/^Bars lined up: the clip’s first downbeat is on bar \d+\.$/, { timeout: 60_000 })
  const two = await state()
  expect(two.timeSig).toEqual({ num: 4, den: 4 })
  const d2 = two.start + 0.26 / (60 / 100)
  expect(Math.abs(d2 - Math.round(d2 / 4) * 4)).toBeLessThan(0.04)

  // a waltz groove at 96 BPM: the song goes to 3/4
  await load('waltz-96.wav', groove(96, 16, 3), 96)
  await bars.click()
  await expect(status).toHaveText(/^Bars lined up: the song is now in 3\/4, and the clip’s first downbeat is on bar \d+\.$/, { timeout: 60_000 })
  const three = await state()
  expect(three.timeSig).toEqual({ num: 3, den: 4 })
  const d3 = three.start + 0.26 / (60 / 96)
  expect(Math.abs(d3 - Math.round(d3 / 3) * 3)).toBeLessThan(0.04)

  // the same kick on every beat: a tempo, but no bars, so nothing moves
  await load('kicks-120.wav', kicks(120, 12), 120)
  const flat = await state()
  await bars.click()
  await expect(status).toHaveText('No bars found in this clip. Nothing moved.', { timeout: 60_000 })
  expect(await state()).toEqual(flat)
})
