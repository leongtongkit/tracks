import { describe, expect, it } from 'vitest'
import { chordNotes, displayChord, estimateKey, parseChord } from './chord-names'

describe('chord names', () => {
  it('parses plain triads and sevenths', () => {
    expect(parseChord('C:maj')).toMatchObject({ root: 0, intervals: [0, 4, 7], bass: null })
    expect(parseChord('A:min')).toMatchObject({ root: 9, intervals: [0, 3, 7] })
    expect(parseChord('Eb:maj7')).toMatchObject({ root: 3, intervals: [0, 4, 7, 11] })
    expect(parseChord('F#:7')).toMatchObject({ root: 6, intervals: [0, 4, 7, 10] })
    expect(parseChord('Bb:min7')).toMatchObject({ root: 10 })
    expect(parseChord('G:sus4')).toMatchObject({ root: 7, intervals: [0, 5, 7] })
  })

  it('parses inversions and rejects nothing-chords', () => {
    expect(parseChord('C:maj/3')).toMatchObject({ root: 0, bass: 4 })
    expect(parseChord('A:min/b7')).toMatchObject({ root: 9, bass: 10 })
    expect(parseChord('N')).toBeNull()
    expect(parseChord('X:maj')).toBeNull()
    expect(parseChord('C:whole')).toBeNull()
  })

  it('shows the short chart form', () => {
    expect(displayChord('C:maj')).toBe('C')
    expect(displayChord('A:min')).toBe('Am')
    expect(displayChord('C:maj/3')).toBe('C/E')
    // the bass of Eb's flat seventh is Db — its fifth would be Bb
    expect(displayChord('Eb:maj/b7')).toBe('Eb/Db')
    expect(displayChord('D:min7')).toBe('Dm7')
    expect(displayChord('G:hdim7')).toBe('Gm7b5')
    expect(displayChord('B:sus4(b7)')).toBe('B7sus4')
    expect(displayChord('F:maj9')).toBe('Fmaj9')
    expect(displayChord('N')).toBe('')
  })

  it('votes the song key from the longest-heard roots', () => {
    const cToG = [
      { start: 0, end: 8, chord: 'C:maj' },
      { start: 8, end: 16, chord: 'A:min' },
      { start: 16, end: 24, chord: 'F:maj' },
      { start: 24, end: 32, chord: 'G:maj' },
    ]
    expect(estimateKey(cToG)).toEqual({ rootName: 'C', mode: 'major' })
    // a four-way duration tie (the loop probe) leans on where it starts and ends
    const tie = [
      { start: 0, end: 4.8, chord: 'C:maj' },
      { start: 4.8, end: 9.6, chord: 'G:maj' },
      { start: 9.6, end: 14.4, chord: 'A:min' },
      { start: 14.4, end: 19.2, chord: 'F:maj' },
    ]
    expect(estimateKey(tie)).toEqual({ rootName: 'C', mode: 'major' })
    // Am held longest: A minor
    expect(estimateKey([
      { start: 0, end: 4, chord: 'G:maj' },
      { start: 4, end: 16, chord: 'A:min' },
      { start: 16, end: 20, chord: 'F:maj/3' },
      { start: 20, end: 22, chord: 'E:7' },
    ])).toEqual({ rootName: 'A', mode: 'minor' })
    expect(estimateKey([{ start: 0, end: 4, chord: 'N' }])).toBeNull()
  })

  it('voices chords as a bass note under close chord tones', () => {
    expect(chordNotes('C:maj').map(n => n.pitch)).toEqual([36, 48, 52, 55])
    // first inversion: E in the bass, and E is not repeated above
    expect(chordNotes('C:maj/3').map(n => n.pitch)).toEqual([40, 48, 55])
    expect(chordNotes('A:min').map(n => n.pitch)).toEqual([45, 57, 60, 64])
    // a thirteenth reaches up but stays inside one playable range
    const thirteenth = chordNotes('C:13').map(n => n.pitch)
    expect(thirteenth[0]).toBe(36)
    expect(Math.max(...thirteenth)).toBeLessThanOrEqual(81)
    expect(chordNotes('N')).toEqual([])
  })
})
