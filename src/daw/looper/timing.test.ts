import { describe, expect, it } from 'vitest'
import { clampInto, loopFrames, mixLayers, recordWindow, seamDrift, seamFade, stopLength, type StereoLayer } from './timing'

const mk = (frames: number, fill: (i: number) => number): StereoLayer => {
  const l = new Float32Array(frames)
  const r = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    l[i] = fill(i)
    r[i] = -fill(i)
  }
  return [l, r]
}

describe('recordWindow', () => {
  it('starts at the next bar line when pressed mid-bar', () => {
    expect(recordWindow(1.5, 4)).toEqual({ start: 4, length: 4 })
    expect(recordWindow(4, 4)).toEqual({ start: 4, length: 4 }) // exactly on the line → starts now
  })
  it('honours a fixed length in whole bars', () => {
    expect(recordWindow(2, 4, 2)).toEqual({ start: 4, length: 8 })
    expect(recordWindow(2, 4, 8)).toEqual({ start: 4, length: 32 })
  })
  it('never returns a negative or -0 start', () => {
    expect(Object.is(recordWindow(-1, 4).start, -0)).toBe(false)
    expect(recordWindow(0, 4).start).toBe(0)
  })
})

describe('stopLength', () => {
  it('rounds the second press up to whole bars', () => {
    expect(stopLength(4 + 4.5, 4, 4)).toBe(8) // pressed late in bar 2 → 2 bars
    expect(stopLength(4 + 0.5, 4, 4)).toBe(4) // pressed early in bar 1 → still 1 bar
    expect(stopLength(4 + 8, 4, 4)).toBe(8) // pressed exactly on the line → that bar
  })
})

describe('loopFrames', () => {
  it('is exactly bars × barBeats × 60/bpm × sampleRate in whole frames', () => {
    // 2 bars of 4/4 at 120 bpm, 48 kHz: 2*4*0.5*48000 = 192000 exactly
    expect(loopFrames(2, 4, 120, 48000)).toBe(192000)
    expect(loopFrames(1, 3, 90, 44100)).toBe(Math.round(1 * 3 * (60 / 90) * 44100))
  })
  it('rounds sub-frame tempos to the nearest frame and stays consistent', () => {
    const f = loopFrames(4, 4, 97.5, 44100)
    expect(f).toBe(Math.round(4 * 4 * (60 / 97.5) * 44100))
    // doubling bars doubles the duration; whole-frame rounding may differ by 1
    const f8 = loopFrames(8, 4, 97.5, 44100)
    expect(Math.abs(f8 - f * 2)).toBeLessThanOrEqual(1)
  })
  it('returns 0 for nonsense input', () => {
    expect(loopFrames(0, 4, 120, 48000)).toBe(0)
    expect(loopFrames(2, 0, 120, 48000)).toBe(0)
    expect(loopFrames(2, 4, 0, 48000)).toBe(0)
  })
})

describe('mixLayers', () => {
  it('sums layers elementwise per channel', () => {
    const a = mk(4, i => i + 1)
    const b = mk(4, () => 0.5)
    const m = mixLayers([a, b])!
    expect([...m[0]]).toEqual([1.5, 2.5, 3.5, 4.5])
    expect([...m[1]]).toEqual([-1.5, -2.5, -3.5, -4.5])
  })
  it('pads shorter layers with silence instead of shifting', () => {
    const a = mk(4, () => 1)
    const short = mk(2, () => 1)
    const m = mixLayers([a, short])!
    expect([...m[0]]).toEqual([2, 2, 1, 1])
  })
  it('rebuilding the same stack is bit for bit identical (undo)', () => {
    const layers = [mk(64, i => Math.sin(i / 7)), mk(64, i => Math.cos(i / 3) * 0.3), mk(64, () => 0.1)]
    const first = mixLayers(layers)!
    const again = mixLayers(layers)!
    expect(Buffer.from(first[0].buffer).equals(Buffer.from(again[0].buffer))).toBe(true)
    expect(Buffer.from(first[1].buffer).equals(Buffer.from(again[1].buffer))).toBe(true)
    // and dropping the last layer restores the two-layer mix exactly
    const two = mixLayers(layers.slice(0, 2))!
    const undo = mixLayers(layers.slice(0, 2))!
    expect(Buffer.from(two[0].buffer).equals(Buffer.from(undo[0].buffer))).toBe(true)
  })
  it('returns null on an empty stack', () => {
    expect(mixLayers([])).toBeNull()
  })
})

describe('clampInto', () => {
  it('clamps to ±1 on the way into a sample buffer', () => {
    const dst = new Float32Array(4)
    clampInto(dst, Float32Array.from([2, -2, 0.5, -0.5]))
    expect([...dst]).toEqual([1, -1, 0.5, -0.5])
  })
})

describe('seamFade', () => {
  it('passes the envelope through zero at the wrap point (no click, any material)', () => {
    const buf = mk(1000, () => 1) // constant full-scale: the worst case at a seam
    seamFade(buf, 48)
    expect(buf[0][0]).toBeLessThan(0.02) // head starts near silence
    expect(buf[0][999]).toBeLessThan(0.02) // tail ends near silence
    expect(buf[0][500]).toBeCloseTo(1, 6) // the loop body is untouched
    // monotone: the head rises, the tail falls
    expect(buf[0][10]).toBeGreaterThan(buf[0][0])
    expect(buf[0][999]).toBeLessThan(buf[0][960])
  })
  it('never inverts channels', () => {
    const buf = mk(100, i => Math.sin(i / 5))
    const before = [...buf[1]]
    seamFade(buf, 8)
    for (let i = 0; i < 100; i++) {
      const expected = Math.sign(before[i]) === 0 ? 0 : Math.sign(before[i])
      expect(Math.sign(buf[1][i]) === expected).toBe(true) // === treats -0 and 0 alike
    }
  })
})

describe('seamDrift', () => {
  it('measures the worst frame deviation across repeats', () => {
    const loopF = 192000
    expect(seamDrift([0, loopF, loopF * 2, loopF * 3], loopF)).toBe(0)
    expect(seamDrift([0, loopF, loopF * 2 + 17, loopF * 3 + 17], loopF)).toBe(17)
  })
})
