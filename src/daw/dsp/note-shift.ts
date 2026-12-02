// Single sung notes: find the notes of one voice in a take, and move chosen notes up or down by
// re-rendering only their stretch of the take with the autotune grain shifter. Outside a moved
// stretch every sample stays the original. Pure Float32Array math, unit-tested in node.

import { CORR_N, decimate, DECIM, detectPitch, FRAME, GHOP, GRAIN, grainPlan, HOP, midiOf, renderGrains, SEARCH_W } from './autotune'

/** A note found in a take: its span in samples and its pitch (MIDI, fractional: the centre of its frames). */
export interface SungNote { start: number; end: number; pitch: number }
/** A note to move: its span in samples and how far, in cents. */
export interface NoteMove { start: number; end: number; cents: number }

const SPLIT = 0.6 // semitones away from the note's own pitch that start a new note
const MIN_FRAMES = 5 // shortest note, in analysis frames (about 50 ms)
const GLIDE_SEC = 0.1 // a stretch shorter than this, right next to a note, is a slide into or out of it
const NEAR_SEC = 0.08 // how close "right next to" is
const GATE_DB = -40 // frames this far below the loudest one count as silence
const XF_SEC = 0.012 // the crossfade back to the original take
const SEARCH_SEC = 0.25 // how far past a moved note to look for the least audible place to cross back
const LEAD = 2 * GRAIN // unshifted lead-in, so the shifter starts out reading the original as it is

export function mix(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]
  const out = new Float32Array(channels[0]?.length ?? 0)
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length
  return out
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/** A note's pitch: the mean of its middle, away from the slides into and out of it, where vibrato swings
 * average out (a median leans toward a part-swing), leaving out odd frames. */
function centre(frames: number[]): number {
  const m = median(frames)
  const cut = Math.floor(frames.length * 0.2)
  const mid = frames.slice(cut, frames.length - cut).filter(p => Math.abs(p - m) < SPLIT)
  return mid.length ? mid.reduce((a, b) => a + b, 0) / mid.length : m
}

/** The notes of one voice, in order. Noise, silence and chords give none. */
export function findSungNotes(channels: Float32Array[], rate: number): SungNote[] {
  const mono = mix(channels)
  if (mono.length < FRAME * 2) return []
  const frames = Math.floor((mono.length - FRAME) / HOP) + 1
  const level = new Float32Array(frames)
  let loudest = 0
  for (let k = 0; k < frames; k++) {
    let sum = 0
    for (let i = k * HOP; i < k * HOP + FRAME; i++) sum += mono[i] * mono[i]
    level[k] = Math.sqrt(sum / FRAME)
    loudest = Math.max(loudest, level[k])
  }
  if (loudest < 1e-4) return []
  const gate = loudest * 10 ** (GATE_DB / 20)
  const dec = decimate(mono)
  const pitch = new Float32Array(frames) // 0 = no clear pitch
  for (let k = 0; k < frames; k++) {
    if (level[k] < gate) continue
    const f = detectPitch(dec, (k * HOP) / DECIM, FRAME / DECIM, rate / DECIM)
    if (f > 0) pitch[k] = midiOf(f)
  }

  // runs of frames near the same pitch
  type Run = { first: number; last: number; frames: number[] }
  const runs: Run[] = []
  let run = null as Run | null
  // the note's own pitch so far (its recent frames, so a slow glide still reads as one note)
  const own = (r: Run): number => median(r.frames.slice(-32))
  for (let k = 0; k < frames; k++) {
    const p = pitch[k]
    if (p > 0 && run && Math.abs(p - own(run)) < SPLIT) {
      run.frames.push(p)
      run.last = k
      continue
    }
    // one odd frame inside a note (an octave slip, a consonant) does not end it when the next frame goes on
    if (run && k + 1 < frames && pitch[k + 1] > 0 && Math.abs(pitch[k + 1] - own(run)) < SPLIT) continue
    if (run && run.frames.length >= MIN_FRAMES) runs.push(run)
    run = p > 0 ? { first: k, last: k, frames: [p] } : null
  }
  if (run && run.frames.length >= MIN_FRAMES) runs.push(run)

  // a note split at its own start (a scoop, vibrato before its pitch had settled) joins back up
  for (let i = runs.length - 1; i > 0; i--) {
    const a = runs[i - 1]
    const b = runs[i]
    if (b.first - a.last <= 1 && Math.abs(median(a.frames) - median(b.frames)) < SPLIT) {
      a.last = b.last
      a.frames.push(...b.frames)
      runs.splice(i, 1)
    }
  }
  // a short slide from one note into the next is part of the nearer of the two in pitch, not a note of its own
  const glide = Math.round((GLIDE_SEC * rate) / HOP)
  const near = Math.round((NEAR_SEC * rate) / HOP)
  const span = (r: Run): number => r.last - r.first + 1
  const gap = (i: number, j: number): number => (j < i ? runs[i].first - runs[j].last : runs[j].first - runs[i].last)
  const sides = (i: number): number[] => [i - 1, i + 1].filter(j => j >= 0 && j < runs.length && gap(i, j) <= near)
  for (;;) {
    let pick = -1
    runs.forEach((r, i) => {
      if (span(r) < glide && sides(i).length && (pick < 0 || span(r) < span(runs[pick]))) pick = i
    })
    if (pick < 0) break
    const r = runs[pick]
    const p = median(r.frames)
    const into = runs[sides(pick).reduce((a, b) => (Math.abs(median(runs[b].frames) - p) < Math.abs(median(runs[a].frames) - p) ? b : a))]
    into.first = Math.min(into.first, r.first)
    into.last = Math.max(into.last, r.last)
    runs.splice(pick, 1)
  }

  return runs.map(r => ({
    start: Math.max(0, r.first * HOP + FRAME / 2 - HOP / 2),
    end: Math.min(mono.length, r.last * HOP + FRAME / 2 + HOP / 2),
    pitch: centre(r.frames),
  }))
}

