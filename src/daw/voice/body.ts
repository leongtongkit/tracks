import { t } from '../../i18n/i18n'
import type { VoiceBody } from '../project'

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
export function bodyLabel(mix: BodyMix): string {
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
