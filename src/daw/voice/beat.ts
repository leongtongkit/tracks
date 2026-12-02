// CHIMERA's beatbox, as its engine has it (phonetics/beatbox.rs at 9ce7771): the ten sounds, the
// seven presets and the beat written as text. Loaded with the beatbox panel.

import { tk } from '../../i18n/i18n'
import { BEAT_IDS, MAX_BEAT_STEPS, type BeatId, type BeatStep } from './beat-format'

export interface BeatSound { id: BeatId; name: string; role: 'kick' | 'hat' | 'snare' | 'perc' | 'bass'; air: string; hint: string }

// names and hints as the engine's catalogue gives them (the UI translates them); `air` is the site's
// airstream label (BeatboxPanel.tsx AIR)
export const BEAT_SOUNDS: readonly BeatSound[] = [
  { id: 'B', name: tk('Kick'), role: 'kick', air: tk('Larynx piston'), hint: tk('Lips burst on air the rising larynx compresses') },
  { id: 't', name: tk('Hi-hat'), role: 'hat', air: tk('Breath out'), hint: tk('Tongue-tip release into a short hiss') },
  { id: 'tss', name: tk('Open hat'), role: 'hat', air: tk('Breath out'), hint: tk('The hi-hat left ringing as a long hiss') },
  { id: 'Pf', name: tk('Snare'), role: 'snare', air: tk('Breath out'), hint: tk('Lips burst, then the lower lip hisses against the teeth') },
  { id: 'K', name: tk('Rimshot'), role: 'snare', air: tk('Larynx piston'), hint: tk('Back of the tongue bursts on larynx-compressed air') },
  { id: '^K', name: tk('Inward snare'), role: 'snare', air: tk('Breath in'), hint: tk('A sharp breath in past the back of the tongue') },
  { id: '!', name: tk('Tongue click'), role: 'perc', air: tk('Tongue suction'), hint: tk('Tongue seals a pocket, hollows it and pops') },
  { id: 'P!', name: tk('Lip pop'), role: 'perc', air: tk('Tongue suction'), hint: tk('Sealed lips, the jaw drops, the lips pop open') },
  { id: 'kch', name: tk('Crash'), role: 'hat', air: tk('Breath out'), hint: tk('Back-of-tongue release into a long rounded hiss') },
  { id: 'm', name: tk('Hum'), role: 'bass', air: tk('Voice'), hint: tk('Hummed bass note through the nose') },
]

export interface BeatPreset { name: string; bpm: number; swing: number; text: string }

export const BEAT_PRESETS: readonly BeatPreset[] = [
  { name: tk('Boots and cats'), bpm: 96, swing: 0, text: 'B . t . | Pf . t . | B . t . | Pf . t .' },
  { name: tk('Four on the floor'), bpm: 122, swing: 0, text: 'B . t . | B . tss . | B . t . | B . tss .' },
  { name: tk('Breakbeat'), bpm: 94, swing: 0.18, text: 'B . t . | Pf . t B | . B t . | Pf . t t' },
  { name: tk('Rimshot shuffle'), bpm: 88, swing: 0.4, text: 'B . t K | . t B . | t . K t | . B K t' },
  { name: tk('Inward snare'), bpm: 100, swing: 0, text: 'B . t . | ^K . t . | B B t . | ^K . t .' },
  { name: tk('Clicks and pops'), bpm: 90, swing: 0.25, text: 'B . ! . | P! . ! . | B ! . ! | P! . ! !' },
  { name: tk('Hum bass'), bpm: 92, swing: 0.1, text: 'B m . m:43 | Pf . m:45 . | B m:40 . m | Pf . t kch' },
]

/** The hum's note when a step or a key gives none (the engine's BASS_NOTE, E2). */
export const BASS_NOTE = 40
/** The site's tempo control. */
export const BEAT_BPM: readonly [number, number] = [60, 240]

// JS `\s` (as the engine's js_space) and the bar line
const SPLIT = /[\s|]+/

export type BeatRead =
  | { ok: true; steps: (BeatStep | null)[]; cut: number } // cut: steps past MAX_BEAT_STEPS, left out as the engine leaves them
  | { ok: false; error: 'empty' | 'word' | 'note'; word?: string }

/**
 * The engine's parseBeat: tokens split by spaces or "|"; "." or "-" a rest; a trailing ">" accents;
 * ":NN" sets a note; names match exactly, else ignoring case. Where the engine reads a word it does
 * not know as a rest, this says which word it was, so a typing slip never changes the beat.
 */
export function readBeat(text: string): BeatRead {
  const toks = text.split(SPLIT).filter(Boolean)
  if (!toks.length) return { ok: false, error: 'empty' }
  const steps: (BeatStep | null)[] = []
  for (const raw of toks) {
    if (raw === '.' || raw === '-') { steps.push(null); continue }
    let tok = raw
    let accent: number | undefined
    if (tok.endsWith('>')) { accent = 1.3; tok = tok.slice(0, -1) }
    let note: number | undefined
    const m = /^(.+):(\d+)$/.exec(tok)
    if (m) {
      tok = m[1]
      note = Number(m[2])
      if (note > 127) return { ok: false, error: 'note', word: raw }
    }
    const id = BEAT_IDS.find(x => x === tok) ?? BEAT_IDS.find(x => x.toLowerCase() === tok.toLowerCase())
    if (!id) return { ok: false, error: 'word', word: raw }
    steps.push({ id, ...(note !== undefined ? { note } : {}), ...(accent !== undefined ? { accent } : {}) })
  }
  return { ok: true, steps: steps.slice(0, MAX_BEAT_STEPS), cut: Math.max(0, steps.length - MAX_BEAT_STEPS) }
}

/** The site's toggle: a step's sound on or off; a new hum takes the last bass note played. */
export function toggleStep(steps: readonly (BeatStep | null)[], i: number, id: BeatId, bassNote = BASS_NOTE): (BeatStep | null)[] {
  const next = steps.slice()
  next[i] = steps[i]?.id === id ? null : id === 'm' ? { id, note: bassNote } : { id }
  return next
}

/** A pattern lengthened with rests or shortened to `n` steps. */
export function resizeSteps(steps: readonly (BeatStep | null)[], n: number): (BeatStep | null)[] {
  const len = Math.max(1, Math.min(MAX_BEAT_STEPS, Math.round(n)))
  return Array.from({ length: len }, (_, i) => steps[i] ?? null)
}
