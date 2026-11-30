import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { DawApp } from '../../src/daw/daw-app'
import { migrateProject, TempoMap, type Project, type TrackData } from '../../src/daw/project'
import { singingSong } from '../../src/daw/templates'
import { hashToSong, songToHash } from '../../src/daw/share-link'
import { demoSongs, loadEngine, lyricsToSyllables } from '../../src/daw/voice/engine'
import { fitClip } from '../../src/daw/voice/fit-clip'
import * as port from '../../src/daw/voice/fit'
import { lyricSlots } from '../../src/daw/voice/lyrics'
import { fitMatches, flatSyllables, LEAD_SEC, planVoiceTrack } from '../../src/daw/voice/plan'
import { sampleIdOf } from '../../src/daw/voice/renderer'
import { tunes, type Tune } from '../../src/daw/voice/tunes'
import type { Syllable, SungNote } from '../../src/vendor/chimera/types'

const lines = [
  'Twin-kle, twin-kle, lit-tle star ~, how I won-der what you are.',
  'Hel-lo there - I am a voice ~ made of air.',
]
// The parity tests run the engine's own fitter beside ours; they need a checkout of its source at the
// pinned commit (CHIMERA_SOURCE=<path>) and are skipped without one.
const SOURCE = process.env.CHIMERA_SOURCE
let upstream: typeof port
let moods: Tune[]
let la: Syllable
beforeAll(async () => {
  if (SOURCE) {
    const bundle = await build({
      entryPoints: [`${SOURCE}/src/song/fit.ts`],
      bundle: true, write: false, format: 'esm', platform: 'node',
      plugins: [{ name: 'type-stubs', setup(b) {
        b.onResolve({ filter: /(?:wasm\/types|song\/tunes|\.\/tunes)(?:\.ts)?$/ }, () => ({ path: 'types', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export {}', loader: 'ts' }))
      } }],
    })
    upstream = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`)
  }
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
  moods = tunes(demoSongs()).filter(t => ['dreamy', 'joyful'].includes(t.id))
  la = lyricsToSyllables('la')[0]
})

function fitted(line: string, tune: Tune) {
  const app = new DawApp()
  const track = app.addTrack('voice')
  const clip = track.clips[0]
  const result = fitClip(tune, line, lyricSlots(line, lyricsToSyllables, 2), track.voice!, 0)
  app.applyVoiceFit(track.id, clip.id, result.lyrics, result)
  return { app, track, clip, result, map: new TempoMap(tune.bpm) }
}

function sung(track: TrackData, map: TempoMap) {
  return planVoiceTrack(track, map, lyricsToSyllables, la).flatMap(p => p.job.phrases.flatMap(phrase => phrase.notes))
}
type Compared = { midi: number; start: number; length: number; text: string; hold: boolean; phraseEnd: boolean }
function upstreamNotes(notes: SungNote[]): Compared[] {
  let start = 0
  return notes.map(n => {
    const note = { midi: n.midi, start, length: n.beats, text: n.syl.text, hold: !!n.syl.melisma, phraseEnd: n.syl.phraseEnd }
    start += n.beats
    return note
  })
}
function plannedNotes(track: TrackData, map: TempoMap, bpm: number): Compared[] {
  const part = planVoiceTrack(track, map, lyricsToSyllables, la)[0]
  return part.job.phrases.flatMap(phrase => {
    let start = (phrase.t0 - LEAD_SEC) * bpm / 60
    return phrase.notes.map(n => {
      const length = n.beats * bpm / 60
      const note = { midi: n.midi, start, length, text: n.syl.text, hold: !!n.syl.melisma, phraseEnd: n.syl.phraseEnd }
      start += length
      return note
    })
  })
}
function matches(a: Compared | undefined, b: Compared | undefined): boolean {
  return !!a && !!b && a.midi === b.midi && Math.abs(a.start - b.start) < 1e-8 && Math.abs(a.length - b.length) < 1e-8 && a.text === b.text && a.hold === b.hold && a.phraseEnd === b.phraseEnd
}

describe('fitted singing parity', () => {
  it.skipIf(!SOURCE)('compares the site input through fitting, app and planner', () => {
    const cases = lines.flatMap(line => moods.map(tune => {
      const source = lyricsToSyllables(line)
      const expected = upstream.fitSong(tune, source, tune.octave.female * 12)
      const { track, result, map } = fitted(line, tune)
      const flat = flatSyllables(lyricSlots(line, lyricsToSyllables, 2)).map(x => x.syl)
      const tracksInput = upstream.fitSong(tune, flat, tune.octave.female * 12)
      expect(result.notes).toEqual(tracksInput.notes)
      const actual = plannedNotes(track, map, tune.bpm)
      const adapted = upstreamNotes(tracksInput.notes)
      expect(actual).toHaveLength(adapted.length)
      expect(actual.every((n, i) => matches(n, adapted[i]))).toBe(true)
      const site = upstreamNotes(expected.notes)
      const notes = Array.from({ length: Math.max(site.length, actual.length) }, (_, i) => ({ i, upstream: site[i] ?? null, tracks: actual[i] ?? null, match: matches(site[i], actual[i]) }))
      const matched = notes.filter(n => n.match).length
      expect(matched).toBe(notes.length)
      return { line, mood: tune.name, notes, matched, total: notes.length }
    }))
    if (process.env.FIT_PARITY_OUT) writeFileSync(process.env.FIT_PARITY_OUT, JSON.stringify({ cases }, null, 2) + '\n')
    expect(cases).toHaveLength(4)
  })

  it('uses different melodies for Dreamy and Joyful', () => {
    const sequences = moods.map(t => fitted(lines[0], t).clip.notes.map(n => [n.pitch, n.start, n.dur]))
    expect(sequences[0]).not.toEqual(sequences[1])
  })

  it('needs the fit record to place a mid-clip held syllable', () => {
    const { track, clip, result, map } = fitted('Hello world', moods[0])
    expect(result.from.some((n, i) => i > 0 && i < result.from.length - 1 && n === result.from[i - 1])).toBe(true)
    const withFit = sung(track, map).map(n => [n.syl.text, !!n.syl.melisma])
    delete clip.fit
    expect(sung(track, map).map(n => [n.syl.text, !!n.syl.melisma])).not.toEqual(withFit)
  })

  it('invalidates a fit on timing, note count or lyric edits, but not pitch', () => {
    const { clip } = fitted(lines[0], moods[0])
    expect(fitMatches(clip)).toBe(true)
    const pitch = structuredClone(clip); pitch.notes[0].pitch++
    expect(fitMatches(pitch)).toBe(true)
    const moved = structuredClone(clip); moved.notes[0].start += 0.25
    expect(fitMatches(moved)).toBe(false)
    const added = structuredClone(clip); added.notes.push({ ...added.notes[0], start: added.length })
    expect(fitMatches(added)).toBe(false)
    const words = structuredClone(clip); words.lyrics += ' changed'
    expect(fitMatches(words)).toBe(false)
  })

  it('keeps existing saved-song jobs and sample IDs exactly unchanged', () => {
    // SAVED_SONGS=<path to a JSON array of saved projects> adds real saved songs to the check
    const saved = process.env.SAVED_SONGS ? JSON.parse(readFileSync(process.env.SAVED_SONGS, 'utf8')) as Project[] : []
    for (const original of [...saved, singingSong()]) {
      const project = migrateProject(original)
      expect(original.tracks.flatMap(t => [...t.clips, ...(t.session ?? [])]).every(c => c.fit === undefined)).toBe(true)
      const forced = structuredClone(project)
      for (const track of forced.tracks) for (const clip of [...track.clips, ...(track.session ?? [])]) delete clip.fit
      const map = new TempoMap(project.bpm, project.tempoMap)
      for (let i = 0; i < project.tracks.length; i++) {
        const jobs = planVoiceTrack(project.tracks[i], map, lyricsToSyllables, la).map(p => p.job)
        const noFit = planVoiceTrack(forced.tracks[i], map, lyricsToSyllables, la).map(p => p.job)
        expect(jobs.map(job => JSON.stringify(job))).toEqual(noFit.map(job => JSON.stringify(job)))
        expect(jobs.map(sampleIdOf)).toEqual(noFit.map(sampleIdOf))
      }
    }
  })

  it('migrates valid fits, drops malformed fits, and retains fits in a save and load round trip', async () => {
    const { app, track, clip } = fitted(lines[0], moods[0])
    const expected = structuredClone(clip.fit)
    const valid = migrateProject(JSON.parse(JSON.stringify(app.project)))
    expect(valid.tracks.find(t => t.id === track.id)!.clips[0].fit).toEqual(expected)
    const malformed = JSON.parse(JSON.stringify(app.project))
    malformed.tracks.find((t: TrackData) => t.id === track.id).clips[0].fit.from = ['bad']
    expect(migrateProject(malformed).tracks.find(t => t.id === track.id)!.clips[0].fit).toBeUndefined()
    const restored = await hashToSong(await songToHash(app.project))
    expect(restored!.tracks.find(t => t.id === track.id)!.clips[0].fit).toEqual(expected)
  })
})
