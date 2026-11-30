import type { Syllable } from '../../vendor/chimera/types'

export type SlotSource = { kind: 'syllable'; word: number; index: number } | { kind: 'mark'; mark: number }
export interface NoteSlot { syllables: Syllable[]; hold: boolean; src: SlotSource }

// Words retain their original offsets, including explicit syllable separators.
function words(text: string): { start: number; end: number; text: string }[] {
  return Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+|_(?=[\p{L}\p{N}])[\p{L}\p{N}]+)*/gu), m =>
    ({ start: m.index, end: m.index + m[0].length, text: m[0] }))
}
export function lyricWords(text: string): { start: number; end: number }[] {
  return words(text).map(({ start, end }) => ({ start, end }))
}

function requests(word: string): string[] {
  const split = word.replace(/_/g, '-')
  const texts = [split]
  if (split.includes('-')) texts.push(split.replace(/-/g, ''))
  for (let i = 0; i < word.length; i++) if (word[i] === '_') texts.push(word.slice(0, i).replace(/_/g, '-'))
  return texts.filter(t => t.trim())
}
export function lyricTexts(text: string): string[] {
  return [...new Set(words(text).flatMap(w => requests(w.text)))]
}

export function lyricSlots(text: string, syllablesOf: (text: string) => Syllable[]): NoteSlot[] {
  const ws = words(text)
  const marks = Array.from(text.matchAll(/_/g), m => m.index)
  const slots: NoteSlot[] = []
  let cursor = 0
  const addMarks = (end: number): void => {
    while (cursor < marks.length && marks[cursor] < end) {
      slots.push({ syllables: [], hold: true, src: { kind: 'mark', mark: cursor++ } })
    }
  }
  ws.forEach((word, wordIndex) => {
    addMarks(word.start)
    const split = word.text.replace(/_/g, '-')
    const original = syllablesOf(split)
    const joined = split.includes('-') ? syllablesOf(split.replace(/-/g, '')) : original
    const syllables = original.map((s, i) => joined.length === original.length
      ? { ...s, onset: joined[i].onset, nucleus: joined[i].nucleus, coda: joined[i].coda } : s)
    // Words are read one at a time, so mark the phrase end the engine reads from punctuation in a whole line.
    if (syllables.length && /[,.;:!?]/.test(text.slice(word.end, ws[wordIndex + 1]?.start ?? text.length))) {
      syllables[syllables.length - 1] = { ...syllables[syllables.length - 1], phraseEnd: true }
    }
    const internal = marks.filter(pos => pos >= word.start && pos < word.end)
    const positions = internal.map(pos => syllablesOf(word.text.slice(0, pos - word.start).replace(/_/g, '-')).length)
    const first = slots.length
    for (let index = 0; index <= syllables.length; index++) {
      positions.forEach((position, j) => {
        if (Math.min(position, syllables.length) === index) slots.push({ syllables: [], hold: true, src: { kind: 'mark', mark: cursor + j } })
      })
      if (index < syllables.length) slots.push({ syllables: [syllables[index]], hold: false, src: { kind: 'syllable', word: wordIndex, index } })
    }
    cursor += internal.length
    const previous = ws[wordIndex - 1]
    if (previous && /^\s*\+\s*$/.test(text.slice(previous.end, word.start)) && first > 0 && slots[first] && !slots[first - 1].hold) {
      slots[first - 1].syllables.push(...slots[first].syllables)
      slots.splice(first, 1)
    }
  })
  addMarks(text.length + 1)
  return slots
}
