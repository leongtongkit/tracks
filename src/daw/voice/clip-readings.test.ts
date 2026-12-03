// Vitest runs this file in Node.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import type { Syllable } from '../../vendor/chimera/types'
import { TeleTrack } from '../../show/tele'
import { defaultVoice, newTrack, TempoMap, type Clip, type TrackData } from '../project'
import { BEAT_PRESETS, readBeat } from './beat'
import { readingAt } from './clip-readings'
import { loadEngine, renderJobWith } from './engine'
import { planVoiceTrack, placedClip, VOICE_RATE, type VoicePart } from './plan'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

const map = new TempoMap(120, [])
const syllables = (text: string) => call<Syllable[]>('lyricsToSyllables', { text })
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12)
function voiceTrack(clip: Clip): TrackData {
  const t = newTrack('Voice', { kind: 'voice' })
  t.voice = { ...(t.voice ?? defaultVoice()), body: 'female' }
  t.clips = [clip]
  return t
}
function rendered(clip: Clip): { part: VoicePart; samples: Float32Array; tele: TeleTrack } {
  const parts = planVoiceTrack(voiceTrack(clip), map, syllables, syllables('la')[0])
  expect(parts).toHaveLength(1)
  const r = renderJobWith(parts[0].job)
  expect(r.tele).toBeInstanceOf(ArrayBuffer)
  return { part: parts[0], samples: r.samples, tele: TeleTrack.parse(new Uint8Array(r.tele!)) }
}
// the frame at a moment of the song, as the Head page reads it while the clip plays
const at = (x: ReturnType<typeof rendered>, sec: number) => readingAt([placedClip(x.part, 'id', x.samples.length / VOICE_RATE, map)], () => x.tele, sec, map)

describe('readings saved with each clip render', () => {
  it('a sung clip: one each 768 samples from its first sample, in the show telemetry layout, following its notes', () => {
    // 120 bpm: C4 from 0 to 1 s, G4 from 1 to 2 s
    const x = rendered({ id: 'sing', start: 0, length: 4, lyrics: 'ah ah', notes: [{ start: 0, dur: 2, pitch: 60, vel: 0.8 }, { start: 2, dur: 2, pitch: 67, vel: 0.8 }] })
    const { tele, samples } = x
    expect([tele.sampleRate, tele.hop, tele.nScope, tele.frames]).toEqual([VOICE_RATE, 768, 32, Math.floor(samples.length / 768) + 1])
    expect(tele.body.female).toBeCloseTo((x.part.job as { female: number }).female, 6)
    expect(tele.frameAt(0).outRms).toBe(0) // before any sound
    expect(at(x, 0.6)!.frame.f0).toBeGreaterThan(hz(60) * 0.97)
    expect(at(x, 0.6)!.frame.f0).toBeLessThan(hz(60) * 1.03)
    expect(at(x, 1.6)!.frame.f0).toBeGreaterThan(hz(67) * 0.97)
    expect(at(x, 1.6)!.frame.f0).toBeLessThan(hz(67) * 1.03)
    for (const s of [0.6, 1.6]) {
      const f = at(x, s)!.frame
      expect(f.voicing).toBeGreaterThan(0.5)
      expect(f.outRms).toBeGreaterThan(0)
      expect(Math.max(...f.glottalArea)).toBeGreaterThan(0)
      expect(f.phAreas.length + f.orAreas.length).toBe(f.pressureRms.length)
    }
    // the level in the readings is the level of the sound over the hop before each frame
    const i = Math.round(0.6 * VOICE_RATE / 768), frame = tele.frameAt(i * 768 / VOICE_RATE)
    let sum = 0
    for (let k = (i - 1) * 768; k < i * 768; k++) sum += samples[k] ** 2
    expect(frame.outRms).toBeGreaterThan(0.01)
    expect(frame.outRms / Math.sqrt(sum / 768)).toBeCloseTo(1, 5)
  }, 60_000)

  const loud = (x: ReturnType<typeof rendered>) => {
    expect(x.tele.frames).toBe(Math.floor(x.samples.length / 768) + 1)
    return Math.max(...Array.from({ length: x.tele.frames }, (_, i) => x.tele.frameAt(i * 768 / VOICE_RATE).outRms))
  }
  it('a spoken clip saves readings too', () => {
    expect(loud(rendered({ id: 'say', start: 0, length: 8, notes: [], speech: { text: 'Hello there.', rate: 1 } }))).toBeGreaterThan(0.001)
  }, 60_000)
  it('a played clip saves readings at its pitch', () => {
    const play = rendered({ id: 'play', start: 0, length: 4, play: true, notes: [{ start: 0, dur: 3, pitch: 57, vel: 0.8 }] })
    expect(loud(play)).toBeGreaterThan(0.001)
    expect(play.tele.frameAt(0.8).f0).toBeGreaterThan(hz(57) * 0.97)
    expect(play.tele.frameAt(0.8).f0).toBeLessThan(hz(57) * 1.03)
  }, 60_000)
  it('a beat clip saves readings; a creature clip has none', () => {
    const pre = BEAT_PRESETS[0]
    const beat = rendered({ id: 'beat', start: 0, length: 4, notes: [], beat: { steps: (readBeat(pre.text) as Extract<ReturnType<typeof readBeat>, { ok: true }>).steps, swing: pre.swing, mic: false, preset: pre.name } })
    expect(loud(beat)).toBeGreaterThan(0.001)
    const creature = planVoiceTrack(voiceTrack({ id: 'c', start: 0, length: 4, notes: [{ start: 0, dur: 1, pitch: 60, vel: 0.8 }], creature: { id: 'songbird', params: {} } }), map, syllables, syllables('la')[0])
    expect(renderJobWith(creature[0].job).tele).toBeUndefined()
  }, 60_000)
})

describe('the clip under the playhead', () => {
  const track = (seconds: number) => ({ durationSec: seconds, frameAt: (t: number) => ({ t }) }) as unknown as TeleTrack
  const clip = (id: string, start: number, offsetSec = 0): Clip => ({ id, start, length: 4, notes: [], audio: { sampleId: id, offsetSec, gain: 1, warp: 'off', origBpm: 120, fadeIn: 0, fadeOut: 0 } })
  const tracks: Record<string, TeleTrack> = { a: track(3), b: track(3) }
  const read = (sec: number, clips = [clip('a', 0), clip('b', 4)]) => readingAt(clips, id => tracks[id], sec, map) as unknown as { frame: { t: number }; track: TeleTrack } | null
  it('finds the frame at the right point of its sample, and nothing between clips', () => {
    expect(read(1)!.frame.t).toBeCloseTo(1)
    expect(read(1)!.track).toBe(tracks.a)
    expect(read(2.5)!.frame.t).toBeCloseTo(0.5) // beat 4 = 2 s
    expect(read(2.5)!.track).toBe(tracks.b)
    expect(read(5.5)).toBeNull() // after b's sample ends
    expect(read(-0.1)).toBeNull()
  })
  it('counts a clip whose sample starts before its first beat, and prefers the later clip where a tail overlaps', () => {
    expect(read(0.1, [clip('a', 0, 0.25)])!.frame.t).toBeCloseTo(0.35)
    const overlapped = read(2.2, [clip('a', 0), clip('b', 4)])!
    expect(overlapped.track).toBe(tracks.b)
    expect(read(1, [clip('a', 0), { ...clip('b', 4), audio: undefined }])!.track).toBe(tracks.a)
    expect(read(1, [clip('x', 0)])).toBeNull() // a clip without readings
  })
})
