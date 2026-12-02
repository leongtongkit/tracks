import { tk } from '../i18n/i18n'
import { buildPresetPatch, PRESETS } from '../patch/presets'
import { defaultPatch, type Patch } from '../patch/schema'
import { defaultEqBands, type DrumPatch, type EqBand, type MixerState, type TrackData, type TrackKind } from './project'

// One-tap sounds: one tap sets a track's instrument, its effect rack and its EQ, compressor and de-esser
// together, and a few knobs on top each move several of those settings at once. Every knob starts in the
// middle, where the sound is exactly as written below; turning it moves its settings down or up from there.
// Synth sounds start from a factory preset. Volume, pan, sends, routing and the gate stay as they were.

export type SoundCategory = 'drums' | 'bass' | 'keys' | 'pad' | 'lead' | 'vocal'

export const CATEGORY_LABEL: Record<SoundCategory, string> = {
  drums: tk('Drums'), bass: tk('Bass'), keys: tk('Keyboards'), pad: tk('Pad'), lead: tk('Lead'), vocal: tk('Vocal'),
}

/** The kinds of sound each kind of track can take; none for the others. */
export function categoriesFor(kind: TrackKind): SoundCategory[] {
  if (kind === 'synth') return ['bass', 'keys', 'pad', 'lead']
  if (kind === 'drums') return ['drums']
  if (kind === 'audio' || kind === 'voice') return ['vocal']
  return []
}

/** One setting a knob moves: at the knob's middle it is the sound's own value; the ends add or take `span`
 *  (or multiply or divide by it, for `log`), kept within min..max. */
interface Target { path: string; span: number; min: number; max: number; log?: true }
export interface SoundKnob { id: string; label: string; targets: Target[] }

const log = true as const
const SYNTH_KNOBS: SoundKnob[] = [
  { id: 'tone', label: tk('Tone'), targets: [{ path: 'patch.filter.cutoff', span: 4, min: 40, max: 18000, log }] },
  { id: 'bite', label: tk('Bite'), targets: [
    { path: 'patch.filter.resonance', span: 3, min: 0.3, max: 20, log },
    { path: 'patch.filter.envAmount', span: 0.3, min: -1, max: 1 },
  ] },
  { id: 'attack', label: tk('Attack'), targets: [{ path: 'patch.env.amp.a', span: 20, min: 0.001, max: 3, log }] },
  { id: 'release', label: tk('Release'), targets: [{ path: 'patch.env.amp.r', span: 5, min: 0.01, max: 8, log }] },
  { id: 'drive', label: tk('Drive'), targets: [
    { path: 'patch.fx.distortion.mix', span: 0.5, min: 0, max: 1 },
    { path: 'patch.fx.distortion.drive', span: 0.3, min: 0, max: 1 },
  ] },
  { id: 'width', label: tk('Width'), targets: [{ path: 'patch.fx.chorus.mix', span: 0.4, min: 0, max: 1 }] },
  { id: 'space', label: tk('Space'), targets: [{ path: 'patch.fx.reverb.mix', span: 0.3, min: 0, max: 0.8 }] },
  { id: 'echo', label: tk('Echo'), targets: [{ path: 'patch.fx.delay.mix', span: 0.3, min: 0, max: 0.7 }] },
]
const DRUM_KNOBS: SoundKnob[] = [
  { id: 'punch', label: tk('Punch'), targets: [
    { path: 'mixer.comp.threshold', span: -10, min: -40, max: 0 },
    { path: 'mixer.comp.ratio', span: 2, min: 1, max: 12, log },
  ] },
  { id: 'low_end', label: tk('Low end'), targets: [{ path: 'mixer.eq.0.gain', span: 6, min: -18, max: 18 }] },
  { id: 'kick_pitch', label: tk('Kick pitch'), targets: [{ path: 'drums.drums.kick.tune', span: 5, min: -12, max: 12 }] },
  { id: 'kick_length', label: tk('Kick length'), targets: [{ path: 'drums.drums.kick.decay', span: 2.5, min: 0.2, max: 3, log }] },
  { id: 'snap', label: tk('Snap'), targets: [
    { path: 'mixer.eq.2.gain', span: 6, min: -18, max: 18 },
    { path: 'drums.drums.snare.decay', span: 0.7, min: 0.2, max: 3, log },
  ] },
  { id: 'grit', label: tk('Grit'), targets: [
    { path: 'patch.fx.distortion.mix', span: 0.4, min: 0, max: 1 },
    { path: 'patch.fx.distortion.drive', span: 0.3, min: 0, max: 1 },
  ] },
  { id: 'room', label: tk('Room'), targets: [{ path: 'patch.fx.reverb.mix', span: 0.25, min: 0, max: 0.6 }] },
]
const VOCAL_KNOBS: SoundKnob[] = [
  { id: 'warmth', label: tk('Warmth'), targets: [{ path: 'mixer.eq.0.gain', span: 5, min: -18, max: 18 }] },
  { id: 'clarity', label: tk('Clarity'), targets: [{ path: 'mixer.eq.1.gain', span: 5, min: -18, max: 18 }] },
  { id: 'air', label: tk('Air'), targets: [{ path: 'mixer.eq.2.gain', span: 5, min: -18, max: 18 }] },
  { id: 'squash', label: tk('Squash'), targets: [
    { path: 'mixer.comp.threshold', span: -10, min: -60, max: 0 },
    { path: 'mixer.comp.makeup', span: 1.4, min: 0.25, max: 4, log },
  ] },
  { id: 'de_ess', label: tk('De-ess'), targets: [{ path: 'mixer.deEss.amount', span: 0.4, min: 0, max: 1 }] },
  { id: 'space', label: tk('Space'), targets: [{ path: 'patch.fx.reverb.mix', span: 0.25, min: 0, max: 0.7 }] },
  { id: 'echo', label: tk('Echo'), targets: [{ path: 'patch.fx.delay.mix', span: 0.2, min: 0, max: 0.6 }] },
]

