// The voice's controls as CHIMERA's site has them on Play (VoiceControls.tsx at 9ce7771): each one
// drives one engine value, with the site's range. Breathy, Bright and Twang are the voice's
// breathiness, brightness and epilarynx (Ring), which the site shares with Sing; the rest (and the
// tongue body the vowel map moves) are kept
// in `VoicePatch.play`, and only once changed, so a song saved before them renders as it did.
// The engine's own defaults, and the state they make, are in voice-state.ts (loaded with the voice).

export type PlaySourceKey = 'f0' | 'pressure' | 'tension' | 'vibratoDepth' | 'roughness' | 'fry' | 'glide'
// tbX and tbY (the tongue body) are set by the vowel map only, within the engine's own ranges
export type PlayArticKey = 'lipWidth' | 'lipAp' | 'lipProt' | 'jaw' | 'root' | 'ttCurl' | 'velum' | 'larynx' | 'ventricular' | 'tbX' | 'tbY'
export interface PlayControls {
  source?: Partial<Record<PlaySourceKey, number>>
  artic?: Partial<Record<PlayArticKey, number>>
}

export const PLAY_SOURCE_RANGE: Record<PlaySourceKey, readonly [number, number]> = {
  f0: [40, 1100], pressure: [2, 22], tension: [0, 1], vibratoDepth: [0, 120], roughness: [0, 1], fry: [0, 1], glide: [0.005, 0.6],
}
export const PLAY_ARTIC_RANGE: Record<PlayArticKey, readonly [number, number]> = {
  lipWidth: [0, 1], lipAp: [-0.3, 2.2], lipProt: [-0.1, 1.4], jaw: [0, 2.4], root: [-0.9, 0.9], ttCurl: [0, 1], velum: [-0.25, 1.2], larynx: [-1.5, 1.5], ventricular: [0, 1],
  tbX: [1, 4.8], tbY: [4.8, 9.2],
}

const inRange = (v: unknown, [min, max]: readonly [number, number]): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined

/** Keeps known controls with finite values, inside their ranges; undefined when none is left. */
export function normalisePlay(raw: unknown): PlayControls | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as Record<string, unknown>
  const pick = <K extends string>(from: unknown, ranges: Record<K, readonly [number, number]>): Partial<Record<K, number>> | undefined => {
    if (typeof from !== 'object' || from === null) return undefined
    const out: Partial<Record<K, number>> = {}
    for (const key of Object.keys(ranges) as K[]) {
      const v = inRange((from as Record<string, unknown>)[key], ranges[key])
      if (v !== undefined) out[key] = v
    }
    return Object.keys(out).length ? out : undefined
  }
  const source = pick(r.source, PLAY_SOURCE_RANGE)
  const artic = pick(r.artic, PLAY_ARTIC_RANGE)
  return source || artic ? { ...(source ? { source } : {}), ...(artic ? { artic } : {}) } : undefined
}
