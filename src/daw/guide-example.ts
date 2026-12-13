// A guide's example song, written as a short description (examples/guides/<slug>.json) and
// expanded here into a full Tracks song the same way the starter templates are built, so the
// file stays small enough to read and edit by hand.

import { PRESETS } from '../patch/presets'
import { beatsPerBar, defaultProject, newId, newTrack, type KeySig, type Project, type TrackData } from './project'

/** One note: start beat, MIDI pitch, length in beats, velocity 0..1. */
export type ExampleNote = [number, number, number, number]

export interface ExampleTrack {
  name: string
  /** a synth or instrument preset, by the name the studio shows */
  preset?: string
  /** a drum track with this kit (notes use General MIDI drum pitches: 36 kick, 38 snare, 42 hat …) */
  kit?: '808' | '909'
  /** mixer volume 0..1 */
  volume?: number
  /** mixer pan -1..1 */
  pan?: number
  notes: ExampleNote[]
}

export interface ExampleSong {
  name: string
  bpm: number
  key: KeySig
  timeSig?: { num: number; den: number }
  bars: number
  tracks: ExampleTrack[]
}

/** Expand an example description into a song; throws with a plain reason when it is not a valid example. */
export function buildExample(spec: ExampleSong): Project {
  const p = defaultProject()
  if (!spec.name) throw new Error('example has no name')
  if (!(spec.bpm >= 40 && spec.bpm <= 240)) throw new Error(`bpm ${spec.bpm} is outside 40..240`)
  if (!(Number.isInteger(spec.bars) && spec.bars >= 1 && spec.bars <= 16)) throw new Error(`bars ${spec.bars} is not 1..16`)
  if (!spec.tracks?.length) throw new Error('example has no tracks')
  p.name = spec.name
  p.bpm = spec.bpm
  p.key = spec.key
  if (spec.timeSig) p.timeSig = spec.timeSig
  const len = spec.bars * beatsPerBar(p.timeSig)
  p.loop = { on: true, start: 0, end: len }
  p.tracks = spec.tracks.map((t): TrackData => {
    if (!t.notes?.length) throw new Error(`track "${t.name}" has no notes`)
    if (t.kit && t.preset) throw new Error(`track "${t.name}" has both a kit and a preset`)
    if (t.preset && !PRESETS.some(d => d.name === t.preset)) throw new Error(`track "${t.name}": no preset named "${t.preset}"`)
    const track = t.kit ? newTrack(t.name, { kind: 'drums' }) : newTrack(t.name, { preset: t.preset })
    if (t.kit) track.drums.kit = t.kit
    if (t.volume !== undefined) track.mixer.volume = t.volume
    if (t.pan !== undefined) track.mixer.pan = t.pan
    const notes = t.notes.map(([start, pitch, dur, vel]) => {
      if (!(start >= 0 && start < len && dur > 0 && start + dur <= len + 4)) throw new Error(`track "${t.name}": note at beat ${start} is outside the ${spec.bars} bars`)
      if (!(Number.isInteger(pitch) && pitch >= 0 && pitch <= 127 && vel > 0 && vel <= 1)) throw new Error(`track "${t.name}": note ${pitch}/${vel} at beat ${start} is not a valid pitch and velocity`)
      return { start, dur, pitch, vel }
    })
    track.clips = [{ id: newId(), start: 0, length: len, notes }]
    return track
  })
  return p
}
