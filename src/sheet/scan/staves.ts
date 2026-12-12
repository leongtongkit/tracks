// Staff lines from the ink, without a model: a staff line is the one thing on a page that is a long,
// thin, horizontal run of ink. Every row is scored by how much of it is covered by long ink runs; rows
// that score are lines, and five lines at one spacing are a staff.
// Ported from copisteria vision/page/staves.py and detect.py (Apache-2.0).

export interface Line { y: number; x0: number; x1: number; thickness: number; score: number }
export interface Staff { lines: Line[] }
export interface StaffMap { staves: Staff[]; spacing: number }

export const TARGET_SP = 10.6
const IMGSZ_MIN = 640, IMGSZ_MAX = 4096

export const staffSpacing = (s: Staff): number => (s.lines[4].y - s.lines[0].y) / 4

// The model's input size: the page is scaled so its staff space lands at TARGET_SP pixels.
// Ported from copisteria detect.py imgsz_for.
export function imgszFor(staffSpace: number, longSide: number, target = TARGET_SP): number {
  if (staffSpace <= 0) return 2048
  return Math.min(IMGSZ_MAX, Math.max(IMGSZ_MIN, Math.round(longSide * target / staffSpace / 32) * 32))
}

// numpy's round-half-even is not what Math.round does, but imgsz only differs on exact .5 ties.

function percentile(values: Float64Array, q: number): number {
  const a = Float64Array.from(values).sort()
  const pos = (a.length - 1) * q / 100, lo = Math.floor(pos), hi = Math.ceil(pos)
  return a[lo] + (a[hi] - a[lo]) * (pos - lo)
}

function median(v: number[]): number {
  const a = [...v].sort((x, y) => x - y), n = a.length
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2
}

// Not quite Otsu, on purpose: upstream's quirk (the upper mean divides by the count above t, floored at 1)
// is kept exactly, because the staff finder was tuned that way. On a page with pure white it gives 254.
export function otsu(gray: Uint8Array): number {
  const hist = new Float64Array(256)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  const total = gray.length
  const w0 = new Float64Array(256), s0 = new Float64Array(256), s1 = new Float64Array(256)
  let cw = 0, cs = 0
  for (let l = 0; l < 256; l++) { cw += hist[l]; cs += hist[l] * l; w0[l] = cw; s0[l] = cs }
  let rs = 0
  for (let l = 255; l >= 0; l--) { rs += hist[l] * l; s1[l] = rs }
  let best = -1, arg = 0
  for (let t = 0; t < 255; t++) {
    const w1t = total - w0[t]
    const m0 = s0[t] / Math.max(w0[t], 1)
    const m1 = s1[t + 1] / Math.max(total - w0[t + 1], 1)
    const between = w0[t] * w1t * (m0 - m1) ** 2
    if (between > best) { best = between; arg = t }
  }
  return arg
}

// Ink with horizontal gaps shorter than k filled: a pixel becomes ink when ink lies within k on both sides.
export function closeGaps(ink: Uint8Array, w: number, h: number, k: number): Uint8Array {
  if (k <= 0) return ink
  const out = new Uint8Array(ink.length)
  for (let y = 0; y < h; y++) {
    const o = y * w
    for (let x = 0; x < w; x++) {
      if (ink[o + x]) { out[o + x] = 1; continue }
      let l = false, r = false
      for (let s = 1; s <= k; s++) {
        if (x - s >= 0 && ink[o + x - s]) l = true
        if (x + s < w && ink[o + x + s]) r = true
      }
      if (l && r) out[o + x] = 1
    }
  }
  return out
}

// Per row: the share of the width covered by ink runs at least minRun long, and the x-extent of those runs.
export function longRunProfile(ink: Uint8Array, w: number, h: number, minRun: number) {
  const coverage = new Float64Array(h), x0 = new Int32Array(h).fill(w), x1 = new Int32Array(h)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let sum = 0, x = 0
    while (x < w) {
      if (!ink[o + x]) { x++; continue }
      const s = x
      while (x < w && ink[o + x]) x++
      if (x - s >= minRun) { sum += x - s; if (s < x0[y]) x0[y] = s; if (x > x1[y]) x1[y] = x }
    }
    coverage[y] = sum / w
  }
  return { coverage, x0, x1 }
}