export function knobsFor(category: SoundCategory): SoundKnob[] {
  return category === 'drums' ? DRUM_KNOBS : category === 'vocal' ? VOCAL_KNOBS : SYNTH_KNOBS
}

type FxPart = { [K in Exclude<keyof Patch['fx'], 'order'>]?: Partial<Patch['fx'][K]> }

export interface SoundDef {
  id: string // a fixed word: also the usage id instrument.sound.<id>
  name: string
  category: SoundCategory
  note: string // what the sound is for
  synth?: string // the factory synth preset a synth sound starts from
  gain?: number // the synth's own Volume (0..1), so the sounds come out at a like level (factory presets: 0.8)
  kit?: DrumPatch['kit']
  drums?: DrumPatch['drums']
  fx?: FxPart
  eq?: EqBand[] // replaces the EQ
  comp?: Partial<MixerState['comp']>
  deEss?: Partial<MixerState['deEss']>
}

const on = true
const band = (type: EqBand['type'], freq: number, gain: number, q = 0.7): EqBand => ({ type, freq, gain, q, on })

export const SOUNDS: SoundDef[] = [
  // ---------- drums: the knobs reach the kick and snare, so each kit names them ----------
  {
    id: 'tight_808_kick', name: tk('Tight 808 kick'), category: 'drums',
    note: tk("A short, deep 808 kick that leaves room for the bass, held firm by a quick compressor. For trap and hip-hop beats."),
    kit: '808', drums: { kick: { tune: -2, decay: 0.55, level: 0.75 }, snare: { decay: 0.9 } },
    eq: [band('lowshelf', 80, 1), band('peaking', 400, -2, 1), band('highshelf', 8000, 2)],
    comp: { on, threshold: -16, ratio: 4, attack: 0.012, release: 0.12, makeup: 0.58 },
  },
  {
    id: 'punchy_909', name: tk('Punchy 909'), category: 'drums',
    note: tk('Bright 909 drums with extra snap and a touch of grit. For house and techno.'),
    kit: '909', drums: { kick: { tune: 0, decay: 0.8 }, snare: { decay: 0.8 } },
    eq: [band('lowshelf', 100, 1), band('peaking', 1000, 0, 0.9), band('highshelf', 7000, 3)],
    comp: { on, threshold: -14, ratio: 3.5, attack: 0.02, release: 0.15, makeup: 0.55 },
    fx: { distortion: { on, drive: 0.2, tone: 0.55, mix: 0.2 } },
  },
  {
    id: 'dusty_lofi_beat', name: tk('Dusty lo-fi beat'), category: 'drums',
    note: tk('Soft, crunchy drums with the top rolled off and a small room. For lo-fi and chill beats.'),
    kit: '808', drums: { kick: { tune: 1, decay: 0.7 }, snare: { decay: 1.1 }, hatc: { level: 0.7 } },
    eq: [band('lowshelf', 120, 2), band('peaking', 900, 0, 0.9), band('highshelf', 6000, -6)],
    comp: { on, threshold: -18, ratio: 3, attack: 0.015, release: 0.2, makeup: 0.85 },
    fx: { bitcrusher: { on, bits: 10, downsample: 3, mix: 0.5 }, reverb: { on, size: 0.8, decay: 0.4, mix: 0.12 } },
  },
  // ---------- bass ----------
  {
    id: 'deep_sub_bass', name: tk('Deep sub bass'), category: 'bass', synth: 'Sub Sine', gain: 0.4,
    note: tk('A clean, round sub that sits under the kick; a little drive lets phone speakers hear it.'),
    fx: { distortion: { on, drive: 0.15, tone: 0.4, mix: 0.15 } },
    comp: { on, threshold: -14, ratio: 3, attack: 0.02, release: 0.2, makeup: 1.1 },
  },
  {
    id: 'gritty_saw_bass', name: tk('Gritty saw bass'), category: 'bass', synth: 'Fat Saw', gain: 0.3,
    note: tk('A thick, growling bass for EDM and rock-leaning songs.'),
    eq: [band('lowshelf', 100, 2), band('peaking', 800, -2, 0.9), band('highshelf', 6000, 0)],
    comp: { on, threshold: -16, ratio: 3, attack: 0.01, release: 0.15, makeup: 1.1 },
  },
  {
    id: 'acid_squelch', name: tk('Acid squelch'), category: 'bass', synth: 'Acid Line', gain: 0.55,
    note: tk('The squelchy 303-style line of acid house; turn Bite up for more squelch.'),
  },
  // ---------- keys ----------
  {
    id: 'warm_electric_piano', name: tk('Warm electric piano'), category: 'keys', synth: 'EP Glow',
    note: tk('A soft electric piano with a gentle wobble, for chords in pop, soul and lo-fi.'),
    fx: { chorus: { on, rate: 0.6, depth: 0.5, mix: 0.35 }, reverb: { on, size: 1.6, decay: 0.5, mix: 0.2 } },
    eq: [band('lowshelf', 130, 0), band('peaking', 1000, 0, 0.9), band('highshelf', 6000, -1)],
  },
  {
    id: 'bright_house_keys', name: tk('Bright house keys'), category: 'keys', synth: 'House Piano',
    note: tk('Bright piano chords that cut through a dance mix.'),
    fx: { reverb: { on, size: 1.2, decay: 0.4, mix: 0.15 } },
    comp: { on, threshold: -14, ratio: 2.5, attack: 0.01, release: 0.2, makeup: 1.1 },
  },
  // ---------- pads ----------
  {
    id: 'lush_pad', name: tk('Lush pad'), category: 'pad', synth: 'Warm Pad', gain: 1,
    note: tk('A wide, soft bed of sound to hold chords under a song.'),
    fx: { chorus: { on, rate: 0.5, depth: 0.6, mix: 0.4 }, reverb: { on, size: 2.8, decay: 0.6, mix: 0.35 } },
    eq: [band('lowshelf', 200, -2), band('peaking', 1000, 0, 0.9), band('highshelf', 6000, 0)],
    comp: { on, threshold: -30, ratio: 2, attack: 0.03, release: 0.3, makeup: 1.25 },
  },
  {
    id: 'dark_drift_pad', name: tk('Dark drift pad'), category: 'pad', synth: 'Dark Drift', gain: 1,
    note: tk('A slow, dark, moving pad for intros and ambient, film-like parts.'),
    fx: { reverb: { on, size: 3, decay: 0.6, mix: 0.3 }, delay: { on, time: 0.5, feedback: 0.35, mix: 0.15 } },
    comp: { on, threshold: -30, ratio: 2, attack: 0.03, release: 0.3, makeup: 0.95 },
  },
  // ---------- leads ----------
  {
    id: 'bright_lead', name: tk('Bright lead'), category: 'lead', synth: 'Retro Solo', gain: 1,
    note: tk('A clear synth lead that carries a melody, with a short echo.'),
    fx: { delay: { on, time: 0.375, feedback: 0.3, mix: 0.2 }, reverb: { on, size: 1.4, decay: 0.45, mix: 0.12 } },
  },
  {
    id: 'soft_pluck', name: tk('Soft pluck'), category: 'lead', synth: 'Pop Pluck', gain: 1,
    note: tk('Short, bright plucks for catchy riffs and arpeggios.'),
    comp: { on, threshold: -26, ratio: 3, attack: 0.004, release: 0.12, makeup: 2.5 },
    fx: { delay: { on, time: 0.25, feedback: 0.25, mix: 0.15 }, reverb: { on, size: 1.5, decay: 0.5, mix: 0.2 } },
  },
  // ---------- vocals: recorded audio and the singing voice ----------
  {
    id: 'warm_vocal', name: tk('Warm vocal'), category: 'vocal',
    note: tk('A full, close vocal: rumble cut, a gentle squeeze, softer s sounds and a little room.'),
    eq: [band('lowshelf', 220, 2), band('peaking', 3000, 1.5, 1), band('highshelf', 10000, 1.5), band('highpass', 90, 0)],
    comp: { on, threshold: -20, ratio: 3, attack: 0.01, release: 0.15, makeup: 1.4 },
    deEss: { on, amount: 0.4, freq: 6500 },
    fx: { reverb: { on, size: 1.4, decay: 0.45, mix: 0.15 } },
  },
  {
    id: 'bright_pop_vocal', name: tk('Bright pop vocal'), category: 'vocal',
    note: tk('A clear, up-front vocal that sits on top of a busy mix, with a short echo.'),
    eq: [band('lowshelf', 200, -1), band('peaking', 3500, 3, 1), band('highshelf', 11000, 4), band('highpass', 110, 0)],
    comp: { on, threshold: -24, ratio: 4, attack: 0.008, release: 0.12, makeup: 1.6 },
    deEss: { on, amount: 0.55, freq: 7000 },
    fx: { delay: { on, time: 0.25, feedback: 0.25, mix: 0.12 }, reverb: { on, size: 1.2, decay: 0.4, mix: 0.12 } },
  },
  {
    id: 'telephone_voice', name: tk('Telephone voice'), category: 'vocal',
    note: tk('A thin, crunchy voice as if through a phone or an old radio, for intros and effects.'),
    eq: [band('lowshelf', 300, 0), band('peaking', 1500, 4, 1.2), band('highshelf', 5000, 0), band('highpass', 450, 0), band('lowpass', 3400, 0)],
    comp: { on, threshold: -22, ratio: 4, attack: 0.01, release: 0.15, makeup: 1.3 },
    fx: { distortion: { on, drive: 0.35, tone: 0.6, mix: 0.3 } },
  },
]

