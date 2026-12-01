export interface SungInterval { start: number; end: number }

export function sungNoteAt(notes: readonly SungInterval[], beat: number): number {
  for (let i = notes.length - 1; i >= 0; i--) {
    if (beat >= notes[i].start && beat < notes[i].end) return i
  }
  return -1
}
