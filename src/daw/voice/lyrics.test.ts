import { describe, expect, it } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { editLyric, holdLyric, lyricMenuState, lyricSlots, lyricTexts, lyricWords } from './lyrics'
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

describe('editing lyrics on notes', () => {
  const second = { kind: 'syllable', word: 0, index: 1 } as const
  const mark = { kind: 'mark', mark: 0 } as const
  it('replaces, joins and removes syllables', () => {
    expect(editLyric('happy day', second, ['hap', 'py'], 'pee')).toBe('hap-pee day')
    expect(editLyric('happy day', second, ['hap', 'py'], 'of the')).toBe('hap-of+the day')
    expect(editLyric('happy day', second, ['hap', 'py'], '')).toBe('hap day')
    expect(editLyric('hi day', { kind: 'syllable', word: 0, index: 0 }, ['hi'], '')).toBe(' day')
    expect(editLyric('Hap _ py', mark, [], 'hey')).toBe('Hap hey py')
  })
  it('inserts and removes holds', () => {
    expect(holdLyric('happy day', second, ['hap', 'py'])).toBe('hap _ py day')
    expect(holdLyric('Hap _ py', mark, [])).toBe('Hap _ _ py')
    expect(editLyric('Hap _ py', mark, [], '')).toBe('Hap  py')
  })
  it('fills the gap for untyped notes, including default la', () => {
    expect(editLyric('hello', null, [], 'there', 2)).toBe('hello _ _ there')
    expect(editLyric('', null, [], 'there', 2, true)).toBe('la la there')
    expect(holdLyric('', null, [], 2, true)).toBe('la la _')
  })
  it('edits the originating lyrics when a syllable carries into a later clip', () => {
    const clips = [{ notes: 1, slots: lyricSlots('hap-py', read) }, { notes: 1, slots: [] }]
    const carried = assignSyllables(clips, syl('la'))[1][0].from!
    expect(carried.clip).toBe(0)
    expect(editLyric('hap-py', carried.src, ['hap', 'py'], 'pee')).toBe('hap-pee')
  })
  it('rewrites the whole shared note, keeps marks apart from words and ignores an empty untyped note', () => {
    const first = { kind: 'syllable', word: 0, index: 0 } as const
    expect(editLyric('of+the moon', first, ['of'], 'in a', 0, false, [['the']])).toBe('in+a moon')
    expect(editLyric('of+the moon', first, ['of'], '', 0, false, [['the']])).toBe(' moon')
    expect(editLyric('happy+of+happy', { kind: 'syllable', word: 0, index: 1 }, ['hap', 'py'], 'pee', 0, false, [['of'], ['hap', 'py']])).toBe('hap-pee-py')
    expect(editLyric('happy+the', first, ['hap', 'py'], 'ho', 0, false, [['the']])).toBe('ho-py+the')
    expect(editLyric('Hap_ py', mark, [], 'hey')).toBe('Hap hey py')
    expect(editLyric('hap_py', mark, [], 'hey')).toBe('hap-hey-py')
    expect(editLyric('hap_py', mark, [], '')).toBe('hap-py')
    expect(editLyric('hello', null, [], '', 2)).toBe('hello')
  })
  it('enables only valid menu actions', () => {
    expect(lyricMenuState(false, null)).toEqual({ hold: false, unhold: false })
    expect(lyricMenuState(true, mark)).toEqual({ hold: true, unhold: true })
    expect(lyricMenuState(true, second)).toEqual({ hold: true, unhold: false })
  })
})

describe('lyric rules 2', () => {
  it('holds lone marks and ends phrases on holds', () => {
    const line = (text: string) => assignSyllables([{ notes: lyricNoteCount(text, read, 2), slots: lyricSlots(text, read, 2) }], syl('la'))[0].map(n => n.syllables[0])
    for (const text of ['Hap - py', 'Hap ~ py']) expect(line(text).map(s => s.text)).toEqual(['Hap', '~', 'py'])
    for (const text of ['star ~, how', 'star -, how', 'star _, how']) expect(line(text).map(s => s.phraseEnd)).toEqual([false, true, false])
    expect(line('star, ~ how').map(s => s.phraseEnd)).toEqual([true, false, false])
    expect(line('~f g~').map(s => s.text)).toEqual(['f', 'g'])
    expect(line('~ hap').map(s => s.text)).toEqual(['hap'])
    expect(line('a、b').map(s => s.phraseEnd)).toEqual([true, false])
  })
})

it('edits version 2 hold characters without disturbing surrounding text', () => {
  const mark = { kind: 'mark' as const, mark: 0 }
  expect(editLyric('hap ~ py', mark, [], 'hey', 0, false, [], 2)).toBe('hap hey py')
  expect(holdLyric('hap ~ py', mark, [], 0, false, 2)).toBe('hap _ ~ py')
  expect(editLyric('hap - py', mark, [], '', 0, false, [], 2)).toBe('hap  py')
})

it('retains the original interpretation under rules 1', () => {
  for (const text of ['Hap - py', 'Hap ~ py', 'star ~, how', 'star -, how', 'star _, how', 'star, ~ how', '~f g~', '~ hap', 'a、b']) {
    expect(lyricSlots(text, read, 1)).toEqual(lyricSlots(text, read))
    expect(lyricNoteCount(text, read, 1)).toBe(lyricNoteCount(text, read))
  }
  expect(sing('star _, how').map(n => n.syllables[0].phraseEnd)).toEqual([true, false, false])
})
