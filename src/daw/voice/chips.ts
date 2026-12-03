import type { SlotSource } from './lyrics'

/** A sung note's span in beats from its clip's start; `breath` when a phrase ends on it (the site's ’ mark). */
export interface SungInterval { start: number; end: number; breath?: true }

export function sungNoteAt(notes: readonly SungInterval[], beat: number): number {
  for (let i = notes.length - 1; i >= 0; i--) {
    if (beat >= notes[i].start && beat < notes[i].end) return i
  }
  return -1
}

/** The chip (note) of `clipId` that sings syllable `index` of word `word` of its words, or the
 *  held note `holds` after it; -1 when no note sings it. */
export function chipOf(sources: readonly ({ clipId: string; src: SlotSource } | null)[], clipId: string, at: { word: number; index: number; holds: number }): number {
  const j = sources.findIndex(s => s?.clipId === clipId && s.src.kind === 'syllable' && s.src.word === at.word && s.src.index === at.index)
  if (j < 0 || !at.holds) return j
  return sources[j + at.holds]?.src.kind === 'mark' ? j + at.holds : -1
}
