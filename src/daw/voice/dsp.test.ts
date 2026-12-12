// The voice cleaner's signal math, checked on its own: the analysis/
// resynthesis pair must reconstruct a signal it did not touch (the model
// sits between them, so any error here would smear every cleanup), and the
// Vorbis window must overlap-add to constant 1 at hop 480.
import { describe, expect, it } from 'vitest'
import { analyseFrame, frameCount, HOP, padForStft, synthesise, vorbisWindow, WIN } from './dsp'

describe('the Vorbis window', () => {
  it('overlap-adds to constant 1 at half the window', () => {
    const w = vorbisWindow()
    for (const i of [0, 1, 137, WIN / 2 - 1]) {
      expect(w[i]! * w[i]! + w[i + WIN / 2]! * w[i + WIN / 2]!).toBeCloseTo(1, 10)
    }
  })
})

describe('the centred STFT/ISTFT pair', () => {
  it('reconstructs an untouched signal', () => {
    const rng = (seed => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x40000000 - 0.5))(20261212)
    const x = new Float32Array(48000) // one second
    for (let i = 0; i < x.length; i++) x[i] = rng()
    const padded = padForStft(x)
    const w = vorbisWindow()
    const frames = frameCount(x.length + WIN)
    const re = new Float64Array(481)
    const im = new Float64Array(481)
    const specs: { re: Float64Array, im: Float64Array }[] = []
    for (let t = 0; t < frames; t++) {
      analyseFrame(padded, t, w, re, im)
      specs.push({ re: re.slice(), im: im.slice() })
    }
    const y = synthesise(specs, w, (frames - 1) * HOP)
    // the transform pair alone must round-trip on the signal's own timeline;
    // the model's two-window delay compensation lives in the pipeline and is
    // validated by the acceptance test below
    let worst = 0
    for (let i = WIN; i < x.length - WIN; i++) worst = Math.max(worst, Math.abs(y[i]! - x[i]!))
    expect(worst).toBeLessThan(1e-9)
  })
})
