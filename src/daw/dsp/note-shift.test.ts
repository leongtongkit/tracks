import { describe, expect, it } from 'vitest'
import { detectPitch, midiOf } from './autotune'
import { findSungNotes, renderNoteMoves, type SungNote } from './note-shift'
import { sungLine } from './test-sung-line'

const sing = (rate: number, notes: number[], opts: { gap?: number; sharp?: [number, number] } = {}): Float32Array => sungLine(rate, notes, opts)

const MELODY = [57, 60, 62, 64, 62]
// pitch per frame, the way the editor reads it (one value per 512 samples where a note sounds)
function pitchAt(x: Float32Array, rate: number, at: number): number {
  const f = detectPitch(x, at, 2048, rate)
  return f > 0 ? midiOf(f) : 0
}
const middle = (n: SungNote): number[] => {
  const out: number[] = []
  const q = (n.end - n.start) / 4
  for (let at = n.start + q; at + 2048 < n.end - q; at += 512) out.push(Math.round(at))
  return out
}
const med = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1]
const maxJump = (x: Float32Array, from: number, to: number): number => {
  let m = 0
  for (let i = Math.max(1, from); i < Math.min(x.length, to); i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]))
  return m
}

for (const rate of [44100, 48000]) {
  for (const gap of [0.06, 0]) {
    describe(`a sung line at ${rate} Hz${gap ? '' : ', legato'}`, () => {
      const clean = sing(rate, MELODY, { gap })
      const off = sing(rate, MELODY, { gap, sharp: [2, 100] })

      it('splits into its notes at the sung pitches', () => {
        const notes = findSungNotes([off], rate)
        expect(notes.map(n => Math.round(n.pitch))).toEqual([57, 60, 63, 64, 62])
        notes.forEach((n, i) => {
          const start = (0.15 + i * (0.36 + gap)) * rate
          expect(Math.abs(n.start - start) / rate).toBeLessThan(0.04)
          expect(Math.abs(n.end - (start + 0.36 * rate)) / rate).toBeLessThan(0.04)
          expect(Math.abs(n.pitch - (i === 2 ? 63 : MELODY[i]))).toBeLessThan(0.1)
        })
      })

      it('moves the sharp note back onto the clean take and leaves the rest as it was', () => {
        const notes = findSungNotes([off], rate)
        const target = notes[2]
        const [fixed] = renderNoteMoves([off], rate, [{ start: target.start, end: target.end, cents: -100 }])
        expect(fixed.length).toBe(off.length)
        // the moved note: within 10 cents of the clean take, frame by frame (median) and at worst
        const diffs = middle(target).map(at => 100 * (pitchAt(fixed, rate, at) - pitchAt(clean, rate, at)))
        expect(Math.abs(med(diffs))).toBeLessThan(10)
        expect(Math.max(...diffs.map(Math.abs))).toBeLessThan(25)
        // every other note: within 5 cents of the clean take
        notes.forEach((n, i) => {
          if (i === 2) return
          for (const at of middle(n)) expect(Math.abs(100 * (pitchAt(fixed, rate, at) - pitchAt(clean, rate, at)))).toBeLessThan(5)
        })
        // far from the moved note the take is the original, sample for sample
        let same = 0
        for (let i = 0; i < notes[0].end; i++) if (fixed[i] === off[i]) same++
        expect(same).toBe(Math.floor(notes[0].end))
        for (let i = notes[4].start; i < off.length; i++) expect(fixed[i]).toBe(off[i])
      })

      it('joins the moved note to the take without a click', () => {
        const notes = findSungNotes([off], rate)
        const target = notes[2]
        const [fixed] = renderNoteMoves([off], rate, [{ start: target.start, end: target.end, cents: -100 }])
        // the joins: the first and last samples that differ from the original
        const differs = (x: Float32Array, i: number): boolean => Math.abs(x[i] - off[i]) > 1e-6
        let first = -1
        let last = -1
        for (let i = 0; i < off.length; i++) {
          if (differs(fixed, i)) {
            if (first < 0) first = i
            last = i
          }
        }
        expect(first).toBeGreaterThan(notes[1].start)
        expect(last).toBeLessThan(notes[3].end)
        // a click is a jump bigger than anything the singing itself has nearby: the clean take's largest jump
        // across the notes on either side of the moved one
        const w = Math.round(0.01 * rate)
        const clean3 = maxJump(clean, notes[1].start, notes[3].end)
        for (const join of [first, last]) expect(maxJump(fixed, join - w, join + w), `join at ${(join / rate).toFixed(3)} s`).toBeLessThanOrEqual(clean3)
        // negative control: pasting the shifted note in with hard cuts (no crossfade) is caught as a click
        const cut = off.slice()
        const c0 = Math.round(target.start + 0.1 * rate)
        const c1 = Math.round(target.end - 0.1 * rate)
        cut.set(fixed.subarray(c0, c1), c0)
        expect(Math.max(maxJump(cut, c0 - w, c0 + w), maxJump(cut, c1 - w, c1 + w))).toBeGreaterThan(clean3)
      })
    })
  }
}

