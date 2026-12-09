import { describe, expect, it } from 'vitest'
import { djFrequencies } from './fx'

describe('djFrequencies', () => {
  it('is transparent at the centre', () => {
    const { lp, hp } = djFrequencies(0.5)
    expect(lp).toBe(20000) // fully open low-pass
    expect(hp).toBe(20) // fully open high-pass
  })
  it('closes the low-pass going left, high-pass untouched', () => {
    expect(djFrequencies(0).lp).toBeCloseTo(120, 3)
    expect(djFrequencies(0).hp).toBe(20)
    expect(djFrequencies(0.25).lp).toBeCloseTo(Math.sqrt(120 * 20000), 0) // logarithmic midpoint
    expect(djFrequencies(0.25).hp).toBe(20)
  })
  it('opens the high-pass going right, low-pass untouched', () => {
    expect(djFrequencies(1).hp).toBeCloseTo(8000, 3)
    expect(djFrequencies(1).lp).toBe(20000)
    expect(djFrequencies(0.75).hp).toBeCloseTo(Math.sqrt(20 * 8000), 0)
    expect(djFrequencies(0.75).lp).toBe(20000)
  })
  it('clamps out-of-range input to the knob', () => {
    expect(djFrequencies(-1)).toEqual(djFrequencies(0))
    expect(djFrequencies(2)).toEqual(djFrequencies(1))
  })
  it('moves monotonically across the sweep', () => {
    let last = djFrequencies(0).lp
    for (let i = 1; i <= 10; i++) {
      const { lp } = djFrequencies(i / 10)
      expect(lp).toBeGreaterThanOrEqual(last)
      last = lp
    }
    let lastHp = djFrequencies(0.5).hp
    for (let i = 6; i <= 10; i++) {
      const { hp } = djFrequencies(i / 10)
      expect(hp).toBeGreaterThanOrEqual(lastHp)
      lastHp = hp
    }
  })
})
