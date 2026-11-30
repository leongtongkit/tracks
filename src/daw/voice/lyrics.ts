import type { Syllable } from '../../vendor/chimera/types'

export type SlotSource = { kind: 'syllable'; word: number; index: number } | { kind: 'mark'; mark: number }
export interface NoteSlot { syllables: Syllable[]; hold: boolean; src: SlotSource; phraseEnd?: true }

// Words retain their original offsets, including explicit syllable separators.
export function words(text: string): { start: number; end: number; text: string }[] {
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

const punctuation = /[.,;:!?\n，。！？；：、､｡]/u
export function holdMarkPositions(text: string, rules: 1 | 2 = 1): number[] {
  return text.split('').reduce<number[]>((out, char, index) => {
    if (char === '_' || (rules === 2 && (char === '-' || char === '~') && (index === 0 || /\s/u.test(text[index - 1])) && (index + 1 === text.length || /\s/u.test(text[index + 1]) || punctuation.test(text[index + 1])))) out.push(index)
    return out
  }, [])
}
export function mayDifferUnderRules2(text: string): boolean {
  return holdMarkPositions(text, 2).some(i => text[i] !== '_') || /_\s*[.,;:!?，。！？；：、､｡]/u.test(text) || /[\n，。！？；：、､｡]/u.test(text)
}

export function lyricSlots(text: string, syllablesOf: (text: string) => Syllable[], rules: 1 | 2 = 1): NoteSlot[] {
  const ws = words(text)
  const marks = holdMarkPositions(text, rules)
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
    if (rules === 1 && syllables.length && /[,.;:!?]/.test(text.slice(word.end, ws[wordIndex + 1]?.start ?? text.length))) {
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
  if (rules === 2) {
    for (let i = 0; i < text.length; i++) {
      if (!punctuation.test(text[i])) continue
      let last: NoteSlot | undefined
      for (const slot of slots) {
        const pos = slot.src.kind === 'mark' ? marks[slot.src.mark] : ws[slot.src.word].end - 1
        if (pos < i) last = slot
      }
      if (last?.hold) last.phraseEnd = true
      else if (last?.syllables.length) {
        const n = last.syllables.length - 1
        last.syllables[n] = { ...last.syllables[n], phraseEnd: true }
      }
    }
  }
  return slots
}

// Labels are the syllables of the source word, in the same form shown on notes.
// `chain` holds the labels of the words joined to this one by "+" when this note is the one they share.
export function editLyric(text: string, src: SlotSource | null, labels: string[], value: string, gap = 0, emptyClip = false, chain: string[][] = [], rules: 1 | 2 = 1): string {
  const replacement = value.trim().replace(/\s+/g, '+')
  if (!src) {
    if (!replacement) return text
    const prefix: string[] = Array.from({ length: gap }, () => emptyClip ? 'la' : '_')
    if (replacement) prefix.push(replacement === '~' ? '_' : replacement)
    return [text.trim(), ...prefix].filter(Boolean).join(' ')
  }
  if (src.kind === 'mark') {
    const pos = holdMarkPositions(text, rules)[src.mark]
    if (pos === undefined) return text
    const value = replacement === '~' ? '_' : replacement
    const letter = /[\p{L}\p{N}]/u
    const before = letter.test(text[pos - 1] ?? ''), after = letter.test(text[pos + 1] ?? '')
    const middle = !value ? (before && after ? '-' : '') : before && after ? `-${value}-` : `${before ? ' ' : ''}${value}${after ? ' ' : ''}`
    return text.slice(0, pos) + middle + text.slice(pos + 1)
  }
  const ws = words(text)
  const word = ws[src.word]
  if (!word || src.index >= labels.length) return text
  const parts = [...labels]
  parts[src.index] = replacement === '~' ? '_' : replacement
  const shared = src.index === labels.length - 1 ? chain.slice(0, ws.length - src.word - 1) : []
  const end = shared.length ? ws[src.word + shared.length].end : word.end
  const tail = shared.length ? shared[shared.length - 1].slice(1).join('-') : ''
  const result = [parts.filter(Boolean).join('-'), tail].filter(Boolean).join('-').replace(/-?_-?/g, ' _ ')
  return text.slice(0, word.start) + result + text.slice(end)
}

/** The words joined to word `index` by "+", in order. */
export function plusWords(text: string, index: number): { start: number; end: number }[] {
  const ws = words(text)
  const out: { start: number; end: number }[] = []
  for (let i = index + 1; i < ws.length && /^\s*\+\s*$/.test(text.slice(ws[i - 1].end, ws[i].start)); i++) out.push({ start: ws[i].start, end: ws[i].end })
  return out
}

export function holdLyric(text: string, src: SlotSource | null, labels: string[], gap = 0, emptyClip = false, rules: 1 | 2 = 1): string {
  if (!src) return editLyric(text, null, [], '_', gap, emptyClip)
  if (src.kind === 'mark') {
    const pos = holdMarkPositions(text, rules)[src.mark]
    return pos === undefined ? text : text.slice(0, pos) + '_ ' + text.slice(pos)
  }
  const word = words(text)[src.word]
  if (!word || src.index >= labels.length) return text
  const before = labels.slice(0, src.index).join('-')
  const after = labels.slice(src.index).join('-')
  return text.slice(0, word.start) + [before, '_', after].filter(Boolean).join(' ') + text.slice(word.end)
}

export function lyricMenuState(hasPrevious: boolean, src: SlotSource | null): { hold: boolean; unhold: boolean } {
  return { hold: hasPrevious, unhold: src?.kind === 'mark' }
}