export function soundById(id: string): SoundDef | undefined {
  return SOUNDS.find(s => s.id === id)
}

/** What a sound gives a track: the whole patch, drum settings and mixer strip, and what to remember. */
export interface BuiltSound {
  patch: Patch
  drums: DrumPatch
  mixer: MixerState
  sound: { id: string; knobs: number[] }
}
type Parts = Omit<BuiltSound, 'sound'>

function read(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((x, k) => (x !== null && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), o)
}
function write(o: unknown, path: string, value: unknown): boolean {
  const keys = path.split('.')
  const last = keys.pop()!
  const parent = read(o, keys.join('.'))
  if (parent === null || typeof parent !== 'object' || typeof (parent as Record<string, unknown>)[last] !== typeof value) return false
  ;(parent as Record<string, unknown>)[last] = value
  return true
}

function base(track: TrackData, def: SoundDef): Parts | string {
  let patch: Patch
  if (track.kind === 'synth') {
    const from = PRESETS.find(p => p.name === def.synth)
    if (!from) return `no synth preset ${String(def.synth)}`
    patch = buildPresetPatch(from)
    if (def.gain !== undefined) {
      if (!(def.gain >= 0 && def.gain <= 1)) return 'no setting master.gain'
      patch.master.gain = def.gain
    }
  } else {
    if (def.synth || def.gain !== undefined) return 'a synth sound on another kind of track'
    patch = structuredClone(track.patch)
    patch.fx = defaultPatch().fx
  }
  for (const [id, part] of Object.entries(def.fx ?? {})) {
    const fx = (patch.fx as unknown as Record<string, object>)[id]
    if (id === 'order' || !fx) return `no effect ${id}`
    for (const [k, v] of Object.entries(part as object)) {
      if (typeof (fx as Record<string, unknown>)[k] !== typeof v) return `no setting ${id}.${k}`
    }
    Object.assign(fx, part)
  }
  // an effect that is off has no mix, so a knob that raises the mix also switches it on (see switches())
  for (const [id, fx] of Object.entries(patch.fx)) if (id !== 'order' && !(fx as { on: boolean }).on) (fx as { mix: number }).mix = 0
  patch.name = def.name
  const m = track.mixer
  const mixer: MixerState = {
    ...structuredClone(m),
    eq: structuredClone(def.eq ?? defaultEqBands()),
    comp: { on: false, threshold: -18, ratio: 3, attack: 0.01, release: 0.18, makeup: 1, ...def.comp },
    deEss: { on: false, amount: 0, freq: 6500, ...def.deEss },
  }
  const drums: DrumPatch = track.kind === 'drums'
    ? { kit: def.kit ?? track.drums.kit, level: track.drums.level, drums: structuredClone(def.drums ?? {}) }
    : structuredClone(track.drums)
  return { patch, drums, mixer }
}

