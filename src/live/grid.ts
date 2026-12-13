// A listener's beat grid: which room beat sounds at which moment on this page's own
// audio clock. Every loop is placed on the one grid, so loops launched minutes apart
// stay locked together even when this page's audio clock loses time. The grid follows
// the room's (wall-time) clock by easing: all playing loops speed up or slow down
// together by at most EASE_CAP until it has caught up. Only a jump past HARD_SNAP
// re-sets the grid and restarts every loop.

export type Grid = { time: number; beat: number; bpm: number; rate: number }
export type Steer = { lag: number | null; rate: number }

export const EASE_CAP = 0.001 // at most 0.1% faster or slower: under 2 cents, too small to hear
export const EASE_TAU = 2 // seconds: under EASE_CAP * EASE_TAU of lag the rate eases off in proportion
export const EASE_DEADBAND = 0.001 // seconds: under 1 ms of lag the grid runs at its own speed
export const EASE_STEP = 0.0001 // rate changes in steps this size, so a catch-up is a handful of changes
export const HARD_SNAP = 0.25 // seconds: past this the grid is re-set and every loop restarts
const SMOOTH = 0.05 // share of each new reading: the audio clock moves in blocks, so one reading is noisy

export const gridBeat = (grid: Grid, time: number) => grid.beat + (time - grid.time) * grid.bpm * grid.rate / 60
export const gridTime = (grid: Grid, beat: number) => grid.time + (beat - grid.beat) * 60 / (grid.bpm * grid.rate)
/** the same grid from `time` on, running at `rate` */
export const rebase = (grid: Grid, time: number, rate: number): Grid => ({ time, beat: gridBeat(grid, time), bpm: grid.bpm, rate })
/** lag in seconds (positive: the grid is behind the room) to a playback rate */
export function easeRate(lag: number): number {
  if (Math.abs(lag) < EASE_DEADBAND) return 1
  const want = Math.max(-EASE_CAP, Math.min(EASE_CAP, lag / EASE_TAU))
  return 1 + Math.round(want / EASE_STEP) * EASE_STEP
}
/**
 * One reading of how far the grid is behind the room (`raw`, seconds) taken `dt`
 * seconds after the last. The grid's own easing moves the lag by a known amount,
 * which is taken out before the reading is smoothed in: smoothing alone would lag
 * behind the catch-up and carry it past zero.
 */
export function steer(state: Steer, raw: number, dt: number): Steer | 'snap' {
  if (Math.abs(raw) > HARD_SNAP) return 'snap'
  const predicted = state.lag === null ? raw : state.lag - (state.rate - 1) * dt
  const lag = predicted + (raw - predicted) * SMOOTH
  return { lag, rate: easeRate(lag) }
}
