import { describe, expect, it } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { lyricTexts, parseLyrics } from './lyrics'
import { assignSyllables, hold, lyricNoteCount, lyricSyllables } from './plan'

const syl = (text: string): Syllable => ({ text, onset: [{ ipa: text }], nucleus: { ipa: text }, coda: [], wordEnd: true, phraseEnd: false })
const la = syl('la')
// A predictable reader keeps all fields of the full line available to compare.
const read = (text: string): Syllable[] => text.trim().split(/\s+/).filter(Boolean).map(syl)
const slots = (text: string) => lyricSyllables(text, read)
const sing = (text: string, notes: number) => assignSyllables([{ notes, syllables: slots(text) }], la)[0]

describe('lyrics hold marks', () => {
  it('removes only standalone marks and records their prefixes', () => {
    expect(parseLyrics('- Hap - - py well-known hap-py -')).toEqual({
      text: ' Hap   py well-known hap-py ', beforeHolds: ['', ' Hap ', ' Hap  ', ' Hap   py well-known hap-py '],
    })
    expect(lyricTexts('Hap - py')).toEqual(['Hap  py', 'Hap '])
    expect(lyricTexts('')).toEqual([])
    expect(lyricTexts('- Hap')).toEqual([' Hap'])
  })
  it('places a hold in the middle', () => {
    expect(sing('Hap - py', 3)).toEqual([syl('Hap'), hold(syl('Hap')), syl('py')])
  })
  it('places two holds in a row', () => {
    expect(sing('Hap - - py', 4)).toEqual([syl('Hap'), hold(syl('Hap')), hold(syl('Hap')), syl('py')])
  })
  it('places a hold at the end', () => {
    expect(sing('Hap py -', 3)).toEqual([syl('Hap'), syl('py'), hold(syl('py'))])
  })
  it('ignores leading marks', () => {
    expect(sing('- - Hap', 1)).toEqual([syl('Hap')])
  })
  it('leaves hyphenated words untouched', () => {
    expect(sing('well-known hap-py', 2)).toEqual(read('well-known hap-py'))
  })
  it('carries a hold and following syllable into the next clip', () => {
    expect(assignSyllables([{ notes: 1, syllables: slots('Hap - py') }, { notes: 2, syllables: [] }], la))
      .toEqual([[syl('Hap')], [hold(syl('Hap')), syl('py')]])
  })
  it('preserves all non-hold syllable fields', () => {
    expect(slots('Hap - py birth - day').filter(Boolean)).toEqual(read('Hap  py birth  day'))
  })
  it('counts a note for each hold when making notes', () => {
    expect(lyricNoteCount('Hap - py', read)).toBe(3)
    expect(lyricNoteCount('- Hap - py', read)).toBe(3)
  })
})
