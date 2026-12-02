import { describe, expect, it } from 'vitest'
import type { Gesture } from '../../vendor/chimera/types'
import { activation, scoreLayout } from './speech-score'

const gesture = (targets: Gesture['targets'], label?: string, t0 = 1, t1 = 2): Gesture => ({
  t0, t1, rampIn: 0.2, rampOut: 0.4, strength: 1, targets, label,
})

describe('speech score', () => {
  it('lays out articulators, pitch and segments on the plan clock', () => {
    const result = scoreLayout({ end: 3, gestures: [
      gesture({ tbX: 1, tbY: 1, lipAp: 1, jaw: 1, lipProt: 1 }, 'vowel'),
      gesture({ ttX: 1, lipProt: 1 }, 'tip'),
      gesture({ velum: 1 }, 'velum'), gesture({ abduction: 1 }, 'aspiration'),
      gesture({ f0: 200 }, undefined, 2, 3), gesture({ f0: 100 }, undefined, 0, 1),
      gesture({ jaw: 1 }, 'unmatched'),
    ], segments: [{ ipa: 'a', t0: 1, t1: 2, extra: true }] })
    expect(result.t0).toBe(-0.05)
    expect(result.t1).toBe(3.15)
    expect(result.gestures).toEqual([
      { row: 2, rampIn: 0.8, start: 1, end: 2, rampOut: 2.4, label: 'vowel', vowel: true },
      { row: 1, rampIn: 0.8, start: 1, end: 2, rampOut: 2.4, label: 'tip', vowel: false },
      { row: 3, rampIn: 0.8, start: 1, end: 2, rampOut: 2.4, label: 'LOWERED', vowel: false },
      { row: 4, rampIn: 0.8, start: 1, end: 2, rampOut: 2.4, label: 'OPEN', vowel: false },
    ])
    expect(result.pitch).toEqual([{ t: 0.5, f: 100 }, { t: 2.5, f: 200 }])
    expect(result.segments).toEqual([{ ipa: 'a', t0: 1, t1: 2 }])
  })
  it('uses cosine ramps around the plateau', () => {
    const g = gesture({ ttX: 1 })
    expect(activation(g, 0.8)).toBe(0)
    expect(activation(g, 0.9)).toBeCloseTo(0.5)
    expect(activation(g, 1)).toBe(1)
    expect(activation(g, 1.5)).toBe(1)
    expect(activation(g, 2.1)).toBeCloseTo(0.5 + Math.SQRT1_2 / 2)
    expect(activation(g, 2.2)).toBeCloseTo(0.5)
    expect(activation(g, 2.4)).toBe(0)
  })
})
