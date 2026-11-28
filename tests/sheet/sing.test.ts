// Singing the sheet music editor's Vocal part: lyrics to the voice track, one syllable per note in
// score order, and YuE2's checker on the saved score (it refuses w: lyric lines, so lyrics stay out of it).
import { describe, expect, it } from 'vitest'
import { abcToProject, parseAbc } from '../../src/daw/abc'
import { defaultProject, MAX_LYRICS, newTrack, TempoMap } from '../../src/daw/project'
import { planVoiceTrack } from '../../src/daw/voice/plan'
import { singableLyrics, vocalTrackIndex, withSinging } from '../../src/sheet/sing'
import type { Syllable } from '../../src/vendor/chimera/types'
import { inspectCli, yue2 } from './yue2'

const text = `X:1
T:
M:4/4
L:1/16
Q:1/4=120
V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
V: Ins clef=treble name="Ins Melody" snm="Inst."
K:C
V: Vocal
C4D4E4F4|G4A4B4c4|
V: Ins
C,4E,4G,4C4|D,4F,4A,4D4|
`
const project = () => abcToProject(parseAbc(text), 'score.abc')
const syllable = (word: string): Syllable => ({ text: word, onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false })
const fakeSyllablesOf = (line: string): Syllable[] => line.split(/[\s-]+/).filter(Boolean).map(syllable)
const sung = (p: ReturnType<typeof project>): string[] => planVoiceTrack(p.tracks[0], new TempoMap(p.bpm, p.tempoMap), fakeSyllablesOf, syllable('la')).flatMap(part => part.sung)

describe('singing the score', () => {
  it('removes tags and joins lyric lines', () => {
    expect(singableLyrics(' [Verse] \n hello [aside] world \n\n [Chorus 2]\n sing\t along ')).toBe('hello world sing along')
    expect(singableLyrics('[intro]\n [Verse] ')).toBe('')
  })

  it('selects the vocal or the first non-Chords track with notes', () => {
    const p = project()
    p.tracks.reverse()
    expect(vocalTrackIndex(p)).toBe(1)
    p.tracks[1].name = 'Other'
    const chords = structuredClone(p.tracks[0]); chords.name = 'Chords'
    p.tracks.unshift(chords)
    expect(vocalTrackIndex(p)).toBe(1)
    p.tracks = []
    expect(vocalTrackIndex(p)).toBe(-1)
  })

  it('makes an independent voice track while preserving the score and mixer controls', () => {
    const p = project(), before = structuredClone(p)
    const out = withSinging(p, '[Verse]\nhello world')
    expect(out.tracks[0]).toMatchObject({ id: p.tracks[0].id, kind: 'voice', voice: expect.any(Object) })
    expect(out.tracks[0].clips[0].notes).toEqual(p.tracks[0].clips[0].notes)
    expect(out.tracks[0].mixer).toMatchObject({ volume: p.tracks[0].mixer.volume, pan: p.tracks[0].mixer.pan, mute: p.tracks[0].mixer.mute, solo: p.tracks[0].mixer.solo })
    expect(out.tracks[1]).toEqual(p.tracks[1])
    expect(out.tracks[1]).not.toBe(p.tracks[1])
    expect(p).toEqual(before)
  })

  it('places bounded word chunks on consecutive clips from the first notes', () => {
    const p = project(), track = p.tracks[0], base = track.clips[0]
    track.clips = [3, 0, 2, 1].map(i => ({ ...structuredClone(base), id: String(i), start: i * 8, notes: i === 0 ? [] : structuredClone(base.notes), lyrics: 'old' }))
    const lyrics = Array.from({ length: 160 }, (_, i) => `word${String(i).padStart(3, '0')}`).join(' ')
    const clips = withSinging(p, lyrics).tracks[0].clips.sort((a, b) => a.start - b.start)
    const chunks = clips.slice(1).map(c => c.lyrics!)
    expect(clips[0].lyrics).toBeUndefined()
    expect(chunks).toHaveLength(3)
    expect(chunks.every(c => c.length <= MAX_LYRICS)).toBe(true)
    expect(chunks.join(' ')).toBe(lyrics)
  })

  it('cuts oversized words and clears old lyrics for blank input', () => {
    const p = project(), base = p.tracks[0].clips[0]
    p.tracks[0].clips = [0, 1].map(i => ({ ...structuredClone(base), id: String(i), start: i * 8, lyrics: 'old' }))
    const clips = withSinging(p, 'x'.repeat(501)).tracks[0].clips
    expect(clips.map(c => c.lyrics?.length)).toEqual([500, 1])
    expect(withSinging(p, '[intro]').tracks[0].clips.every(c => !('lyrics' in c))).toBe(true)
    const empty = defaultProject(); empty.tracks = [newTrack('Chords')]
    const copy = withSinging(empty, 'hello')
    expect(copy).toEqual(empty); expect(copy).not.toBe(empty)
  })

  it('assigns syllables to Vocal notes and holds the last vowel', () => {
    expect(sung(withSinging(project(), '[Verse]\nhel-lo bright world\nsing a-long now'))).toEqual(['hel', 'lo', 'bright', 'world', 'sing', 'a', 'long', 'now'])
    expect(sung(withSinging(project(), 'hel-lo'))).toEqual(['hel', 'lo', '~', '~', '~', '~', '~', '~'])
  })

  it('leaves the saved score acceptable to YuE2', () => {
    withSinging(project(), 'hello')
    expect(yue2([text])[0].ok).toBe(true)
    expect(inspectCli(text)).toBe(0)
    // YuE2 rejects a lyric line between the Vocal music and the Ins voice.
    const withWords = text.replace('C4D4E4F4|G4A4B4c4|\n', 'C4D4E4F4|G4A4B4c4|\nw: hel-lo bright world\n')
    expect(yue2([withWords])[0].ok).toBe(false)
    expect(inspectCli(withWords)).toBe(2)
  })
})
