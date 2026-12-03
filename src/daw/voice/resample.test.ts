import { describe, expect, it } from 'vitest'
import { Resampler } from './resample'

describe('streaming resampler', () => {
  for (const [rateIn, rateOut] of [[32000, 48000], [48000, 44100], [32000, 44100]]) {
    it(`${rateIn} to ${rateOut} preserves a 1 kHz sine`, () => {
      const r = new Resampler(rateIn, rateOut), n = rateOut, count = r.need(n)
      const input = Float32Array.from({ length: count }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / rateIn))
      const out = new Float32Array(n)
      r.run(input, out, n, (i, y) => { out[i] = y })
      let err = 0
      // The zero-primed window delays the signal by three input samples.
      for (let i = 100; i < n; i++) err += (out[i] - Math.sin(2 * Math.PI * 1000 * (i / rateOut - 3 / rateIn))) ** 2
      expect(Math.sqrt(err / (n - 100))).toBeLessThan(1e-3)
    })
  }
  it('is bit-identical across block boundaries and consumes the expected input', () => {
    const frames = 128 * 10000, input = Float32Array.from({ length: frames }, (_, i) => Math.sin(i * 0.1))
    const one = new Resampler(32000, 48000), blocks = new Resampler(32000, 48000)
    const a = new Float32Array(frames), b = new Float32Array(frames)
    const count = one.need(frames)
    one.run(input.subarray(0, count), a, frames, (i, y) => { a[i] = y })
    let at = 0
    for (let pos = 0; pos < frames; pos += 128) {
      const n = blocks.need(128)
      blocks.run(input.subarray(at, at + n), b, 128, (i, y) => { b[pos + i] = y }); at += n
    }
    expect(Buffer.compare(Buffer.from(a.buffer), Buffer.from(b.buffer))).toBe(0)
    expect(Math.abs(at - frames * 32000 / 48000)).toBeLessThanOrEqual(1)
  })
})
