// Vitest runs this file in Node; the application TypeScript config omits Node types.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
// @ts-ignore Node types are installed only by some dependencies.
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import type { Syllable } from '../../vendor/chimera/types'
import { newTrack, TempoMap } from '../project'
import { loadEngine, lyricsToSyllables } from './engine'
import { planVoiceTrack, type VoiceJob } from './plan'

// Sung consonants come before the beat, so the vowel lands on it (CHIMERA's sing.rs). Tracks' clips must time them
// exactly as the CHIMERA site's own tunes do: the site plans a tune with planSong at t0 0.35 s (singing.ts:438).

type Segment = { ipa: string; kind: string; t0: number; t1: number }
type Onsets = { word: string; consonant: number | null; vowel: number }

const WORDS = 'stop spring time on'
const BODY = { female: 0, child: 0 }

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

const planSong = (notes: { midi: number; beats: number; syl: Syllable }[], bpm: number, t0: number): Segment[] =>
  call<{ segments: Segment[] }>('planSong', { notes, options: { body: BODY, bpm, t0, vibrato: 0 } }).segments

/** Each syllable's first onset consonant and its vowel, in seconds from that note's beat. */
function onsets(segments: Segment[], syls: Syllable[], beats: number[]): Onsets[] {
  const vowelStarts = segments.flatMap((s, i) => (s.kind === 'vowel' && segments[i - 1]?.kind !== 'vowel' ? [i] : []))
  return syls.map((syl, k) => {
    const v = vowelStarts[k]
    const n = syl.onset.length
    for (let i = v - n; i < v; i++) expect(segments[i].kind).not.toBe('vowel')
    return { word: syl.text, consonant: n ? segments[v - n].t0 - beats[k] : null, vowel: segments[v].t0 - beats[k] }
  })
}

/** The CHIMERA site's way: one tune, 120 bpm, a note to a beat, the first beat at 0.35 s. */
function upstream(syls: Syllable[], shift = 0): Onsets[] {
  const segments = planSong(syls.map((syl, i) => ({ midi: 48 + i, beats: 1, syl })), 120, 0.35 + shift)
  return onsets(segments, syls, syls.map((_, k) => 0.35 + 0.5 * k))
}

/** Tracks' way: a voice clip on the song at beat 4, a note on each beat, planned as the renderer plans it. */
function tracks(syls: Syllable[]): Onsets[] {
  const track = newTrack('Voice', { kind: 'voice' })
  track.voice = { ...track.voice!, body: 'male', mix: undefined }
  track.clips = [{ id: 'c1', start: 4, length: syls.length, lyrics: WORDS, notes: syls.map((_, i) => ({ start: i, dur: 1, pitch: 48 + i, vel: 1 })) }]
  const map = new TempoMap(120, [])
  const la = lyricsToSyllables('la')[0]
  const [part] = planVoiceTrack(track, map, text => lyricsToSyllables(text), la)
  const job = part.job as VoiceJob
  expect(job.phrases).toHaveLength(1)
  const phrase = job.phrases[0]
  // as renderJob: 60 bpm (beats are seconds), times in the sample, which starts at part.startSec on the song
  const segments = planSong(phrase.notes, 60, phrase.t0).map(s => ({ ...s, t0: s.t0 + part.startSec, t1: s.t1 + part.startSec }))
  return onsets(segments, syls, syls.map((_, k) => map.secAtBeat(4 + k)))
}

const ms = (s: number | null): string => (s === null ? '—' : (s * 1000).toFixed(1))
const table = (rows: [string, Onsets[]][]): string =>
  ['word | ' + rows.map(([name]) => `${name} consonant ms | ${name} vowel ms`).join(' | '),
    ...rows[0][1].map((_, k) => rows[0][1][k].word + ' | ' + rows.map(([, r]) => `${ms(r[k].consonant)} | ${ms(r[k].vowel)}`).join(' | '))].join('\n')
const maxDiff = (a: Onsets[], b: Onsets[]): number =>
  Math.max(...a.map((x, k) => Math.max(Math.abs(x.vowel - b[k].vowel), Math.abs((x.consonant ?? 0) - (b[k].consonant ?? 0)))))

describe('sung consonant timing matches CHIMERA', () => {
  it('puts onset consonants before the beat and the vowel on it, exactly as the site does', () => {
    const syls = lyricsToSyllables(WORDS)
    expect(syls.map(s => s.text)).toEqual(['stop', 'spring', 'time', 'on'])
    const site = upstream(syls)
    const ours = tracks(syls)
    // negative control: the consonant started on the beat instead (the plan shifted later by the first word's lead)
    const late = upstream(syls, -site[0].consonant!)
    console.log(table([['Tracks', ours], ['CHIMERA', site], ['late control', late]]))

    expect(maxDiff(ours, site)).toBeLessThan(0.0005)
    for (const row of ours.slice(0, 3)) {
      expect(row.consonant!).toBeLessThan(-0.02)
      expect(Math.abs(row.vowel)).toBeLessThan(0.0005)
    }
    // a word with no onset consonant starts its vowel on the beat
    expect(ours[3].consonant).toBeNull()
    expect(Math.abs(ours[3].vowel)).toBeLessThan(0.0005)
    // the comparison catches a consonant that waits for the beat
    expect(late[0].consonant!).toBeCloseTo(0, 4)
    expect(maxDiff(late, site)).toBeGreaterThan(0.1)
  })
})
