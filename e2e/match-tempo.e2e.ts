import { expect, openSongsPanel, openStudio, test } from './fixtures'

// "Match tempo": an imported song or loop sets the song's tempo, so the grid lines up with it. The
// tempo finder (its code, worker and analyzer) is fetched only when the button is pressed. Silence
// and noise get a plain message and leave the tempo alone; the half and double are offered.

const TEMPO_FINDER = /match-tempo|tempo-worker/
const RATE = 22050

function wav(samples: Float32Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24)
  b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

/** A kick on every beat, louder on the one, and a tick. */
function beats(bpm: number, seconds: number): Float32Array {
  const a = new Float32Array(Math.round(seconds * RATE))
  for (let b = 0; (b * 60) / bpm < seconds; b++) {
    const at = Math.round(((b * 60) / bpm) * RATE)
    for (let i = 0; i < 1000 && at + i < a.length; i++) a[at + i] += (b % 4 ? 0.5 : 0.9) * Math.sin((2 * Math.PI * 60 * i) / RATE) * Math.exp(-i / 200)
    for (let i = 0; i < 150 && at + i < a.length; i++) a[at + i] += 0.3 * Math.sin(i * 1.7) * Math.exp(-i / 30)
  }
  return a
}

function noise(seconds: number): Float32Array {
  let seed = 11
  return Float32Array.from({ length: seconds * RATE }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6)
}

test('Match tempo sets the song to a clip\'s tempo, offers half and double, and loads only when asked', async ({ page, context }) => {
  test.setTimeout(120_000)
  const fetched: string[] = []
  context.on('request', r => { if (TEMPO_FINDER.test(r.url())) fetched.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForLoadState('networkidle')
  expect(fetched, 'a fresh studio fetches nothing of the tempo finder').toEqual([])
  const bpm = () => page.evaluate(() => window.__tracksApp.project.bpm)
  const status = page.locator('[data-track="clip.match_tempo"] ~ [role=status]')
  const button = page.locator('[data-track="clip.match_tempo"]')
  const load = async (name: string, samples: Float32Array) => {
    await page.getByRole('button', { name: '+ Audio', exact: true }).click()
    await page.locator('.audio-editor input[type=file]').setInputFiles({ name, mimeType: 'audio/wav', buffer: wav(samples) })
    await expect(button).toHaveText('Match tempo')
  }
  expect(await bpm()).toBe(120)

  // silence and noise: a plain message, the tempo unchanged
  await load('quiet.wav', new Float32Array(RATE * 4))
  await button.click()
  await expect(status).toHaveText('This clip is silent, so it has no tempo. The song stays at 120 BPM.')
  await load('noise.wav', noise(12))
  await button.click()
  await expect(status).toHaveText('No steady beat found in this clip. The song stays at 120 BPM.', { timeout: 30_000 })
  expect(await bpm()).toBe(120)
  expect(fetched.some(u => /tempo-worker/.test(u)), 'the worker was fetched on the press').toBe(true)

  // a loop at 100 BPM: the song goes to 100, and the clip covers the same sound on the new grid
  await load('beat-100.wav', beats(100, 9.6))
  await button.click()
  await expect(status).toHaveText('The clip is at about 100 BPM, so the song is now at 100 BPM.', { timeout: 30_000 })
  expect(await bpm()).toBe(100)
  await expect(page.locator('.transport-bar .mini-dial output').first()).toHaveText('100')
  const clip = await page.evaluate(() => {
    const a = window.__tracksApp.project.tracks.filter(t => t.kind === 'audio').at(-1)!.clips[0]
    return { length: a.length, origBpm: a.audio!.origBpm }
  })
  expect(clip.length).toBeCloseTo(16, 2) // 9.6 s at 100 BPM = 16 beats = 4 bars
  expect(clip.origBpm).toBe(100)
  await expect(page.locator('[data-track="clip.tempo_half"]')).toHaveText('Half: 50 BPM')
  await page.locator('[data-track="clip.tempo_double"]').click()
  await expect(status).toHaveText('The song is now at 200 BPM.')
  expect(await bpm()).toBe(200)
  // one undo step back to the match
  await page.evaluate(() => window.__tracksApp.undo())
  expect(await bpm()).toBe(100)

  // a 75 BPM song reads double (the finder hears 150): the half puts it right
  await load('beat-75.wav', beats(75, 16))
  await button.click()
  await expect(status).toHaveText('The clip is at about 150 BPM, so the song is now at 150 BPM.', { timeout: 30_000 })
  await page.locator('[data-track="clip.tempo_half"]').click()
  await expect(status).toHaveText('The song is now at 75 BPM.')
  expect(await bpm()).toBe(75)
  const slow = await page.evaluate(() => window.__tracksApp.project.tracks.filter(t => t.kind === 'audio').at(-1)!.clips[0].length)
  expect(slow).toBeCloseTo(20, 2) // 16 s at 75 BPM = 20 beats
})
