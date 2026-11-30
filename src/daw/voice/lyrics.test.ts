import { describe, expect, it } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { lyricSlots, lyricTexts, lyricWords } from './lyrics'
import { assignSyllables, lyricNoteCount } from './plan'

const syl = (text: string): Syllable => ({ text, onset: [{ ipa: text }], nucleus: { ipa: text }, coda: [], wordEnd: true, phraseEnd: false })
const read = (text: string): Syllable[] => {
  expect(text.trim()).not.toBe('')
  return text.split('-').filter(Boolean).map(syl)
}
const sing = (text: string) => assignSyllables([{ notes: lyricNoteCount(text, read), slots: lyricSlots(text, read) }], syl('la'))[0]

describe('lyric slots', () => {
  it('handles standalone, attached and internal holds, and ignores leading marks', () => {
    for (const text of ['Hap _ py', 'Hap_ py', 'Hap_py']) expect(sing(text).map(n => n.syllables[0].text)).toEqual(['Hap', '~', 'py'])
    expect(sing('_ Hap__ py').map(n => n.syllables[0].text)).toEqual(['Hap', '~', '~', 'py'])
    expect(lyricNoteCount('Hap - py', read)).toBe(2)
  })
  it('shares adjacent words and retains source positions', () => {
    const slots = lyricSlots('of+the _ moon', read)
    expect(slots.map(s => s.syllables.map(x => x.text))).toEqual([['of', 'the'], [], ['moon']])
    expect(slots.map(s => s.src)).toEqual([{ kind: 'syllable', word: 0, index: 0 }, { kind: 'mark', mark: 0 }, { kind: 'syllable', word: 2, index: 0 }])
    expect(lyricWords('of+the _ moon')).toEqual([{ start: 0, end: 2 }, { start: 3, end: 6 }, { start: 9, end: 13 }])
  })
  it('prefetches every requested text and never reads blanks', () => {
    const text = '_ hap_py - of+the'
    const requests: string[] = []
    lyricSlots(text, t => { requests.push(t); return read(t) })
    expect(requests.every(t => lyricTexts(text).includes(t))).toBe(true)
    expect(lyricTexts('  ,. _')).toEqual([])
  })
  it('carries a hold and shared note to another clip with their sources', () => {
    const sung = assignSyllables([{ notes: 1, slots: lyricSlots('Hap _ of+the', read) }, { notes: 2, slots: [] }], syl('la'))
    expect(sung[1].map(n => n.syllables.map(s => s.text))).toEqual([['~'], ['of', 'the']])
    expect(sung[1].map(n => n.from)).toEqual([{ clip: 0, src: { kind: 'mark', mark: 0 } }, { clip: 0, src: { kind: 'syllable', word: 1, index: 0 } }])
  })
})