export function findLines(coverage: Float64Array, x0: Int32Array, x1: Int32Array, minCover: number): Line[] {
  const lines: Line[] = []
  const n = coverage.length
  let y = 0
  while (y < n) {
    if (coverage[y] < minCover) { y++; continue }
    const s = y
    while (y < n && coverage[y] >= minCover) y++
    const e = y
    let ws = 0, wy = 0, mx = 0, a = Infinity, b = -Infinity
    for (let i = s; i < e; i++) { ws += coverage[i]; wy += i * coverage[i]; mx = Math.max(mx, coverage[i]); a = Math.min(a, x0[i]); b = Math.max(b, x1[i]) }
    lines.push({ y: wy / ws, x0: a, x1: b, thickness: e - s, score: mx })
  }
  return lines
}

// Two lines closer than `frac` of the typical gap are one line the cutoff cut in two.
export function joinSplitLines(lines: Line[], frac = 0.3): Line[] {
  if (lines.length < 2) return lines
  const typical = median(lines.slice(1).map((l, i) => l.y - lines[i].y))
  const out = [lines[0]]
  for (const line of lines.slice(1)) {
    const prev = out[out.length - 1]
    if (line.y - prev.y >= frac * typical) { out.push(line); continue }
    const w0 = prev.score * prev.thickness, w1 = line.score * line.thickness
    out[out.length - 1] = {
      y: (prev.y * w0 + line.y * w1) / (w0 + w1), x0: Math.min(prev.x0, line.x0), x1: Math.max(prev.x1, line.x1),
      thickness: prev.thickness + line.thickness, score: Math.max(prev.score, line.score),
    }
  }
  return out
}

function staffAt(ys: number[], top: number, sp: number, tol: number): number[] | null {
  const members = [top]
  for (let k = 1; k < 5; k++) {
    let m = -1, best = Infinity
    for (let i = top + 1; i < ys.length; i++) {
      const off = Math.abs(ys[i] - (ys[top] + k * sp))
      if (off < best) { best = off; m = i }
    }
    if (m < 0 || best > tol * sp) return null
    members.push(m)
  }
  return new Set(members).size === 5 ? members : null
}

export function groupStaves(lines: Line[], tol = 0.25): Staff[] {
  const ys = lines.map(l => l.y)
  if (ys.length < 5) return []
  const typical = median(ys.slice(1).map((y, i) => y - ys[i]))
  const found: { score: number; members: number[] }[] = []
  const seen = new Set<string>()
  for (let i = 0; i < ys.length; i++) {
    for (let j = i + 1; j < Math.min(i + 9, ys.length); j++) {
      for (let k = 1; k < 5; k++) {
        const sp = (ys[j] - ys[i]) / k
        if (!(sp >= 0.6 * typical && sp <= 1.5 * typical)) continue
        const members = staffAt(ys, i, sp, tol)
        if (!members) continue
        const key = members.join(',')
        if (seen.has(key)) continue
        seen.add(key)
        const run = members.map(m => lines[m])
        if (Math.min(...run.map(l => l.x1)) <= Math.max(...run.map(l => l.x0))) continue
        found.push({ score: run.reduce((a, l) => a + l.score, 0), members })
      }
    }
  }
  found.sort((a, b) => b.score - a.score) // stable, like upstream
  const used = new Set<number>(), staves: Staff[] = []
  for (const f of found) {
    if (f.members.some(m => used.has(m))) continue
    f.members.forEach(m => used.add(m))
    staves.push({ lines: f.members.map(m => lines[m]) })
  }
  return staves.sort((a, b) => a.lines[0].y - b.lines[0].y)
}

// The page's staff space: the median staff's (upper median, as upstream), 0 on a page without staves.
export function findStaves(gray: Uint8Array, w: number, h: number, minRunFrac = 0.05, relCover = 0.7, floorCover = 0.05, closePx = 2): StaffMap {
  const thr = otsu(gray)
  const raw = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) raw[i] = gray[i] < thr ? 1 : 0
  const ink = closeGaps(raw, w, h, closePx)
  const minRun = Math.max(8, Math.trunc(minRunFrac * w))
  const { coverage, x0, x1 } = longRunProfile(ink, w, h, minRun)
  const minCover = Math.max(floorCover, relCover * percentile(coverage, 95))
  const lines = joinSplitLines(findLines(coverage, x0, x1, minCover))
  const staves = groupStaves(lines)
  const sps = staves.map(staffSpacing).sort((a, b) => a - b)
  return { staves, spacing: sps.length ? sps[Math.floor(sps.length / 2)] : 0 }
}
