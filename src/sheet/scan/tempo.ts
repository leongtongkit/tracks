// The tempo printed above the first staff ("♩ = 100"), read without a model. The detector knows no
// digits, so this works on the ink: it looks for an equals sign with a number right after it and a
// note just before it, reads each digit by its likeness to stored digit shapes (digit-shapes.json,
// drawn from common score fonts by scripts/make-digit-shapes.ts), and turns "note = number" into
// quarter notes a minute. Anything it is unsure of gives null, and the score keeps the default tempo.
import type { Staff } from './staves'
import stored from './digit-shapes.json'

export const SHAPE_W = 12
export const SHAPE_H = 16
const SUB = 8 // samples per cell side
const MIN_LIKENESS = 0.75 // the best digit must look at least this much like one of its stored shapes
const MIN_MARGIN = 0.06 // and this much more than the best other digit
export const BPM_MIN = 40 // the editor's own tempo range
export const BPM_MAX = 240

type Ink = (x: number, y: number) => boolean

/** a glyph's box as a SHAPE_W x SHAPE_H grid of ink cover (0..1), scaled by its height and centred */
export function digitShape(ink: Ink, x0: number, y0: number, x1: number, y1: number): Float32Array {
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1
  const sy = bh / SHAPE_H
  const sx = Math.max(sy, bw / SHAPE_W) // only a glyph wider than the grid is squeezed
  const left = (x0 + x1 + 1) / 2 - (SHAPE_W / 2) * sx
  const out = new Float32Array(SHAPE_W * SHAPE_H)
  for (let cy = 0; cy < SHAPE_H; cy++) for (let cx = 0; cx < SHAPE_W; cx++) {
    let hit = 0
    for (let j = 0; j < SUB; j++) for (let i = 0; i < SUB; i++) {
      const x = Math.floor(left + (cx + (i + 0.5) / SUB) * sx), y = Math.floor(y0 + (cy + (j + 0.5) / SUB) * sy)
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && ink(x, y)) hit++
    }
    out[cy * SHAPE_W + cx] = hit / (SUB * SUB)
  }
  return out
}

/** how alike two shapes are: correlation, 1 for the same shape, 0 for unrelated ones */
export function likeness(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = a.length
  let ma = 0, mb = 0
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i] }
  ma /= n; mb /= n
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; ab += da * db; aa += da * da; bb += db * db }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}

/** a stored shape: one hex digit (0..f) of ink cover per cell */
export const encodeShape = (s: ArrayLike<number>): string => Array.from(s, v => Math.round(v * 15).toString(16)).join('')
const decodeShape = (hex: string): Float32Array => Float32Array.from(hex, c => parseInt(c, 16) / 15)

let shapes: Float32Array[][] | null = null
const storedShapes = (): Float32Array[][] => (shapes ??= (stored as { digits: string[][] }).digits.map(list => list.map(decodeShape)))

/** the digit a shape is, or null when no digit is clearly the best */
export function readDigit(shape: Float32Array): { digit: number; score: number; margin: number } | null {
  const best = storedShapes().map(list => Math.max(...list.map(s => likeness(shape, s))))
  const order = best.map((score, digit) => ({ digit, score })).sort((a, b) => b.score - a.score)
  const margin = order[0].score - order[1].score
  return order[0].score >= MIN_LIKENESS && margin >= MIN_MARGIN ? { ...order[0], margin } : null
}

interface Blob { id: number; x0: number; y0: number; x1: number; y1: number; n: number }
const bw = (b: Blob): number => b.x1 - b.x0 + 1
const bh = (b: Blob): number => b.y1 - b.y0 + 1

/** Otsu's threshold over the band's grey levels */
function threshold(gray: Uint8Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  const hist = new Float64Array(256)
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) hist[gray[y * w + x]]++
  let total = 0, sum = 0
  for (let i = 0; i < 256; i++) { total += hist[i]; sum += i * hist[i] }
  let wb = 0, sb = 0, best = -1, t = 128
  for (let i = 0; i < 256; i++) {
    wb += hist[i]; if (!wb) continue
    const wf = total - wb; if (!wf) break
    sb += i * hist[i]
    const between = wb * wf * (sb / wb - (sum - sb) / wf) ** 2
    if (between > best) { best = between; t = i }
  }
  return t + 0.5
}

