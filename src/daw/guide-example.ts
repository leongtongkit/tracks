// A guide's example song, written as a short description (examples/guides/<slug>.json) and
// expanded here into a full Tracks song the same way the starter templates are built, so the
// file stays small enough to read and edit by hand.

import { PRESETS } from '../patch/presets'
import { AUTO_TARGETS } from './automation-targets'
import { MAX_EQ_BANDS, beatsPerBar, defaultProject, newId, newTrack, type EqBand, type KeySig, type MixerState, type Project, type TempoEvent, type TrackData, type AutoTarget } from './project'

/** One note: start beat, MIDI pitch, length in beats, velocity 0..1. */
export type ExampleNote = [number, number, number, number]

export interface ExampleTrack {
  name: string
  /** a synth or instrument preset, by the name the studio shows */
  preset?: string
  /** a drum track with this kit (notes use General MIDI drum pitches: 36 kick, 38 snare, 42 hat …) */
  kit?: '808' | '909'
  /** a SoundFont track with no bank loaded: Tracks ships no .sf2, so the reader loads one of their own (it plays silent until then) */
  soundfont?: true
  /** mixer volume 0..1 */
  volume?: number
  /** mixer pan -1..1 */
  pan?: number
  /** the mixer EQ, replacing the default three bands (gain only counts on shelf and peaking bands) */
  eq?: Omit<EqBand, 'on'>[]
  /** turn the channel compressor on with these settings (threshold dB, ratio, attack/release s, makeup gain) */
  comp?: Omit<MixerState['comp'], 'on'>
  /** turn the noise gate on (threshold 0..0.3 of full level, floor gain 0..1) */
  gate?: Omit<MixerState['gate'], 'on'>
  /** turn the de-esser on (amount 0..1, freq Hz) */
  deEss?: Omit<MixerState['deEss'], 'on'>
  /** reverb send 0..1 */
  reverb?: number
  /** delay send 0..1 */
  delay?: number
  /** sidechain: dip this track by amount 0..1 whenever the named track plays */
  duck?: { by: string; amount: number }
  /** automation lanes: target (volume, pan, sendA = Reverb send, sendB = Delay send, eqLow/eqMid/eqHigh) to [beat, value] points inside that target's range */
  auto?: Partial<Record<AutoTarget, [number, number][]>>
  notes: ExampleNote[]
}

