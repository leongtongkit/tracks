import { expect, openSongsPanel, openStudio, test } from './fixtures'
import { MELODY, testMelody } from '../src/daw/pitch/test-melody'

// "Turn into notes": an imported audio clip becomes a note clip on a new instrument track. The
// note finder (its code, Spotify's Basic Pitch model and the ONNX runtime) is fetched only when
// the button is pressed, never with the studio. A silent clip gets a plain message and no track.

const NOTE_FINDER = /pitch-worker|to-notes|nmp-[^/]*\.onnx|ort-wasm/

function wav(samples: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  return b
}

test('an audio clip turns into notes, and the note finder loads only when asked', async ({ page, context }) => {
  test.setTimeout(150_000)
  const fetched: string[] = []
  context.on('request', r => { if (NOTE_FINDER.test(r.url())) fetched.push(r.url()) })
  await openStudio(page)
  const songs = await openSongsPanel(page)
  await songs.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForLoadState('networkidle')
  expect(fetched, 'a fresh studio fetches nothing of the note finder').toEqual([])

  // a silent clip: plain message, no new track, and nothing fetched
  await page.getByRole('button', { name: '+ Audio', exact: true }).click()
  await page.locator('.audio-editor input[type=file]').setInputFiles({ name: 'quiet.wav', mimeType: 'audio/wav', buffer: wav(new Float32Array(22050), 22050) })
  const button = page.locator('[data-track="clip.to_notes"]')
  await expect(button).toHaveText('Turn into notes')
  const tracksBefore = await page.evaluate(() => window.__tracksApp.project.tracks.length)
  await button.click()
  await expect(page.locator('[data-track="clip.to_notes"] ~ [role=status]')).toHaveText('This clip is silent, so it has no notes.')
  expect(await page.evaluate(() => window.__tracksApp.project.tracks.length)).toBe(tracksBefore)
  expect(fetched.filter(u => !/to-notes/.test(u)), 'a silent clip loads neither the model, the runtime nor the worker').toEqual([])

  // a played melody: C E G C G E
  await page.getByRole('button', { name: '+ Audio', exact: true }).click()
  await page.locator('.audio-editor input[type=file]').setInputFiles({ name: 'melody.wav', mimeType: 'audio/wav', buffer: wav(testMelody(), 22050) })
  await expect(button).toHaveText('Turn into notes')
  await button.click()
  // the panel moves to the new note track, so the outcome comes as a toast
  await expect(page.locator('.toast').filter({ hasText: /notes found\. They are on the new track “melody notes”\./ })).toBeVisible({ timeout: 90_000 })
  expect(fetched.some(u => /nmp-[^/]*\.onnx/.test(u)), 'the model was fetched on the press').toBe(true)
  expect(fetched.some(u => /ort-wasm[^/]*\.wasm/.test(u)), 'the runtime was fetched on the press').toBe(true)

  const made = await page.evaluate(() => {
    const app = window.__tracksApp
    const t = app.project.tracks[app.project.tracks.length - 1]
    const audio = app.project.tracks.filter(x => x.kind === 'audio')
    const src = audio[audio.length - 1].clips[0] // the melody: the newest audio track
    return { name: t.name, kind: t.kind, armed: app.armedTrackId === t.id, start: t.clips[0].start, srcStart: src.start, length: t.clips[0].length, srcLength: src.length, notes: t.clips[0].notes, bpm: app.project.bpm }
  })
  expect(made.kind).toBe('synth')
  expect(made.armed).toBe(true)
  expect(made.start).toBe(made.srcStart)
  expect(made.length).toBe(made.srcLength)
  // the six melody notes, in order (the model may add a faint harmonic, as Spotify's own code does)
  const main = made.notes.filter(n => n.vel > 0.5).map(n => n.pitch)
  expect(main).toEqual(MELODY)
  // the first note starts where it is heard: 0.3 s into the clip, in beats
  const beat = 60 / made.bpm
  expect(Math.abs(made.notes[0].start * beat - 0.3)).toBeLessThan(0.03)

  await expect(page.locator(`.lane .clip`).last()).toBeVisible()
})
