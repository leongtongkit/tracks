// A beatbox clip as a song saves it: CHIMERA's beat pattern (phonetics/beatbox.rs at 9ce7771), the
// swing and the close-mic effect. Small on purpose: the song loader and the clip labels use it; the
// editor, the presets and the text reader load with the beatbox panel.

/** The site's ten sounds, in pad order (keys 1 to 0). */
export const BEAT_IDS = ['B', 't', 'tss', 'Pf', 'K', '^K', '!', 'P!', 'kch', 'm'] as const
export type BeatId = (typeof BEAT_IDS)[number]

export interface BeatStep {
  id: BeatId
  note?: number // a MIDI note (the hum's pitch; the engine's BASS_NOTE 40 when absent)
  accent?: number // the text's ">" (1.3)
}

export interface Beat {
  steps: (BeatStep | null)[] // null: a rest
  swing: number // 0..0.6: off-beat sixteenths come swing × half a step late
  mic: boolean // the close-mic effect
  preset?: string // the preset the pattern still matches, for the Pattern menu
}

/** The longest pattern the engine plays (MAX_BEAT_STEPS): 16 bars of sixteenths. */
export const MAX_BEAT_STEPS = 256
export const MAX_SWING = 0.6

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

export function normaliseBeatStep(raw: unknown): BeatStep | null {
  if (typeof raw !== 'object' || raw === null) return null
  const s = raw as Record<string, unknown>
  if (!BEAT_IDS.includes(s.id as BeatId)) return null
  return {
    id: s.id as BeatId,
    ...(num(s.note) && s.note >= 0 && s.note <= 127 ? { note: Math.round(s.note) } : {}),
    ...(num(s.accent) && s.accent > 1 ? { accent: 1.3 } : {}),
  }
}

export function normaliseBeat(raw: unknown): Beat | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const b = raw as Record<string, unknown>
  if (!Array.isArray(b.steps) || !b.steps.length) return undefined
  return {
    steps: b.steps.slice(0, MAX_BEAT_STEPS).map(normaliseBeatStep),
    swing: num(b.swing) ? Math.min(MAX_SWING, Math.max(0, b.swing)) : 0,
    mic: b.mic !== false,
    ...(typeof b.preset === 'string' && b.preset ? { preset: b.preset.slice(0, 40) } : {}),
  }
}

/** A new beat clip: the site's first preset, Boots and cats (B . t . | Pf . t . twice), with Mic FX on. */
export function defaultBeat(): Beat {
  const half = (): (BeatStep | null)[] => [{ id: 'B' }, null, { id: 't' }, null, { id: 'Pf' }, null, { id: 't' }, null]
  return { steps: [...half(), ...half()], swing: 0, mic: true, preset: 'Boots and cats' }
}

/** The engine's formatBeat: four steps to a group, groups split by " | ". */
export function formatBeat(steps: readonly (BeatStep | null)[]): string {
  const toks = steps.map(s => (s ? `${s.id}${s.note !== undefined ? `:${s.note}` : ''}${s.accent !== undefined && s.accent > 1 ? '>' : ''}` : '.'))
  const groups: string[] = []
  for (let i = 0; i < toks.length; i += 4) groups.push(toks.slice(i, i + 4).join(' '))
  return groups.join(' | ')
}
