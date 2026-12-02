// The vowel map's space, as CHIMERA's site draws it (VowelMap.tsx, analysis.ts and AnatomyView.tsx at
// 9ce7771): the calibrated vowels of the body (the presets' tables blended by its weights), the
// axes' ranges, and the mouth shape for a point between vowels. No engine here: the caller passes
// the engine's catalog.

import { weights, type BodyMix } from './body'

/** The tongue, jaw and lip values a vowel map point sets (the site's `articForFormants` keys). */
export const VOWEL_KEYS = ['tbX', 'tbY', 'jaw', 'lipAp', 'lipProt', 'lipWidth', 'root', 'larynx', 'ttCurl'] as const
export type VowelKey = (typeof VOWEL_KEYS)[number]

/** Vowels the planner sings that the map leaves out (Mandarin's apical and retracted vowels, Finnish's calibrated ones). */
const NOT_ON_THE_MAP = new Set(['ɿ', 'ʅ', 'u̠', 'ʊ̠', 'æ̞', 'u̝', 'ɑ̠'])

type Target = { artic: Partial<Record<string, number>>; formants: number[] }
export interface VowelCatalog {
  vowels: readonly { ipa: string; example: string }[]
  vowelTargets: Record<string, Record<string, Target>>
  neutral: Record<string, number>
}
export interface VowelPoint { ipa: string; example: string; F1: number; F2: number; artic: Partial<Record<VowelKey | string, number>> }

const BODIES = ['male', 'female', 'child'] as const

/** The body's calibrated vowels: each preset's table, blended by the body's weights (formants too). */
export function vowelPoints(catalog: VowelCatalog, mix: BodyMix): VowelPoint[] {
  const w = weights(mix)
  const parts = BODIES.filter(b => w[b] > 0).map(b => ({ w: w[b], table: catalog.vowelTargets[b] ?? {} }))
  return catalog.vowels.filter(v => !NOT_ON_THE_MAP.has(v.ipa) && parts.every(p => p.table[v.ipa])).map(v => {
    const at = (f: (t: Target) => number | undefined): number | undefined => {
      let acc = 0, ws = 0
      for (const p of parts) {
        const x = f(p.table[v.ipa])
        if (x !== undefined) { acc += p.w * x; ws += p.w }
      }
      return ws > 0 ? acc / ws : undefined
    }
    const artic: Partial<Record<string, number>> = {}
    for (const k of Object.keys(catalog.neutral)) {
      const x = at(t => t.artic[k])
      if (x !== undefined) artic[k] = x
    }
    return { ipa: v.ipa, example: v.example, F1: at(t => t.formants[0])!, F2: at(t => t.formants[1])!, artic }
  })
}

/** A per-preset value blended geometrically by the body's weights (the site's `blendLog`). */
function blendLog(mix: BodyMix, of: Record<(typeof BODIES)[number], number>): number {
  const w = weights(mix)
  for (const b of BODIES) if (w[b] === 1) return of[b]
  return Math.exp(BODIES.reduce((s, b) => s + w[b] * Math.log(of[b]), 0))
}

/** The axes: F1 downward, F2 decreasing to the right, in Hz, for this body. */
export function mapRange(mix: BodyMix): { f1: [number, number]; f2: [number, number] } {
  return {
    f1: [blendLog(mix, { male: 230, female: 280, child: 300 }), blendLog(mix, { male: 950, female: 1150, child: 1250 })],
    f2: [blendLog(mix, { male: 700, female: 800, child: 900 }), blendLog(mix, { male: 2700, female: 3200, child: 3500 })],
  }
}

/** Where (F1, F2) sits on the map, 0 to 1 across (u, F2 falling) and down (v, F1 rising), log scaled. */
export function toUV(mix: BodyMix, F1: number, F2: number): { u: number; v: number } {
  const r = mapRange(mix)
  return {
    u: (Math.log(r.f2[1]) - Math.log(F2)) / (Math.log(r.f2[1]) - Math.log(r.f2[0])),
    v: (Math.log(F1) - Math.log(r.f1[0])) / (Math.log(r.f1[1]) - Math.log(r.f1[0])),
  }
}

/** The (F1, F2) at a point of the map (clamped to it). */
export function fromUV(mix: BodyMix, u: number, v: number): { F1: number; F2: number } {
  const r = mapRange(mix)
  const x = Math.min(1, Math.max(0, u)), y = Math.min(1, Math.max(0, v))
  return {
    F1: Math.exp(Math.log(r.f1[0]) + y * (Math.log(r.f1[1]) - Math.log(r.f1[0]))),
    F2: Math.exp(Math.log(r.f2[1]) - x * (Math.log(r.f2[1]) - Math.log(r.f2[0]))),
  }
}

/** The mouth shape for a point between vowels: the four nearest calibrated vowels, weighted by inverse
 *  distance cubed in log Hz (F1 differences count 2.2 times), a key a vowel leaves out taking `neutral`. */
export function articForFormants(vowels: readonly VowelPoint[], neutral: Record<string, number>, F1: number, F2: number): Record<VowelKey, number> {
  const w = vowels.map(v => {
    const d = Math.hypot(Math.log(F1 / v.F1) * 2.2, Math.log(F2 / v.F2))
    return { v, w: 1 / Math.pow(d + 0.02, 3) }
  })
  w.sort((p, q) => q.w - p.w)
  const top = w.slice(0, 4)
  const sum = top.reduce((s, x) => s + x.w, 0)
  const out = {} as Record<VowelKey, number>
  for (const k of VOWEL_KEYS) {
    let acc = 0
    for (const { v, w: wi } of top) acc += (v.artic[k] ?? neutral[k]) * wi
    out[k] = acc / sum
  }
  return out
}

/** The calibrated vowel nearest (F1, F2), by the same distance. */
export function nearestVowel(vowels: readonly VowelPoint[], F1: number, F2: number): string {
  let best = '', bd = Infinity
  for (const v of vowels) {
    const d = Math.hypot(Math.log(F1 / v.F1) * 2.2, Math.log(F2 / v.F2))
    if (d < bd) { bd = d; best = v.ipa }
  }
  return best
}
