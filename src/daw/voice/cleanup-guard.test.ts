import { describe, expect, it } from 'vitest'
import { alreadyClean, frameEnergy, takeLevels, voiceChangeDb, voiceKept } from './cleanup-guard'

const SR = 48000
const tone = (seconds: number, amp: number): Float32Array =>
  Float32Array.from({ length: Math.floor(SR * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / SR))
const join = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
const hiss = (seconds: number, amp: number): Float32Array => {
  let seed = 7
  return Float32Array.from({ length: Math.floor(SR * seconds) }, () => amp * ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x40000000 - 0.5))
}
const add = (a: Float32Array, b: Float32Array): Float32Array => Float32Array.from(a, (v, i) => v + (b[i] ?? 0))

describe('the voice cleaner guard', () => {
  it('measures 50 ms frames of the mono mix', () => {
    const e = frameEnergy([tone(1, 0.5), tone(1, 0.5)], SR)
    expect(e.length).toBe(20)
    expect(e[5]).toBeCloseTo(0.125, 4) // a 0.5 sine: mean square 0.125
    expect(frameEnergy([tone(1, 0.5), tone(1, -0.5)], SR)[5]).toBeCloseTo(0, 8) // opposite channels cancel in the mix
  })

  it('calls a take with digital silence around the voice already clean, and a hissy one not', () => {
    const voice = tone(2, 0.5)
    expect(alreadyClean(frameEnergy([join(new Float32Array(SR), voice, new Float32Array(SR))], SR))).toBe(true)
    const noisy = add(join(new Float32Array(SR), voice, new Float32Array(SR)), hiss(4, 0.02))
    expect(alreadyClean(frameEnergy([noisy], SR))).toBe(false)
    const { floor, voice: v } = takeLevels(frameEnergy([noisy], SR))
    expect(v - floor).toBeGreaterThan(20)
  })

  it('reads the voice kept from the audio alone: removing only the noise keeps it, halving the voice loses 6 dB', () => {
    const clean = join(new Float32Array(SR), tone(2, 0.5), new Float32Array(SR))
    const noisy = add(clean, hiss(4, 0.02))
    const before = frameEnergy([noisy], SR)
    expect(Math.abs(voiceChangeDb(before, frameEnergy([clean], SR))!)).toBeLessThan(0.2)
    expect(voiceKept(before, frameEnergy([clean], SR))).toBe(true)
    expect(voiceChangeDb(before, frameEnergy([Float32Array.from(clean, v => v / 2)], SR))!).toBeCloseTo(-6.02, 0)
    expect(voiceKept(before, frameEnergy([Float32Array.from(clean, v => v / 2)], SR))).toBe(false)
  })

  it('cannot judge a take that is all noise, and lets it through', () => {
    const before = frameEnergy([hiss(2, 0.1)], SR)
    expect(voiceChangeDb(before, frameEnergy([hiss(2, 0.001)], SR))).toBeNull()
    expect(voiceKept(before, frameEnergy([hiss(2, 0.001)], SR))).toBe(true)
  })
})
