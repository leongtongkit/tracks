// The rules Match tempo follows, apart from the page: which readings count, which tempos it
// offers, and the sound it reads. Kept free of the DOM so the tests can run them.

// below this the analyzer's reading is right less than about a third of the time (noise reads ~0.2)
export const MIN_CONFIDENCE = 0.35
export const BPM_RANGE: readonly [number, number] = [40, 240] // the song tempo's own limits
export const LOOP_SECONDS = 16

export interface TempoReading { bpm: number; exact: number; confidence: number | null }

/** A reading is a steady beat unless the analyzer found none or doubts it. `null` confidence
 *  (a tempo outside the analyzer's calibrated range) is kept. */
export function steady(reading: TempoReading | null): reading is TempoReading {
  return !!reading && (reading.confidence === null || reading.confidence >= MIN_CONFIDENCE)
}

/** The half and double of a tempo that the song can take. */
export function alternatives(bpm: number): number[] {
  return [bpm / 2, bpm * 2].map(b => Math.round(b)).filter(b => b >= BPM_RANGE[0] && b <= BPM_RANGE[1])
}

/** Up to two channels from `i0` to `i1`, mixed to one; a short stretch is repeated to
 *  LOOP_SECONDS, as a loop plays. `peak` is the loudest sample of the stretch itself. */
export function monoLoop(channels: Float32Array[], i0: number, i1: number, rate: number): { mono: Float32Array; peak: number; n: number } {
  const n = Math.max(0, i1 - i0)
  const mono = new Float32Array(Math.max(n, Math.ceil(LOOP_SECONDS * rate)))
  const used = channels.slice(0, 2)
  for (const ch of used) for (let i = 0; i < n; i++) mono[i] += ch[i0 + i] / used.length
  let peak = 0
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(mono[i]))
  for (let i = n; i < mono.length && n > 0; i++) mono[i] = mono[i % n]
  return { mono: n > 0 ? mono : new Float32Array(0), peak, n }
}

export const WINDOW_SECONDS = 8
export const HOP_SECONDS = 4
const AGREE = 0.06 // a window within 6% of the whole reading measures the same beat

/** The tempo of the whole clip, settled by the readings of its 8 s windows: a song whose tempo
 *  drifts reads, over the whole, near one end of its drift, while the windows' mean is its
 *  average. Each window is taken at the whole reading's octave; windows that disagree (another
 *  section's tempo, or no steady beat) are left out, and fewer than three keep the whole reading. */
export function settle(whole: TempoReading | null, windows: (TempoReading | null)[]): TempoReading | null {
  if (!whole) return null
  const near: number[] = []
  for (const w of windows) {
    if (!steady(w)) continue
    let x = w.exact
    while (x > whole.exact * 1.4) x /= 2
    while (x < whole.exact / 1.4) x *= 2
    if (Math.abs(x - whole.exact) <= AGREE * whole.exact) near.push(x)
  }
  if (near.length < 3) return whole
  const exact = near.reduce((a, b) => a + b, 0) / near.length
  return { bpm: Math.round(exact), exact, confidence: whole.confidence }
}
