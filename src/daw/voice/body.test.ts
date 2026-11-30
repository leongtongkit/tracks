import { describe, expect, it } from 'vitest'
import { bodyLabel, nearestPreset, normaliseMix, presetOf, quantise, weights } from './body'

describe('voice body blend', () => {
  it('computes weights and preset corners', () => {
    expect(weights({ female: 0.5, child: 0.3 })).toEqual({ male: 0.35, female: 0.35, child: 0.3 })
    expect(presetOf({ female: 0.4, child: 1 })).toBe('child')
    expect(presetOf({ female: 0.5, child: 0 })).toBeUndefined()
    expect(nearestPreset({ female: 0.5, child: 0 })).toBe('male')
    expect(nearestPreset({ female: 1, child: 0.5 })).toBe('female')
  })
  it('quantises, labels and stores only blends', () => {
    expect([quantise(-1), quantise(0.37), quantise(1.5)]).toEqual([0, 0.35, 1])
    expect(bodyLabel({ female: 1, child: 0 })).toBe('Adult female')
    expect(bodyLabel({ female: 0.2, child: 0.1 })).toBe('Male 72 · Female 18 · Child 10 %')
    expect(normaliseMix({ female: 0.4, child: 1 })).toEqual({ body: 'child' })
  })
})