export interface ExampleSong {
  name: string
  bpm: number
  key: KeySig
  timeSig?: { num: number; den: number }
  /** tempo changes after beat 0, as the ruler's tempo flags make them (beat 0 is bpm) */
  tempoMap?: TempoEvent[]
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
  for (const ev of spec.tempoMap ?? []) {
    if (!(ev.beat > 0 && ev.beat < len)) throw new Error(`tempo change at beat ${ev.beat} is not inside the example`)
    if (!(Number.isInteger(ev.bpm) && ev.bpm >= 20 && ev.bpm <= 240)) throw new Error(`tempo change bpm ${ev.bpm} is not a whole number 20..240`)
  }
  p.tempoMap = [...(spec.tempoMap ?? [])].sort((a, b) => a.beat - b.beat)
  p.tracks = spec.tracks.map((t): TrackData => {
    if (!t.notes?.length) throw new Error(`track "${t.name}" has no notes`)
    if ([t.kit, t.preset, t.soundfont].filter(Boolean).length > 1) throw new Error(`track "${t.name}" can be a kit, a preset or a SoundFont, not more than one`)
    if (t.preset && !PRESETS.some(d => d.name === t.preset)) throw new Error(`track "${t.name}": no preset named "${t.preset}"`)
    const track = t.kit ? newTrack(t.name, { kind: 'drums' }) : t.soundfont ? newTrack(t.name, { kind: 'soundfont' }) : newTrack(t.name, { preset: t.preset })
    if (t.kit) track.drums.kit = t.kit
    if (t.volume !== undefined) track.mixer.volume = t.volume
    if (t.pan !== undefined) track.mixer.pan = t.pan
    if (t.eq) track.mixer.eq = exampleEq(t.name, t.eq)
    const m = track.mixer
    if (t.comp) m.comp = { on: true, ...within(t.name, 'comp', t.comp, { threshold: [-60, 0], ratio: [1, 20], attack: [0.001, 0.3], release: [0.02, 1], makeup: [0.25, 4] }) }
    if (t.gate) m.gate = { on: true, ...within(t.name, 'gate', t.gate, { threshold: [0, 0.3], floor: [0, 1] }) }
    if (t.deEss) m.deEss = { on: true, ...within(t.name, 'deEss', t.deEss, { amount: [0, 1], freq: [2000, 12000] }) }
    if (t.reverb !== undefined) m.sendA = within(t.name, 'send', { reverb: t.reverb }, { reverb: [0, 1] }).reverb
    if (t.delay !== undefined) m.sendB = within(t.name, 'send', { delay: t.delay }, { delay: [0, 1] }).delay
    const notes = t.notes.map(([start, pitch, dur, vel]) => {
      if (!(start >= 0 && start < len && dur > 0 && start + dur <= len + 4)) throw new Error(`track "${t.name}": note at beat ${start} is outside the ${spec.bars} bars`)
      if (!(Number.isInteger(pitch) && pitch >= 0 && pitch <= 127 && vel > 0 && vel <= 1)) throw new Error(`track "${t.name}": note ${pitch}/${vel} at beat ${start} is not a valid pitch and velocity`)
      return { start, dur, pitch, vel }
    })
    track.clips = [{ id: newId(), start: 0, length: len, notes }]
    for (const [key, points] of Object.entries(t.auto ?? {}) as [AutoTarget, [number, number][]][]) {
      const meta = AUTO_TARGETS.find(m => m.key === key)
      if (!meta) throw new Error(`track "${t.name}": auto.${key} is not an automation target`)
      if (!Array.isArray(points) || points.length < 2) throw new Error(`track "${t.name}": auto.${key} needs at least 2 points`)
      track.auto[key] = points.map(([beat, value]) => {
        if (!(beat >= 0 && beat <= len && value >= meta.min && value <= meta.max)) throw new Error(`track "${t.name}": auto.${key} point ${beat}/${value} must be inside the ${spec.bars} bars and ${meta.min}..${meta.max}`)
        return { beat, value }
      }).sort((a, b) => a.beat - b.beat)
    }
    return track
  })
  spec.tracks.forEach((t, i) => {
    if (!t.duck) return
    const source = p.tracks[spec.tracks.findIndex(o => o.name === t.duck!.by)]
    if (!source || source === p.tracks[i]) throw new Error(`track "${t.name}": duck needs another track's name, not "${t.duck.by}"`)
    p.tracks[i].mixer.duck = { source: source.id, amount: within(t.name, 'duck', { amount: t.duck.amount }, { amount: [0, 1] }).amount }
  })
  return p
}

const EQ_TYPES: EqBand['type'][] = ['lowshelf', 'peaking', 'highshelf', 'lowpass', 'highpass']

function exampleEq(track: string, bands: Omit<EqBand, 'on'>[]): EqBand[] {
  if (!(bands.length >= 1 && bands.length <= MAX_EQ_BANDS)) throw new Error(`track "${track}": the EQ needs 1..${MAX_EQ_BANDS} bands`)
  return bands.map(b => {
    const ok = EQ_TYPES.includes(b.type) && b.freq >= 20 && b.freq <= 20000 && b.gain >= -18 && b.gain <= 18 && b.q >= 0.1 && b.q <= 18
    if (!ok) throw new Error(`track "${track}": EQ band ${JSON.stringify(b)} needs a type, freq 20..20000, gain -18..18 and q 0.1..18`)
    return { type: b.type, freq: b.freq, gain: b.gain, q: b.q, on: true }
  })
}

/** every listed setting present and inside the studio's range, else a plain refusal */
function within<T extends Record<string, number>>(track: string, what: string, v: T, ranges: Record<keyof T, [number, number]>): T {
  for (const [k, [lo, hi]] of Object.entries(ranges) as [string, [number, number]][]) {
    const x = v[k]
    if (!(typeof x === 'number' && x >= lo && x <= hi)) throw new Error(`track "${track}": ${what}.${k} must be ${lo}..${hi}, not ${x}`)
  }
  return Object.fromEntries(Object.keys(ranges).map(k => [k, v[k]])) as T
}
