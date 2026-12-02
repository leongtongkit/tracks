// A short drum groove with a bass line, for the bar finder's tests: kick on the one (and the three in
// 4/4), snare on the other beats, hats on the eighths, a bass note at each bar. Deterministic, 22,050 Hz.

export const GROOVE_RATE = 22050

/** `seconds` of the groove at `bpm`, `perBar` beats to a bar, the first downbeat `lead` seconds in. */
export function groove(bpm: number, seconds: number, perBar = 4, lead = 0.25): Float32Array {
  const R = GROOVE_RATE
  const a = new Float32Array(Math.round(seconds * R))
  let seed = 3
  const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5
  const spb = 60 / bpm
  const roots = [55, 43.65, 49, 41.2]
  const add = (i0: number, n: number, f: (i: number) => number): void => {
    for (let i = 0; i < n && i0 + i < a.length; i++) a[i0 + i] += f(i)
  }
  for (let b = 0; lead + b * spb < seconds; b++) {
    const at = Math.round((lead + b * spb) * R)
    const beat = b % perBar
    const bar = Math.floor(b / perBar)
    if (beat === 0 || (perBar === 4 && beat === 2)) add(at, 4000, i => 0.8 * Math.sin((2 * Math.PI * (50 + 80 * Math.exp(-i / 300)) * i) / R) * Math.exp(-i / 1500))
    else add(at, 3000, i => 0.4 * rnd() * Math.exp(-i / 700))
    for (const h of [0, 0.5]) add(at + Math.round(h * spb * R), 600, i => 0.12 * rnd() * Math.exp(-i / 120))
    if (beat === 0) add(at, Math.round(spb * perBar * R), i => 0.25 * Math.sin((2 * Math.PI * roots[bar % 4] * i) / R) * Math.exp(-i / (R * 1.5)))
  }
  return a
}
