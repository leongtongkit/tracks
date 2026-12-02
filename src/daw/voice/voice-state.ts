// What the voice engine holds on CHIMERA's Play and Speak pages (9ce7771): its value order, its
// defaults, and the state a voice's settings make. Loaded with the voice, not with the studio.

import type { BodyMix } from './body'
import { weights } from './body'
import type { PlayControls } from './controls'

/** engine_set_source's value order */
export const SOURCE_SLOTS = ['f0', 'glide', 'pressure', 'breathiness', 'tension', 'fry', 'roughness', 'vibratoDepth', 'vibratoRate', 'drift', 'voiced', 'brightness'] as const
/** engine_set_artic's value order (the engine's ArticKey) */
export const ARTIC_SLOTS = ['jaw', 'tbX', 'tbY', 'ttX', 'ttY', 'ttCurl', 'root', 'lipAp', 'lipProt', 'lipWidth', 'labiodental', 'velum', 'larynx', 'epilarynx', 'ventricular', 'lateral', 'dorsum'] as const
export type SourceSlot = (typeof SOURCE_SLOTS)[number]
export type ArticSlot = (typeof ARTIC_SLOTS)[number]

/** the engine's catalog at 9ce7771: `defaultSource`, `neutral`, and `restTip` of the neutral jaw and tongue */
export const DEFAULT_SOURCE: Readonly<Record<SourceSlot, number>> = { f0: 110, glide: 0.06, pressure: 7.2, breathiness: 0.15, tension: 0.5, fry: 0, roughness: 0.1, vibratoDepth: 0, vibratoRate: 6, drift: 5, voiced: 1, brightness: 0.25 }
export const NEUTRAL_ARTIC: Readonly<Record<ArticSlot, number>> = { jaw: 0.6, tbX: 2.9, tbY: 6.85, ttX: 6.241412821929657, ttY: 6.810460479056529, ttCurl: 0, root: 0, lipAp: 0.7, lipProt: 0.2, lipWidth: 0.5, labiodental: 0, velum: -0.15, larynx: 0, epilarynx: 0, ventricular: 0, lateral: 0, dorsum: 0 }

/** The body's own pitch: the presets' (the engine's `default_f0`), blended geometrically, as the site does. */
export function defaultF0(mix: BodyMix): number {
  const of = { male: 110, female: 205, child: 260 }
  const w = weights(mix)
  for (const body of ['male', 'female', 'child'] as const) if (w[body] === 1) return of[body]
  return Math.exp((['male', 'female', 'child'] as const).reduce((s, b) => s + w[b] * Math.log(of[b]), 0))
}

/** The voice's settings that the engine takes, with every control. */
export interface VoiceState { source: Record<SourceSlot, number>; artic: Record<ArticSlot, number> }

/**
 * What the site's engine holds on Play and Speak: its default source with the body's pitch, the
 * neutral posture with the tip at rest, then the voice's own settings.
 */
export function voiceState(v: { female: number; child: number; breathiness: number; vibratoRate?: number; brightness?: number; epilarynx?: number; play?: PlayControls }): VoiceState {
  return {
    source: { ...DEFAULT_SOURCE, f0: defaultF0(v), breathiness: v.breathiness, vibratoRate: v.vibratoRate ?? 6, brightness: v.brightness ?? 0.25, ...v.play?.source },
    artic: { ...NEUTRAL_ARTIC, epilarynx: v.epilarynx ?? 0, ...v.play?.artic },
  }
}

/** Writes `values` into the engine's 32-value area in `slots` order (NaN: left as it is). */
export function fillSlots(area: Float64Array, slots: readonly string[], values: Partial<Record<string, number>>): void {
  area.fill(NaN)
  slots.forEach((key, i) => {
    const v = values[key]
    if (v !== undefined) area[i] = v
  })
}
