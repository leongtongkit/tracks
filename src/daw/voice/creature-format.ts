// A creature clip as a song saves it: one of CHIMERA's four creatures (creatures/*.rs at 9ce7771), the
// controls moved from their defaults, and what the keys play (the held voice, or one call). Small on
// purpose: the song loader and the clip labels use it; the panel, the catalog and the views load with
// the creature panel. Names, calls and control ranges are read from the engine's catalog at run time.

/** The site's four creatures, in gallery order. */
export const CREATURE_IDS = ['songbird', 'seal', 'alligator', 'elephant'] as const
export type CreatureId = (typeof CREATURE_IDS)[number]

export interface CreatureClip {
  id: CreatureId
  /** Controls moved from the engine's defaults, by param key (the engine clamps them to its ranges). */
  params: Record<string, number>
  /** What the keys play: a call id of this creature; absent = the held voice (the site's "Held voice"). */
  call?: string
}

const MAX_PARAMS = 16
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,23}$/

export function normaliseCreature(raw: unknown): CreatureClip | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const c = raw as Record<string, unknown>
  if (!CREATURE_IDS.includes(c.id as CreatureId)) return undefined
  const params: Record<string, number> = {}
  if (typeof c.params === 'object' && c.params !== null) {
    for (const [k, v] of Object.entries(c.params as Record<string, unknown>).slice(0, MAX_PARAMS))
      if (KEY.test(k) && typeof v === 'number' && Number.isFinite(v)) params[k] = v
  }
  // an unknown call id is kept as saved: the panel says it is not one of this creature's calls
  return { id: c.id as CreatureId, params, ...(typeof c.call === 'string' && KEY.test(c.call) ? { call: c.call } : {}) }
}

/** A new creature clip: the songbird, every control at its default, the keys playing the held voice. */
export function defaultCreature(id: CreatureId = 'songbird'): CreatureClip {
  return { id, params: {} }
}

/** The site's creatureKeyHz (store.ts:106-112): a key's pitch moved by whole octaves toward the middle of the
 * creature's pitch range, then folded into the range by octaves. */
export function creatureKeyHz(midi: number, min: number, max: number): number {
  const hz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12)
  const shift = Math.round(Math.log2(Math.sqrt(min * max) / hz(60)))
  let f = hz(midi) * Math.pow(2, shift)
  while (f > max) f /= 2
  while (f < min) f *= 2
  return Math.min(max, f)
}
