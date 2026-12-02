// A short synthesized melody for the note finder's tests: C4 E4 G4 C5 G4 E4, half a second each,
// after 0.3 s of silence, as plucked tones with four harmonics, at the model's 22,050 Hz.
// Its expected notes come from Spotify's own Python basic-pitch run on these exact samples.
import { SAMPLE_RATE } from './basic-pitch'

export const MELODY = [60, 64, 67, 72, 67, 64]

export function testMelody(): Float32Array {
  const lead = 0.3
  const len = 0.5
  const out = new Float32Array(Math.round((lead + MELODY.length * len + 0.4) * SAMPLE_RATE))
  MELODY.forEach((midi, n) => {
    const hz = 440 * 2 ** ((midi - 69) / 12)
    const i0 = Math.round((lead + n * len) * SAMPLE_RATE)
    const count = Math.round(len * SAMPLE_RATE)
    for (let i = 0; i < count; i++) {
      const t = i / SAMPLE_RATE
      const env = Math.min(1, t / 0.01) * Math.exp(-3 * t) * Math.min(1, (count - i) / (0.02 * SAMPLE_RATE))
      let s = 0
      for (let h = 1; h <= 4; h++) s += Math.sin(2 * Math.PI * hz * h * t) / h
      out[i0 + i] += 0.3 * env * s
    }
  })
  return out
}
