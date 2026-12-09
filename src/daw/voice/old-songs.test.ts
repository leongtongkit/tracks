// Vitest runs this file in Node.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import type { Syllable } from '../../vendor/chimera/types'
import { defaultProject, migrateProject, newTrack, TempoMap, type Clip } from '../project'
import { BEAT_PRESETS, readBeat } from './beat'
import { loadEngine, renderJobWith } from './engine'
import { planVoiceTrack } from './plan'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

const syllables = (text: string) => call<Syllable[]>('lyricsToSyllables', { text })
const pre = BEAT_PRESETS[0]
const steps = (readBeat(pre.text) as Extract<ReturnType<typeof readBeat>, { ok: true }>).steps
// one clip of every kind a voice track can hold, as a song saved before the engine update has them
const clips: Clip[] = [
  { id: 'sing', start: 0, length: 4, lyrics: 'Twin-kle, twin-kle, lit-tle star', notes: [0, 1, 2, 3].map(i => ({ start: i, dur: 1, pitch: 60 + 2 * i, vel: 0.8 })) },
  { id: 'say', start: 4, length: 8, notes: [], speech: { text: 'Hello there.', rate: 1 } },
  { id: 'play', start: 12, length: 4, play: true, notes: [{ start: 0, dur: 3, pitch: 57, vel: 0.8 }] },
  { id: 'beat', start: 16, length: 4, notes: [], beat: { steps, swing: pre.swing, mic: false, preset: pre.name } },
  { id: 'bird', start: 20, length: 4, notes: [{ start: 0, dur: 1, pitch: 60, vel: 0.8 }], creature: { id: 'songbird', params: {} } },
]

describe('songs saved before the engine update', () => {
  it('open, and every voice clip in them still sings', () => {
    const song = defaultProject()
    const voice = newTrack('Voice', { kind: 'voice' })
    voice.clips = clips
    song.tracks.push(voice)
    const opened = migrateProject(JSON.parse(JSON.stringify(song)))
    const track = opened.tracks.find(t => t.voice)!
    const parts = planVoiceTrack(track, new TempoMap(opened.bpm, opened.tempoMap), syllables, syllables('la')[0])
    expect(parts.map(p => p.clipId).sort()).toEqual(clips.map(c => c.id).sort())
    for (const part of parts) {
      const { samples, message } = renderJobWith(part.job)
      expect(message).toBeUndefined()
      expect(samples.every(Number.isFinite)).toBe(true)
      const rms = Math.sqrt(samples.reduce((s, x) => s + x * x, 0) / samples.length)
      expect(rms, part.clipId).toBeGreaterThan(0.001)
    }
  }, 120_000)
})