/** the ink shapes (8-connected) of a band of the page */
function blobs(ink: Uint8Array, w: number, h: number): { label: Int32Array; list: Blob[] } {
  const label = new Int32Array(w * h).fill(-1)
  const list: Blob[] = []
  const stack: number[] = []
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || label[start] >= 0) continue
    const b: Blob = { id: list.length, x0: w, y0: h, x1: -1, y1: -1, n: 0 }
    label[start] = b.id
    stack.push(start)
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = (p - x) / w
      b.n++
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const q = ny * w + nx
        if (ink[q] && label[q] < 0) { label[q] = b.id; stack.push(q) }
      }
    }
    list.push(b)
  }
  return { label, list }
}

/** the note before the equals sign, as quarter notes per beat (a quarter 1, a half 2, a dotted quarter 1.5 …), or null */
function noteValue(note: Blob, dot: Blob | null, label: Int32Array, w: number): number | null {
  const rows: { a: number; b: number }[] = []
  for (let y = note.y0; y <= note.y1; y++) {
    let a = Infinity, b = -1
    for (let x = note.x0; x <= note.x1; x++) if (label[y * w + x] === note.id) { if (x < a) a = x; b = x }
    rows.push({ a, b })
  }
  const width = (r: { a: number; b: number }): number => (r.b >= r.a ? r.b - r.a + 1 : 0)
  const H = rows.length
  // the head is the wide part at the bottom (tempo notes have their stems up)
  const headW = Math.max(...rows.slice(Math.floor(H * 0.6)).map(width))
  let headTop = H // past the head's tapered bottom, then up its wide rows
  while (headTop > 0 && width(rows[headTop - 1]) < 0.45 * headW) headTop--
  while (headTop > 0 && width(rows[headTop - 1]) >= 0.45 * headW) headTop--
  const headH = H - headTop
  if (headH < 0.15 * H || headH > 0.6 * H) return null
  // a stem: the part above the head is thin (it may widen where it meets the head), apart from a flag near its top
  const stem = rows.slice(Math.floor(headTop * 0.5), headTop)
  if (!stem.length || stem.filter(r => width(r) > 0.35 * headW).length > 0.25 * stem.length) return null
  const flag = rows.slice(0, Math.floor(headTop * 0.5)).some(r => width(r) >= 0.45 * headW)
  // a hollow head (a half note) has paper inside it that does not reach the edge of its box
  const hx0 = Math.min(...rows.slice(headTop).map(r => r.a)), hx1 = Math.max(...rows.slice(headTop).map(r => r.b))
  const hy0 = note.y0 + headTop, hy1 = note.y1, hw = hx1 - hx0 + 1, hh = hy1 - hy0 + 1
  const reach = new Uint8Array(hw * hh)
  const stack: number[] = []
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    if ((x === 0 || y === 0 || x === hw - 1 || y === hh - 1) && label[(hy0 + y) * w + hx0 + x] !== note.id) { reach[y * hw + x] = 1; stack.push(y * hw + x) }
  }
  while (stack.length) {
    const p = stack.pop()!, x = p % hw, y = (p - x) / hw
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy
      if (nx < 0 || ny < 0 || nx >= hw || ny >= hh) continue
      const q = ny * hw + nx
      if (!reach[q] && label[(hy0 + ny) * w + hx0 + nx] !== note.id) { reach[q] = 1; stack.push(q) }
    }
  }
  let hole = 0
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) if (!reach[y * hw + x] && label[(hy0 + y) * w + hx0 + x] !== note.id) hole++
  const hollow = hole >= Math.max(2, 0.06 * hw * hh)
  if (hollow && flag) return null
  const value = hollow ? 2 : flag ? 0.5 : 1
  if (!dot) return value
  const dy = (dot.y0 + dot.y1) / 2
  return dy >= hy0 - 0.3 * hh && dy <= hy1 + 0.3 * hh ? value * 1.5 : null
}

/**
 * The printed tempo as quarter notes a minute, read from the band above the first staff, or null
 * when no tempo is printed there or it cannot be read for sure. `spacing` is the staff space in pixels.
 */
