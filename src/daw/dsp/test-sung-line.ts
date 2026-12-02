// A sung-like line for the note editor's tests: each note a few harmonics with a soft start and end, short
// breaths between notes (or none: legato). `sharp: [index, cents]` sings one note off by that many cents.
export const SUNG = [57, 60, 62, 64, 62] // A3 C4 D4 E4 D4
export const LEAD = 0.15 // seconds before the first note
export const NOTE = 0.36 // seconds each note lasts

export function sungLine(rate: number, notes = SUNG, opts: { gap?: number; sharp?: [number, number] } = {}): Float32Array {
  const gap = opts.gap ?? 0.06
  const out = new Float32Array(Math.ceil(rate * (LEAD + notes.length * (NOTE + gap) + 0.2)))
  let phase = 0
  notes.forEach((midi, n) => {
    const cents = opts.sharp && opts.sharp[0] === n ? opts.sharp[1] : 0
    const f = 440 * 2 ** ((midi - 69 + cents / 100) / 12)
    const s0 = Math.round(rate * (LEAD + n * (NOTE + gap)))
    const len = Math.round(rate * NOTE)
    for (let i = 0; i < len; i++) {
      const t = i / rate
      const env = Math.min(1, t / 0.02, (NOTE - t) / 0.03)
      phase += (2 * Math.PI * f) / rate
      out[s0 + i] = env * (0.45 * Math.sin(phase) + 0.2 * Math.sin(2 * phase + 0.3) + 0.1 * Math.sin(3 * phase + 1.1) + 0.05 * Math.sin(4 * phase))
    }
  })
  return out
}
