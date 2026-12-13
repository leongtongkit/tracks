import { describe, expect, it, vi } from 'vitest'
import { LiveOutbox, SlipWatch } from './live-client'

describe('LiveOutbox', () => {
  it('drops the oldest regular move on overflow and logs it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const outbox = new LiveOutbox()
      for (let i = 0; i < 201; i++) outbox.add({ type: 'volume', value: i })
      const sent: Record<string, unknown>[] = []
      outbox.flush(message => sent.push(message))
      expect(sent).toHaveLength(200)
      expect(sent.map(message => message.value)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1))
      expect(error).toHaveBeenCalledTimes(1)
    } finally { error.mockRestore() }
  })

  it('retains the newest loop per slot and flushes moves before loops', () => {
    const outbox = new LiveOutbox()
    outbox.add({ type: 'loop', slot: 'a:0', version: 1 })
    outbox.add({ type: 'loop', slot: 'b:0', version: 1 })
    outbox.add({ type: 'volume', value: 2 })
    outbox.add({ type: 'loop', slot: 'a:0', version: 2 })
    const sent: Record<string, unknown>[] = []
    outbox.flush(message => sent.push(message))
    expect(sent).toEqual([
      { type: 'volume', value: 2 },
      { type: 'loop', slot: 'a:0', version: 2 },
      { type: 'loop', slot: 'b:0', version: 1 },
    ])
    outbox.flush(message => sent.push(message))
    expect(sent).toHaveLength(3)
  })
})

describe('the performer slip watch', () => {
  // 120 BPM: two beats a second; one reading every quarter second
  const run = (watch: SlipWatch, from: number, to: number, beatAt: (ms: number) => number) => {
    const sends: [number, number][] = []
    for (let ms = from; ms <= to; ms += 250) { const beat = watch.read(ms, beatAt(ms), 120); if (beat !== null) { sends.push([ms, beat]); watch.anchor(ms, beat) } }
    return sends
  }
  it('sends nothing while the audio clock keeps time, even read through a noisy audio clock', () => {
    const watch = new SlipWatch(); watch.anchor(0, 0)
    expect(run(watch, 250, 600_000, (ms) => ms / 500 + (Math.sin(ms) * 0.008))).toEqual([]) // +-4 ms of block noise
  })
  it('re-anchors within 2.5 s of a 50 ms stall, on the beat the clock really reads, then goes quiet', () => {
    const watch = new SlipWatch(); watch.anchor(0, 0)
    const sends = run(watch, 250, 120_000, (ms) => (ms < 30_000 ? ms : ms - 50) / 500)
    expect(sends).toHaveLength(1)
    expect(sends[0][0]).toBeGreaterThan(30_000); expect(sends[0][0]).toBeLessThanOrEqual(32_500)
    expect(sends[0][1]).toBeCloseTo((sends[0][0] - 50) / 500, 6)
  })
  it('ignores a single stray reading', () => {
    const watch = new SlipWatch(); watch.anchor(0, 0)
    expect(run(watch, 250, 60_000, (ms) => (ms === 20_000 ? ms - 200 : ms) / 500)).toEqual([])
  })
})
