import { describe, expect, it } from 'vitest'
import { EASE_CAP, EASE_DEADBAND, easeRate, gridBeat, gridTime, rebase, steer, type Steer } from './grid'

// one simulated listener: the grid starts `lag` seconds behind the room and is
// steered every 50 ms; each step its easing closes (rate - 1) * dt of the gap
function simulate(lag: number, seconds: number, noise = () => 0) {
  let state: Steer = { lag: null, rate: 1 }
  const trace: { lag: number; rate: number }[] = []
  for (let t = 0; t < seconds; t += 0.05) {
    const next = steer(state, lag + noise(), 0.05)
    if (next === 'snap') throw new Error('snapped')
    state = next
    lag -= (state.rate - 1) * 0.05
    trace.push({ lag, rate: state.rate })
  }
  return trace
}

describe('the listener grid', () => {
  it('maps beats to audio time and back, and keeps its place when the rate changes', () => {
    const grid = { time: 3, beat: 16, bpm: 120, rate: 1 }
    expect(gridTime(grid, 20)).toBe(5)
    expect(gridBeat(grid, 5)).toBe(20)
    const faster = rebase(grid, 4, 1.001)
    expect(gridBeat(faster, 4)).toBe(18)
    expect(gridBeat(faster, 5)).toBeCloseTo(20.002, 9)
    expect(gridTime(faster, gridBeat(faster, 7.5))).toBeCloseTo(7.5, 9)
  })
  it('never eases by more than 0.1%, either way', () => {
    for (const lag of [-0.2, -0.05, -0.0021, 0.0021, 0.03, 0.2]) expect(Math.abs(easeRate(lag) - 1)).toBeLessThanOrEqual(EASE_CAP + 1e-12)
    expect(easeRate(0.05)).toBeCloseTo(1 + EASE_CAP, 12)
    expect(easeRate(-0.05)).toBeCloseTo(1 - EASE_CAP, 12)
    expect(easeRate(EASE_DEADBAND / 2)).toBe(1)
  })
  // at the cap the grid closes 1 ms a second: 50 ms takes about 50 s
  it.each([[0.05, 60], [-0.05, 60], [0.03, 60], [0.2, 210]])('catches up %f s within %i s without overshooting', (start, seconds) => {
    const trace = simulate(start, seconds)
    expect(Math.abs(trace[trace.length - 1].lag)).toBeLessThan(0.002)
    for (const step of trace) {
      expect(Math.sign(step.lag) === Math.sign(start) || step.lag === 0).toBe(true)
      expect(Math.abs(step.rate - 1)).toBeLessThanOrEqual(EASE_CAP + 1e-12)
    }
    for (let i = 1; i < trace.length; i++) expect(Math.abs(trace[i].lag)).toBeLessThanOrEqual(Math.abs(trace[i - 1].lag))
  })
  it('stays put on a noisy reading of no lag', () => {
    let seed = 7
    const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.01 } // +-5 ms, an audio block
    const trace = simulate(0, 30, noise)
    expect(Math.max(...trace.map((step) => Math.abs(step.lag)))).toBeLessThan(0.002)
  })
  it('keeps easing without a restart when a listener interruption follows a performer stall', () => {
    let lag = -0.05, state: Steer = { lag: null, rate: 1 }, caughtUp = -1
    for (let step = 0; step < 2000; step++) {
      const t = step * 0.05
      if (step === 540) lag += 0.042 // listener clock loses 42 ms at 27 s
      if (step === 748) lag -= 0.010 // room re-anchors another 10 ms at 37.4 s
      const next = steer(state, lag, 0.05)
      expect(next).not.toBe('snap')
      if (next === 'snap') throw new Error('unexpected restart')
      state = next
      expect(Math.abs(state.rate - 1)).toBeLessThanOrEqual(EASE_CAP + 1e-12)
      lag -= (state.rate - 1) * 0.05
      if (t >= 37.4 && caughtUp < 0 && Math.abs(lag) <= 0.003) caughtUp = t
    }
    expect(caughtUp).toBeGreaterThanOrEqual(37.4)
    expect(Math.abs(lag)).toBeLessThan(0.003)
    console.log(`Combined synthetic disturbances: within 3 ms after ${caughtUp.toFixed(1)} s`)
  })
  it('re-sets the grid past a quarter second instead of easing', () => {
    expect(steer({ lag: 0, rate: 1 }, 0.3, 0.05)).toBe('snap')
    expect(steer({ lag: 0, rate: 1 }, -0.3, 0.05)).toBe('snap')
    expect(steer({ lag: 0, rate: 1 }, 0.2, 0.05)).not.toBe('snap')
  })
})
