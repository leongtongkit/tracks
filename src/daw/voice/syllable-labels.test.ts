import { describe, expect, it } from 'vitest'
import { tidySyllableLabels } from './syllable-labels'

describe('tidySyllableLabels', () => {
  it('keeps a pair before a consonant or the end of a word', () => {
    expect(tidySyllableLabels(['Hap', 'py', 'birt', 'hday'], [false, true, false, true]))
      .toEqual(['Hap', 'py', 'birth', 'day'])
    expect(tidySyllableLabels(['bat', 'h!'], [false, true])).toEqual(['bath', '!'])
  })

  it('moves a pair before a vowel to the next label', () => {
    expect(tidySyllableLabels(['fat', 'her', 'teac', 'her'], [false, true, false, true]))
      .toEqual(['fa', 'ther', 'tea', 'cher'])
    expect(tidySyllableLabels(['Birt', 'Hday'], [false, true])).toEqual(['BirtH', 'day'])
    expect(tidySyllableLabels(['fat', "h'er"], [false, true])).toEqual(['fa', "th'er"])
  })

  it('preserves already tidy labels and one-syllable words', () => {
    const labels = ['Hel', 'lo', 'there', "don't", 'birth', 'day']
    expect(tidySyllableLabels(labels, [false, true, true, true, false, true])).toEqual(labels)
    expect(tidySyllableLabels(['t', 'her'], [false, true])).toEqual(['t', 'her'])
    expect(tidySyllableLabels(['birt', 'h'], [false, true])).toEqual(['birt', 'h'])
  })
})