/** Of the read positions within reach of the timeline `pos` that carry on the waveform at `from` (the read
 * head's own next position), the nearest to `pos`. */
function rejoin(x: Float32Array, from: number, pos: number): number {
  const t0 = Math.max(0, Math.min(x.length - CORR_N - 1, Math.round(from)))
  const lo = Math.max(0, pos - SEARCH_W)
  const hi = Math.min(x.length - CORR_N - 1, pos + SEARCH_W)
  if (hi < lo) return from
  const c = new Float32Array(hi - lo + 1)
  let best = -Infinity
  for (let cand = lo; cand <= hi; cand++) {
    let num = 0
    let da = 0
    let db = 0
    for (let i = 0; i < CORR_N; i++) {
      const p = x[t0 + i]
      const q = x[cand + i]
      num += p * q
      da += p * p
      db += q * q
    }
    c[cand - lo] = num / Math.sqrt(da * db + 1e-12)
    best = Math.max(best, c[cand - lo])
  }
  let pick = from
  let dist = Infinity
  for (let i = 0; i < c.length; i++) {
    const peak = (i === 0 || c[i] >= c[i - 1]) && (i === c.length - 1 || c[i] >= c[i + 1])
    if (peak && c[i] >= best - 0.05 && Math.abs(lo + i - pos) < dist) {
      dist = Math.abs(lo + i - pos)
      pick = lo + i
    }
  }
  return pick
}

/** The take with each move applied. Every move renders from `channels` (the original), so moves never stack up. */
export function renderNoteMoves(channels: Float32Array[], rate: number, moves: NoteMove[]): Float32Array[] {
  const len = channels[0]?.length ?? 0
  const out = channels.map(c => c.slice())
  const live = moves.filter(m => m.cents !== 0 && m.end > m.start).sort((a, b) => a.start - b.start)
  if (!live.length || len < FRAME * 2) return out
  const xf = Math.max(64, Math.round(XF_SEC * rate))
  const search = Math.round(SEARCH_SEC * rate)
  const tail = 2 * GRAIN + search + xf // after a moved note: shifted grains run out, then the search, then the crossfade

  // moves close together share one stretch: one read-head path and one way back
  const groups: { moves: NoteMove[]; end: number }[] = []
  for (const m of live) {
    const g = groups[groups.length - 1]
    if (g && m.start - g.end < tail + LEAD) {
      g.moves.push(m)
      g.end = Math.max(g.end, m.end)
    } else groups.push({ moves: [m], end: m.end })
  }

  for (const group of groups) {
    const a = Math.max(0, group.moves[0].start - LEAD)
    const b = Math.min(len, group.end + tail + GRAIN)
    const ratioAt = (pos: number): number => {
      const centre = a + pos + GHOP
      const m = group.moves.find(n => centre >= n.start && centre < n.end)
      return m ? 2 ** (m.cents / 1200) : 1
    }
    const mono = mix(channels.map(c => c.subarray(a, b)))
    const plan = grainPlan(mono, ratioAt)
    let g0 = -1
    let g1 = -1
    plan.ratio.forEach((r, g) => {
      if (r !== 1) {
        if (g0 < 0) g0 = g
        g1 = g
      }
    })
    if (g0 < 0) continue
    // after the last moved grain the read head picks the take up again as close to the timeline as the waveform
    // allows, so what follows the note is at most half a period early or late until the crossfade back
    if (g1 + 1 < plan.src.length) {
      const s = rejoin(mono, plan.src[g1 + 1], (g1 + 1) * GHOP)
      for (let g = g1 + 1; g < plan.src.length; g++) plan.src[g] = s + (g - g1 - 1) * GHOP
    }
    const shifted = channels.map(c => renderGrains(c.subarray(a, b), plan))
    // before grain g0 every grain read the original as it is, so the shifted take joins it there without a seam
    const join = a + g0 * GHOP
    // from `from` on every grain reads at ratio 1 again; cross back where the two differ least
    const from = Math.min(len, a + (g1 + 2) * GHOP)
    const to = Math.max(from, Math.min(from + search, b - GRAIN - xf))
    const fadeLen = Math.min(xf, len - from)
    let at = from
    if (b - GRAIN - xf > from) {
      let best = Infinity
      const sm = mix(shifted)
      const om = mix(channels)
      for (let q = from; q <= to; q += 16) {
        let d = 0
        for (let i = 0; i < xf; i++) d += (sm[q - a + i] - om[q + i]) ** 2
        if (d < best) {
          best = d
          at = q
        }
      }
    }
    const n = Math.min(fadeLen, len - at)
    shifted.forEach((s, c) => {
      const o = out[c]
      for (let i = join; i < at; i++) o[i] = s[i - a]
      for (let i = 0; i < n; i++) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / n)
        o[at + i] = s[at + i - a] * (1 - w) + channels[c][at + i] * w
      }
    })
  }
  return out
}
