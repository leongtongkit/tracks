// Pure logic for the drum step grid: 16 sixteenth-note steps per bar page,
// mapping between steps and clip notes. Note starts are clip-relative beats.

import { STEP_COUNT } from '../sequencer/sequencer'
import { DRUM_ORDER } from './instruments/drums'
import { validChance, type Note } from './project'

export const STEP_BEATS = 0.25
export const PAGE_BEATS = STEP_COUNT * STEP_BEATS // one bar of 16 steps = 4 beats
const EPS = 1e-6

export interface DrumRow {
  pitch: number
  label: string
}

const TOP_ROWS = ['kick', 'snare', 'hatc', 'hato']

// Kick, Snare, Hat Closed, Hat Open first, then the rest in kit order
export function drumRows(): DrumRow[] {
  const top = TOP_ROWS.map(id => DRUM_ORDER.find(d => d.id === id)!)
  const rest = DRUM_ORDER.filter(d => !TOP_ROWS.includes(d.id))
  return [...top, ...rest].map(d => ({ pitch: d.pitch, label: d.label }))
}

export function pageCount(clipLength: number): number {
  return Math.max(1, Math.ceil(clipLength / PAGE_BEATS - EPS))
}

// clip-relative start of a step, in beats
export function stepStart(page: number, step: number): number {
  return page * PAGE_BEATS + step * STEP_BEATS
}

// a step can be clicked only if it begins inside the clip
export function stepInClip(clipLength: number, page: number, step: number): boolean {
  return stepStart(page, step) < clipLength - EPS
}

// which page/step a clip-relative beat falls in, or null outside the clip
export function stepAtBeat(clipLength: number, beat: number): { page: number; step: number } | null {
  if (beat < 0 || beat >= clipLength) return null
  const n = Math.floor(beat / STEP_BEATS + EPS)
  return { page: Math.floor(n / STEP_COUNT), step: n % STEP_COUNT }
}

// a note shows in the step it starts in, even when it is off the 16th grid
export function noteInStep(note: Note, page: number, step: number): boolean {
  const s = stepStart(page, step)
  return note.start >= s - EPS && note.start < s + STEP_BEATS - EPS
}

export function isStepOn(notes: Note[], pitch: number, page: number, step: number): boolean {
  return notes.some(n => n.pitch === pitch && noteInStep(n, page, step))
}

// Turn a step on or off. Returns a new notes array (the input is untouched)
// and whether a note was added or removed; 'none' for steps outside the clip.
export function toggleStep(
  notes: Note[],
  pitch: number,
  page: number,
  step: number,
  clipLength: number,
): { notes: Note[]; result: 'added' | 'removed' | 'none' } {
  if (!stepInClip(clipLength, page, step)) return { notes, result: 'none' }
  if (isStepOn(notes, pitch, page, step)) {
    return { notes: notes.filter(n => !(n.pitch === pitch && noteInStep(n, page, step))), result: 'removed' }
  }
  return { notes: [...notes, stepNote(pitch, page, step, clipLength)], result: 'added' }
}

function stepNote(pitch: number, page: number, step: number, clipLength: number): Note {
  const start = stepStart(page, step)
  return { pitch, start, dur: Math.min(STEP_BEATS, clipLength - start), vel: 0.8 }
}

// Evenly spread rhythm of `hits` among `steps` (Bjorklund's pairing method), the first hit on step 0.
// `turn` moves the pattern that many steps later, wrapping round.
export function euclid(hits: number, steps: number, turn = 0): boolean[] {
  const n = Math.max(1, Math.floor(steps))
  const h = Math.max(0, Math.min(n, Math.floor(hits)))
  let a: number[][] = Array.from({ length: h }, () => [1])
  let b: number[][] = Array.from({ length: n - h }, () => [0])
  while (a.length > 0 && b.length > 1) {
    const m = Math.min(a.length, b.length)
    const joined = Array.from({ length: m }, (_, i) => [...a[i], ...b[i]])
    b = a.length > b.length ? a.slice(m) : b.slice(m)
    a = joined
  }
  const base = [...a, ...b].flat().map(v => v === 1)
  const k = ((Math.floor(turn) % n) + n) % n
  return base.map((_, i) => base[(i - k + n) % n])
}

// Replace one row's hits on one page with a Euclid rhythm repeated over the page's 16 steps
// (clipped to the clip length). Other rows and pages are kept as they are.
export function fillRow(notes: Note[], pitch: number, page: number, clipLength: number, hits: number, steps: number, turn: number): Note[] {
  const pattern = euclid(hits, steps, turn)
  const kept = notes.filter(n => {
    if (n.pitch !== pitch) return true
    for (let s = 0; s < STEP_COUNT; s++) if (noteInStep(n, page, s)) return false
    return true
  })
  for (let s = 0; s < STEP_COUNT; s++) {
    if (pattern[s % pattern.length] && stepInClip(clipLength, page, s)) kept.push(stepNote(pitch, page, s, clipLength))
  }
  return kept
}

// the chance of the hit in a step (1 when it always plays or the step is empty)
export function stepChance(notes: Note[], pitch: number, page: number, step: number): number {
  const n = notes.find(x => x.pitch === pitch && noteInStep(x, page, step))
  return n?.chance ?? 1
}

// 100% > 75% > 50% > 25% > 100%
export function nextChance(c: number): number {
  for (const v of [0.75, 0.5, 0.25]) if (c > v + 1e-9) return v
  return 1
}

// Set the chance of the hits in a step; 1 removes the field. Returns a new array.
export function setStepChance(notes: Note[], pitch: number, page: number, step: number, chance: number): Note[] {
  const c = validChance(chance)
  return notes.map(n => {
    if (n.pitch !== pitch || !noteInStep(n, page, step)) return n
    const { chance: _old, ...rest } = n
    return c === undefined ? rest : { ...rest, chance: c }
  })
}
