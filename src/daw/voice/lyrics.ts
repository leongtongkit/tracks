/** Remove standalone hold marks and record the cleaned text before each one. */
export function parseLyrics(text: string): { text: string; beforeHolds: string[] } {
  let clean = ''
  let end = 0
  const beforeHolds: string[] = []
  for (const mark of text.matchAll(/(?<!\S)-(?=\s|$)/g)) {
    clean += text.slice(end, mark.index)
    beforeHolds.push(clean)
    end = mark.index + 1
  }
  return { text: clean + text.slice(end), beforeHolds }
}

/** The texts needed to place marks against the syllables of the whole line (an empty text reads as no syllables). */
export function lyricTexts(text: string): string[] {
  const parsed = parseLyrics(text)
  return [parsed.text, ...parsed.beforeHolds].filter(t => t.trim())
}
