import { describe, expect, it } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { newTrack, TempoMap } from '../project'
import { chipOf, sungNoteAt } from './chips'
import { planVoiceTrack, type VoiceJob } from './plan'

describe('sung note at beat', () => {
  const notes = [{ start: 1, end: 2 }, { start: 2, end: 3 }, { start: 4, end: 5 }]
  it('uses the published intervals for notes, holds and rests', () => {
    expect([0, 1, 1.9, 2, 2.9, 3, 4, 5].map(b => sungNoteAt(notes, b))).toEqual([-1, 0, 0, 1, 1, -1, 2, -1])
  })
  it('uses the latest start for overlapping intervals and follows a wrapped position', () => {
    expect(sungNoteAt([{ start: 0, end: 2 }, { start: 1, end: 3 }], 1.5)).toBe(1)
    expect([4.5, 1.1].map(b => sungNoteAt(notes, b))).toEqual([2, 0])
  })
})

describe('the chip a live key sings next', () => {
  const src = (word: number, index: number) => ({ clipId: 'c', src: { kind: 'syllable' as const, word, index } })
  const mark = (n: number) => ({ clipId: 'c', src: { kind: 'mark' as const, mark: n } })
  // "one two-three ~ four" on 7 notes: the last two notes hold "four" (no source)
  const sources = [src(0, 0), src(1, 0), src(1, 1), mark(0), src(2, 0), null, null]
  it('finds the note that sings a syllable, or a hold after it', () => {
    expect(chipOf(sources, 'c', { word: 0, index: 0, holds: 0 })).toBe(0)
    expect(chipOf(sources, 'c', { word: 1, index: 1, holds: 0 })).toBe(2)
    expect(chipOf(sources, 'c', { word: 1, index: 1, holds: 1 })).toBe(3)
    expect(chipOf(sources, 'c', { word: 2, index: 0, holds: 0 })).toBe(4)
  })
  it('finds nothing for a syllable no note sings, another clip\'s words, or a hold that is not there', () => {
    expect(chipOf(sources, 'c', { word: 3, index: 0, holds: 0 })).toBe(-1)
    expect(chipOf(sources, 'other', { word: 0, index: 0, holds: 0 })).toBe(-1)
    expect(chipOf(sources, 'c', { word: 2, index: 0, holds: 1 })).toBe(-1)
  })
})

describe('breath marks on the chips', () => {
  const syl = (text: string): Syllable => ({ text, onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false })
  it('mark the notes a phrase ends on, as the words\' punctuation says, and nothing else changes', () => {
    const track = newTrack('Voice', { kind: 'voice' })
    track.clips = [{ id: 'c', start: 0, length: 8, lyrics: 'hello, world. sing', notes: Array.from({ length: 5 }, (_, i) => ({ pitch: 60 + i, start: i, dur: 1, vel: 0.8 })) }]
    const [part] = planVoiceTrack(track, new TempoMap(120, []), text => text.split(/\s+/).filter(Boolean).map(syl), syl('la'))
    expect(part.sung).toEqual(['hello', 'world', 'sing', '~', '~'])
    expect(part.intervals.map(n => !!n.breath)).toEqual([true, true, false, false, false])
    // the sound is planned from the same phrase ends, as before
    expect((part.job as VoiceJob).phrases.flatMap(p => p.notes.map(n => n.syl.phraseEnd))).toEqual([true, true, false, false, false])
  })
})