function knobValue(from: Parts, t: Target, v: number): number {
  const b = read(from, t.path) as number
  const x = 2 * v - 1
  return Math.min(t.max, Math.max(t.min, t.log ? b * Math.pow(t.span, x) : b + t.span * x))
}

/** The on switches that follow a knob: an effect is on while its mix is above 0, the de-esser while its amount is. */
function switches(knob: SoundKnob): [string, string][] {
  return knob.targets.flatMap((t): [string, string][] => {
    const fx = /^patch\.fx\.(\w+)\.mix$/.exec(t.path)
    if (fx) return [[`patch.fx.${fx[1]}.on`, t.path]]
    if (t.path === 'mixer.deEss.amount') return [['mixer.deEss.on', t.path]]
    return []
  })
}

/** Build a sound for a track without touching the track: a plain reason when the sound cannot be used. */
export function buildSound(track: TrackData, def: SoundDef | undefined, knobs?: readonly number[]): BuiltSound | string {
  if (!def) return 'no such sound'
  if (!categoriesFor(track.kind).includes(def.category)) return `a ${def.category} sound on a ${track.kind} track`
  const set = knobsFor(def.category)
  const pos = knobs ? [...knobs] : set.map(() => 0.5)
  if (pos.length !== set.length || pos.some(v => !Number.isFinite(v) || v < 0 || v > 1)) return 'bad knob positions'
  const from = base(track, def)
  if (typeof from === 'string') return from
  const out = structuredClone(from)
  for (const [i, knob] of set.entries()) {
    for (const t of knob.targets) {
      if (typeof read(from, t.path) !== 'number' || !write(out, t.path, knobValue(from, t, pos[i]))) return `no setting ${t.path}`
    }
    for (const [sw, by] of switches(knob)) if (!write(out, sw, (read(out, by) as number) > 0.001)) return `no switch ${sw}`
  }
  return { ...out, sound: { id: def.id, knobs: pos } }
}

/** The settings one knob writes, with their new values, for a sound already on the track. */
export function knobWrites(built: BuiltSound, category: SoundCategory, index: number): [string, number | boolean][] {
  const knob = knobsFor(category)[index]
  if (!knob) return []
  const paths = [...knob.targets.map(t => t.path), ...switches(knob).map(([sw]) => sw)]
  return paths.map(p => [p, read(built, p) as number | boolean])
}

/** The sound on a track, if it is still the one loaded (a synth preset picked since replaces it). */
export function currentSound(track: TrackData, shownName: (def: SoundDef) => string): SoundDef | undefined {
  const def = track.sound ? soundById(track.sound.id) : undefined
  if (!def || track.sound!.knobs.length !== knobsFor(def.category).length) return undefined
  if (track.kind === 'synth' && track.patch.name !== def.name && track.patch.name !== shownName(def)) return undefined
  return def
}