export function readTempo(gray: Uint8Array, w: number, h: number, staff: Staff, spacing: number): number | null {
  const sp = spacing, top = staff.lines[0].y
  const left = Math.min(...staff.lines.map(l => l.x0)), right = Math.max(...staff.lines.map(l => l.x1))
  const x0 = Math.max(0, Math.floor(left - 2 * sp)), x1 = Math.min(w - 1, Math.ceil(left + 0.6 * (right - left)))
  const y0 = Math.max(0, Math.floor(top - 7 * sp)), y1 = Math.min(h - 1, Math.floor(top - 0.4 * sp))
  if (sp <= 0 || y1 - y0 < 2 * sp || x1 <= x0) return null
  const W = x1 - x0 + 1, H = y1 - y0 + 1
  const t = threshold(gray, w, x0, y0, x1, y1)
  const ink = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ink[y * W + x] = gray[(y0 + y) * w + x0 + x] < t ? 1 : 0
  const { label, list } = blobs(ink, W, H)
  const shapes = list.filter(b => b.n >= 3)
  const bars = shapes.filter(b => bw(b) >= 0.3 * sp && bw(b) <= 3 * sp && bh(b) <= 0.45 * sp && b.n >= 0.6 * bw(b) * bh(b))

  for (const a of bars) for (const b of bars) {
    // an equals sign: two like bars, one just above the other
    const gap = b.y0 - a.y1 - 1
    if (a === b || gap < 1 || gap > 1.2 * sp) continue
    const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1
    if (overlap < 0.7 * Math.max(bw(a), bw(b)) || Math.abs(bw(a) - bw(b)) > 0.3 * Math.max(bw(a), bw(b))) continue
    const eq = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: a.y0, y1: b.y1 }
    const eqW = eq.x1 - eq.x0 + 1, eqMid = (eq.y0 + eq.y1) / 2
    // the number: digits of one height on one line, starting just after the sign (only shapes that cross its line count)
    const after = shapes.filter(c => c.x0 > eq.x1 && c.y0 < eqMid && c.y1 > eqMid && c !== a && c !== b).sort((p, q) => p.x0 - q.x0)
    const first = after[0]
    if (!first || first.x0 - eq.x1 > Math.max(1.5 * sp, 1.2 * eqW) || !(first.y0 < eqMid && eqMid < first.y1)) continue
    const dh = bh(first)
    if (dh < 0.7 * sp || dh > 3.5 * sp || eqW < 0.4 * dh || eqW > 1.6 * dh || eq.y1 - eq.y0 + 1 > 0.8 * dh) continue
    const digits = [first]
    for (const c of after.slice(1)) {
      const prev = digits[digits.length - 1]
      if (bw(c) < 0.2 * dh && bh(c) < 0.2 * dh && c.x0 - prev.x1 < 0.5 * dh) continue // a speck
      if (c.x0 - prev.x1 > 0.5 * dh || c.x0 < prev.x1 - 1 || Math.abs(bh(c) - dh) > 0.15 * dh || Math.abs(c.y1 - first.y1) > 0.12 * dh) break
      digits.push(c)
    }
    if (digits.length < 2 || digits.length > 3 || digits.some(d => bw(d) > dh)) continue
    let value = 0
    for (const d of digits) {
      const r = readDigit(digitShape((x, y) => label[y * W + x] === d.id, d.x0, d.y0, d.x1, d.y1))
      if (!r) return null
      value = value * 10 + r.digit
    }
    if (value < 10) return null // a leading zero is not a tempo
    // the note: the nearest shape before the sign that stands on the digits' line, with maybe a dot between
    const before = shapes.filter(c => c.x1 < eq.x0 && eq.x0 - c.x1 <= 1.5 * dh && c !== a && c !== b).sort((p, q) => q.x1 - p.x1)
    let dot: Blob | null = null, note: Blob | null = null
    for (const c of before) {
      const small = bw(c) <= 0.35 * dh && bh(c) <= 0.35 * dh
      if (small && !dot && !note && bw(c) >= 0.06 * dh && bh(c) >= 0.06 * dh && bw(c) <= 2 * bh(c) && bh(c) <= 2 * bw(c)) { dot = c; continue }
      if (small) continue
      note = c
      break
    }
    if (!note || bh(note) < 0.8 * dh || bh(note) > 2.5 * dh || Math.abs(note.y1 - first.y1) > 0.4 * dh) return null
    if (dot && dot.x0 <= note.x1) dot = null
    const beat = noteValue(note, dot, label, W)
    if (beat === null) return null
    const bpm = Math.round(value * beat)
    return bpm >= BPM_MIN && bpm <= BPM_MAX ? bpm : null
  }
  return null
}
