import { describe, expect, it } from 'vitest'
import type { Gesture, Syllable } from '../../vendor/chimera/types'
import { bestLiveBenchmark, fastEnough, shiftGestures, scheduleSyllable, SyllableCursor } from './live-logic'

const syl = (text: string): Syllable => ({ text, onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false })
describe('live singing', () => {
  it('seeks the next syllable for a specific key', () => {
    const c = new SyllableCursor(), la = syl('la'), words = [syl('one'), syl('two')]
    c.seek('a', 1)
    expect(c.next('a', words, la).text).toBe('two')
    expect(c.next('b', words, la).text).toBe('one')
  })
  it('advances in order, wraps, falls back to la, and resets for another clip', () => {
    const c = new SyllableCursor(), la = syl('la'), words = [syl('one'), syl('two')]
    expect([c.next('a', words, la), c.next('a', words, la), c.next('a', words, la)].map(s => s.text)).toEqual(['one', 'two', 'one'])
    expect(c.next('b', [], la).text).toBe('la')
    expect(c.next('a', words, la).text).toBe('one')
  })
  it('moves every gesture so the earliest starts at the press', () => {
    const gestures: Gesture[] = [{ t0: -0.17, t1: 0, rampIn: 0, rampOut: 0, strength: 1, targets: {} }, { t0: 0, t1: 1, rampIn: 0, rampOut: 0, strength: 1, targets: {} }]
    const shifted = shiftGestures(gestures, 2)
    expect(shifted).toHaveLength(gestures.length)
    expect(Math.min(...shifted.map(g => g.t0))).toBe(2)
    expect(shifted[1].t0 - shifted[0].t0).toBeCloseTo(0.17)
  })
  it('releases the previous syllable and schedules every new gesture at the clock', () => {
    const gestures: Gesture[] = [{ t0: -0.2, t1: 0, rampIn: 0, rampOut: 0, strength: 1, targets: {} }, { t0: 0, t1: 2, rampIn: 0, rampOut: 0, strength: 1, targets: {} }]
    const next = scheduleSyllable(4, gestures, 8, 7)
    expect(next.release).toBe(7)
    expect(next.gestures[0].t0).toBe(4)
    expect(next.gestures[1].t0).toBeCloseTo(4.2)
    expect(next.gestures.map(g => g.tag)).toEqual([8, 8])
    expect(gestures[0].t0).toBe(-0.2)
    expect(scheduleSyllable(4, [], 9, null)).toEqual({ gestures: [], release: null })
  })
  it('scales the fastest of three renders to one second', () => {
    expect(bestLiveBenchmark([220, 90, 160])).toBe(270)
  })
  it('requires less than 500 ms', () => {
    expect(fastEnough(499.99)).toBe(true)
    expect(fastEnough(500)).toBe(false)
  })
})