describe('notes', () => {
  const rate = 44100
  it('a stereo take moves both sides the same way', () => {
    const left = sing(rate, MELODY, { sharp: [1, 100] })
    const right = left.map(v => v * 0.5)
    const n = findSungNotes([left, right], rate)[1]
    const [l, r] = renderNoteMoves([left, right], rate, [{ start: n.start, end: n.end, cents: -100 }])
    for (let i = 0; i < l.length; i++) expect(Math.abs(r[i] - l[i] * 0.5)).toBeLessThan(1e-5)
  })

  it('every move renders from the original, so the result does not depend on the order or on earlier moves', () => {
    const off = sing(rate, MELODY, { sharp: [3, -100] })
    const notes = findSungNotes([off], rate)
    const a = { start: notes[1].start, end: notes[1].end, cents: 200 }
    const b = { start: notes[3].start, end: notes[3].end, cents: 100 }
    const [ab] = renderNoteMoves([off], rate, [a, b])
    const [ba] = renderNoteMoves([off], rate, [b, a])
    expect(ab).toEqual(ba)
    expect(renderNoteMoves([off], rate, [])[0]).toEqual(off)
    expect(renderNoteMoves([off], rate, [{ ...a, cents: 0 }])[0]).toEqual(off)
  })

  it('a scoop into a note, vibrato and glides between notes do not make notes of their own', () => {
    // A3 C4 E4 D4, 0.4 s each, joined by 80 ms glides, a scoop up into the first, vibrato 5.5 Hz ±35 cents
    const line = [57, 60, 64, 62]
    const lead = 0.15
    const len = 0.4
    const glide = 0.08
    for (const r of [44100, 48000]) {
      const x = new Float32Array(Math.round((lead + line.length * len + 0.2) * r))
      let phase = 0
      for (let i = 0; i < x.length; i++) {
        const t = i / r - lead
        if (t < 0 || t >= line.length * len) continue
        const k = Math.floor(t / len)
        const u = t - k * len
        let midi = line[k]
        if (k === 0 && u < 0.07) midi = line[0] - 1.2 + (1.2 * u) / 0.07
        if (k > 0 && u < glide) midi = line[k - 1] + ((line[k] - line[k - 1]) * u) / glide
        midi += 0.35 * Math.sin(2 * Math.PI * 5.5 * t)
        phase += (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12)) / r
        const env = Math.min(1, t / 0.02, (line.length * len - t) / 0.03)
        x[i] = env * (0.45 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase))
      }
      const notes = findSungNotes([x], r)
      expect(notes.map(n => Math.round(n.pitch))).toEqual(line)
      // each within 10 cents of its note (a part-swing of vibrato in 0.4 s keeps it from exact)
      notes.forEach((n, i) => expect(Math.abs(n.pitch - line[i]), `${r} Hz note ${i}`).toBeLessThan(0.1))
      expect(Math.abs(notes[0].start / r - lead)).toBeLessThan(0.04) // the scoop is part of the first note
    }
  })

  it('noise, silence and a too-short clip have no notes', () => {
    let seed = 7
    const noise = new Float32Array(rate * 2).map(() => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.6)
    expect(findSungNotes([noise], rate)).toEqual([])
    expect(findSungNotes([new Float32Array(rate)], rate)).toEqual([])
    expect(findSungNotes([new Float32Array(1000).fill(0.3)], rate)).toEqual([])
  })
})
