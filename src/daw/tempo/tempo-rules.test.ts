import { describe, expect, it } from 'vitest'
// the same entry the tempo finder's worker bundles
import { analyzeChannelData } from 'realtime-bpm-analyzer/node'
import { alternatives, HOP_SECONDS, LOOP_SECONDS, monoLoop, settle, steady, WINDOW_SECONDS, type TempoReading } from './tempo-rules'

const RATE = 44100
// the analyzer reads up to 30 s of sound per case: room for a busy build machine
const SLOW = 60_000

/** A kick on every beat (louder on the one) and a short tick, at `bpm`, or at a tempo that drifts
 *  by `drift` BPM around it, `periods` slow swings over the length. Deterministic. */
function beats(bpm: number, seconds: number, drift = 0, periods = 2): Float32Array {
  const a = new Float32Array(Math.round(seconds * RATE))
  let t = 0
  for (let b = 0; t < seconds; b++) {
    const at = Math.round(t * RATE)
    const amp = b % 4 === 0 ? 0.9 : 0.5
    for (let i = 0; i < 2000 && at + i < a.length; i++) a[at + i] += amp * Math.sin((2 * Math.PI * 60 * i) / RATE) * Math.exp(-i / 400)
    for (let i = 0; i < 300 && at + i < a.length; i++) a[at + i] += 0.3 * Math.sin(i * 1.7) * Math.exp(-i / 60)
    const now = bpm + drift * Math.sin((2 * Math.PI * periods * t) / seconds)
    t += 60 / now
  }
  return a
}

async function read(samples: Float32Array): Promise<TempoReading | null> {
  const r = await analyzeChannelData(samples, RATE)
  return r && { bpm: r.bpm, exact: r.bpmExact, confidence: r.confidence }
}

/** What Match tempo does, as its worker does it: the tempo it sets, and what it offers beside it. */
async function match(samples: Float32Array): Promise<{ bpm: number; offers: number[] } | null> {
  const { mono } = monoLoop([samples], 0, samples.length, RATE)
  const whole = await read(mono)
  const windows: (TempoReading | null)[] = []
  if (whole) for (let s = 0; s + WINDOW_SECONDS * RATE <= mono.length; s += HOP_SECONDS * RATE) windows.push(await read(mono.subarray(s, s + WINDOW_SECONDS * RATE)))
  const r = settle(whole, windows)
  if (!steady(r)) return null
  return { bpm: r.bpm, offers: alternatives(r.bpm) }
}

describe('Match tempo reads a steady beat', () => {
  it.each([
    [100, 20],
    [128, 20],
    [140, 12],
    [120, 2], // one bar
    [96, 5],
  ])('%d BPM over %d s: within 1 BPM', async (bpm, seconds) => {
    const m = await match(beats(bpm, seconds))
    expect(m).not.toBeNull()
    expect(Math.abs(m!.bpm - bpm)).toBeLessThanOrEqual(1)
  }, SLOW)

  it.each([
    [75, 150], // under the analyzer's range: read double, half offered
    [60, 120],
    [190, 95], // over it: read half, double offered
  ])('%d BPM reads %d, and offers the real tempo beside it', async (bpm, read) => {
    const m = await match(beats(bpm, 20))
    expect(m!.bpm).toBe(read)
    expect(m!.offers).toContain(bpm)
  }, SLOW)

  it('a tempo drifting 3 BPM either side of 110 reads within 1 BPM of 110', async () => {
    const m = await match(beats(110, 30, 3))
    expect(Math.abs(m!.bpm - 110)).toBeLessThanOrEqual(1)
  }, SLOW)

  it('noise and silence give no tempo', async () => {
    let seed = 7
    const noise = Float32Array.from({ length: RATE * 20 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6)
    expect(await match(noise)).toBeNull()
    expect(await match(new Float32Array(RATE * 20))).toBeNull()
  }, SLOW)
})

describe('the rules', () => {
  it('offers the half and double the song can take', () => {
    expect(alternatives(120)).toEqual([60, 240])
    expect(alternatives(150)).toEqual([75])
    expect(alternatives(70)).toEqual([140])
    expect(alternatives(95)).toEqual([48, 190])
  })
  it('keeps readings outside the calibrated range and drops doubtful ones', () => {
    expect(steady(null)).toBe(false)
    expect(steady({ bpm: 120, exact: 120, confidence: 0.2 })).toBe(false)
    expect(steady({ bpm: 120, exact: 120, confidence: 0.9 })).toBe(true)
    expect(steady({ bpm: 60, exact: 60, confidence: null })).toBe(true)
  })
  it('settles on the windows that agree, at the whole reading\'s octave', () => {
    const r = (exact: number, confidence: number | null = 0.9): TempoReading => ({ bpm: Math.round(exact), exact, confidence })
    expect(settle(null, [r(120)])).toBeNull()
    // fewer than three agreeing windows keep the whole reading
    expect(settle(r(111.7), [r(110), r(150), null])).toEqual(r(111.7))
    // half-tempo windows count at the whole reading's octave; another section's tempo and doubtful windows do not
    expect(settle(r(111.7), [r(54.5), r(110), r(111), r(140), r(108, 0.1)])).toEqual({ bpm: 110, exact: 110, confidence: 0.9 })
  })
  it('mixes two channels and repeats a short stretch as a loop', () => {
    const l = Float32Array.from({ length: 10 }, (_, i) => i)
    const r = Float32Array.from({ length: 10 }, (_, i) => -i / 2)
    const { mono, peak, n } = monoLoop([l, r], 2, 6, 1)
    expect(n).toBe(4)
    expect(mono.length).toBe(LOOP_SECONDS)
    expect(Array.from(mono.slice(0, 8))).toEqual([0.5, 0.75, 1, 1.25, 0.5, 0.75, 1, 1.25])
    expect(peak).toBe(1.25)
  })
})
