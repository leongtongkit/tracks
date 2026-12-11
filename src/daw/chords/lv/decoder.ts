// Ported from the LV-Chordia JavaScript runtime (MIT, Music X Lab; see
// src/vendor/lv-chordia/README.md). Verified LV XHMM port; the raw interval
// variant preserves the native delta_time multiplication before rounding.
const f = Math.fround

export interface ChordTemplateEntry { array: number[], name: string }
export type RawChord = [number, number, string]

export function decodeRaw(probs: Float32Array[], shapes: [number, number][], template: ChordTemplateEntry[]): RawChord[] {
  const valid = template.filter(({ array: a }) => a.every((v, i) => v < shapes[i]![1]!))
  const n = shapes[0]![0]!, nc = valid.length, back = new Int32Array(n * nc)
  let prev = new Float32Array(nc), curr = new Float32Array(nc), best = 0
  const obs = (t: number, c: number): number => {
    const a = valid[c]!.array
    let v = f(Math.log(probs[0]![t * shapes[0]![1]! + a[0]!]!))
    if (a[1]! >= -1) { v = f(v + f(Math.log(probs[1]![t * shapes[1]![1]! + a[1]! + 1]!))) }
    for (let j = 2; j < 6; j++) if (a[j]! >= 0) v = f(v + f(Math.log(probs[j]![t * shapes[j]![1]! + a[j]!]!)))
    return v
  }
  for (let c = 0; c < nc; c++) prev[c] = c === 0 ? obs(0, c) : -Infinity
  for (let t = 1; t < n; t++) {
    const change = f(prev[best]! - 30)
    let nextBest = 0
    for (let c = 0; c < nc; c++) {
      const same = prev[c]!
      curr[c] = f(Math.max(same, change) + obs(t, c))
      back[t * nc + c] = same > change ? c : best
      if (curr[c]! > curr[nextBest]!) nextBest = c
    }
    ;[prev, curr] = [curr, prev]
    best = nextBest
  }
  const labels = new Int32Array(n)
  labels[n - 1] = best
  for (let t = n - 2; t >= 0; t--) labels[t] = back[(t + 1) * nc + labels[t + 1]!]!
  const output: RawChord[] = []
  let start = 0
  for (let t = 0; t < n; t++) if (t + 1 === n || labels[t + 1] !== labels[t]) { output.push([start * (512 / 22050), (t + 1) * (512 / 22050), valid[labels[t]!]!.name]); start = t + 1 }
  return output
}
