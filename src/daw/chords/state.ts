// The chord lane's state, shared by whoever shows chords and whoever draws
// them: one current result per studio (the clip it came from, its segments in
// song beats, the voted key) plus the live progress of a running analysis.
// Kept out of the project (it is view state, never saved, never undone).

export interface ChordLaneState {
  clipId: string
  /** the analyzed clip's name, for the chord track's name */
  sourceName: string
  /** chord segments in song beats, "N" spans removed */
  segments: { start: number; end: number; chord: string }[]
  key: { rootName: string; mode: 'major' | 'minor' } | null
  running: { stage: ChordStage; frac: number } | null
  /** a terminal outcome with nothing to draw (silent clip, stopped, failed
   *  load): said in the lane itself, where the progress was, so a press from
   *  the clip bar never looks like nothing happened */
  outcome?: string | null
}

export type ChordStage = 'model' | 'tuning' | 'cqt' | 'inference' | 'decoding' | 'complete'

/** How far along the whole analysis a stage report is, as a percent: the one
 *  number both the button and the lane show, so they never disagree. */
const STAGE_FLOOR: Record<ChordStage, number> = { model: 0.05, tuning: 0.15, cqt: 0.35, inference: 0.6, decoding: 0.9, complete: 1 }
export function chordsPercent(stage: ChordStage, frac: number): number {
  return Math.round((STAGE_FLOOR[stage] + frac * 0.05) * 100)
}

type Listener = () => void
const listeners = new Set<Listener>()

let current: ChordLaneState | null = null

/** The chord lane redraws (and its sections catch up) through this. */
export function onChords(fn: Listener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function chords(): ChordLaneState | null {
  return current
}

export function setChords(state: ChordLaneState | null): void {
  current = state
  for (const fn of listeners) fn()
}

// whoever starts an analysis registers how to stop it, so the lane's stop
// button needs no import of the finder itself
let canceller: (() => void) | null = null

export function setChordsCancel(fn: (() => void) | null): void {
  canceller = fn
}

/** Stops the running analysis, if any. */
export function cancelChords(): void {
  canceller?.()
}

/** A new song means the chords on show belonged to a clip that is gone. */
export function clearChords(): void {
  setChords(null)
}
