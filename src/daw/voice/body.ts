import type { VoiceBody, VoicePatch } from '../project'

export interface BodyMix { female: number; child: number }
export const quantise = (n: number): number => Number.isFinite(n) ? Math.round(Math.min(1, Math.max(0, n)) * 20) / 20 : 0
export function weights(mix: BodyMix): Record<VoiceBody, number> {
  return { male: (1 - mix.child) * (1 - mix.female), female: (1 - mix.child) * mix.female, child: mix.child }
}
export function nearestPreset(mix: BodyMix): VoiceBody {
  const w = weights(mix)
  return (['male', 'female', 'child'] as VoiceBody[]).reduce((best, body) => w[body] > w[best] ? body : best, 'male')
}
export function presetOf(mix: BodyMix): VoiceBody | undefined {
  const body = nearestPreset(mix)
  return weights(mix)[body] === 1 ? body : undefined
}
type Translate = (en: string, vars?: Record<string, string | number>) => string
const english: Translate = (en, vars) => (vars ? en.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : en)
/** The body's name for people. The voice worker loads this file too, so the caller passes the app's t() (from i18n) for the visitor's language. */
export function bodyLabel(mix: BodyMix, t: Translate = english): string {
  const preset = presetOf(mix)
  if (preset) return { male: t('Adult male'), female: t('Adult female'), child: t('Child') }[preset]
  const w = weights(mix)
  return (['male', 'female', 'child'] as VoiceBody[]).filter(b => w[b] >= 0.005).map(b => t('{body} {value}', { body: { male: t('Male'), female: t('Female'), child: t('Child') }[b], value: Math.round(w[b] * 100) })).join(' · ') + ' %'
}
export function normaliseMix(mix: BodyMix): { body: VoiceBody; mix?: BodyMix } {
  const value = { female: quantise(mix.female), child: quantise(mix.child) }
  const preset = presetOf(value)
  return preset ? { body: preset } : { body: nearestPreset(value), mix: value }
}

/** The voice's body as a mix, from its preset when it has no mix of its own. */
export function bodyMix(voice: VoicePatch): { female: number; child: number } {
  return voice.mix ?? { female: voice.body === 'female' ? 1 : 0, child: voice.body === 'child' ? 1 : 0 }
}
