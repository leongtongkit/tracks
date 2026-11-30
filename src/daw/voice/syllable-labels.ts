const PAIRS = new Set(['th', 'ch', 'sh', 'ph', 'wh', 'gh', 'ck', 'qu'])

/** Move boundaries inside letter pairs without changing the letters or emptying a label. */
export function tidySyllableLabels(texts: string[], wordEnds: boolean[]): string[] {
  const labels = [...texts]
  for (let i = 0; i < labels.length - 1; i++) {
    if (wordEnds[i] || !labels[i] || !labels[i + 1]) continue
    const left = labels[i], right = labels[i + 1]
    if (!PAIRS.has((left.slice(-1) + right[0]).toLowerCase())) continue

    let rest = right.slice(1)
    for (let j = i + 1; !wordEnds[j] && j + 1 < labels.length; j++) rest += labels[j + 1]
    const nextLetter = rest.match(/[a-z]/i)?.[0]
    if (nextLetter && /[aeiouy]/i.test(nextLetter)) {
      if (left.length > 1) {
        labels[i] = left.slice(0, -1)
        labels[i + 1] = left.slice(-1) + right
      }
    } else if (right.length > 1) {
      labels[i] = left + right[0]
      labels[i + 1] = right.slice(1)
    }
  }
  return labels
}
