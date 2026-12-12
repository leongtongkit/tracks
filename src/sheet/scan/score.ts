// The exit-bar scorer: how much of the printed melody a reading got right.
export interface ScoreItem { midi?: number; rest?: boolean; sixteenths: number }

// Edit-distance alignment of the read items against the expected ones (a match costs 0 when pitch
// and length agree, 0.5 when only one does, a skip costs 1). pitch = share of expected notes aligned to a
// read note with the same midi; duration = share of expected notes and rests aligned with the same length.
export function scoreReading(read: ScoreItem[], expected: ScoreItem[]): { pitch: number; duration: number; aligned: number } {
  const n = expected.length, m = read.length
  const same = (a: ScoreItem, b: ScoreItem) => !!a.rest === !!b.rest && (a.rest || a.midi === b.midi)
  const cost = (a: ScoreItem, b: ScoreItem) => (same(a, b) ? 0 : 0.5) + (a.sixteenths === b.sixteenths ? 0 : 0.5)
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = 1; i <= n; i++) d[i][0] = i
  for (let j = 1; j <= m; j++) d[0][j] = j
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + Math.min(1, cost(expected[i - 1], read[j - 1]) * 1.01))
  }
  let i = n, j = m, aligned = 0, pitchOk = 0, durOk = 0
  const notes = expected.filter(e => !e.rest).length
  while (i > 0 && j > 0) {
    const c = Math.min(1, cost(expected[i - 1], read[j - 1]) * 1.01)
    if (Math.abs(d[i][j] - (d[i - 1][j - 1] + c)) < 1e-9) {
      const e = expected[i - 1], r = read[j - 1]
      if (cost(e, r) < 1) {
        aligned++
        if (!e.rest && !r.rest && e.midi === r.midi) pitchOk++
        if (e.sixteenths === r.sixteenths && !!e.rest === !!r.rest) durOk++
      }
      i--; j--
    } else if (Math.abs(d[i][j] - (d[i - 1][j] + 1)) < 1e-9) i--
    else j--
  }
  return { pitch: notes ? pitchOk / notes : 0, duration: n ? durOk / n : 0, aligned }
}
