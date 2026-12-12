// The singing voice: lyrics to syllables, syllables to notes, notes to phrases and to sound (with
// the real engine), and voice tracks in saved songs and share links.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Syllable } from '../../src/vendor/chimera/types'
import { DawApp } from '../../src/daw/daw-app'
import { migrateProject, newTrack, TempoMap, type Clip, type Note, type TrackData } from '../../src/daw/project'
import { hashToSong, songToHash } from '../../src/daw/share-link'
import { emptySong, singingSong } from '../../src/daw/templates'
import { loadEngine, lyricsToSyllables, renderJob } from '../../src/daw/voice/engine'
import { assignSyllables, lyricNoteCount, LEAD_SEC, placedClip, planVoiceTrack, voiceNotes, VOICE_RATE } from '../../src/daw/voice/plan'
// imported here, not inside the test: renderer.ts and voice-clips.ts import each other, and an earlier test's app loads the
// renderer lazily; a second dynamic import landing mid-load gets the half-run module and reads ENGINE_BUILD before it is set
import { sampleIdOf } from '../../src/daw/voice/renderer'

import { lyricSlots } from '../../src/daw/voice/lyrics'

const LINE = 'Hello there, I am a voice made of air'
const notes = (pitches: number[], len = 1): Note[] => pitches.map((pitch, i) => ({ start: i * len, dur: len, pitch, vel: 0.8 }))
const clip = (id: string, start: number, n: Note[], lyrics?: string): Clip => ({ id, start, length: 16, notes: n, ...(lyrics ? { lyrics } : {}) })
function voiceTrack(clips: Clip[]): TrackData {
  const t = newTrack('Voice', { kind: 'voice' })
  t.clips = clips
  return t
}

let la: Syllable
beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
  la = lyricsToSyllables('la')[0]
})

describe('singing voice: syllables to notes', () => {
  it('gives every note in the singing demo a syllable', () => {
    const clip = singingSong().tracks.find(t => t.kind === 'voice')!.clips[0]
    expect(lyricsToSyllables(clip.lyrics!).length).toBe(clip.notes.length)
  })

  it('makes a note for each syllable from the singing voice', () => {
    const app = new DawApp()
    const track = app.addTrack('voice')
    const clip = track.clips[0]
    const syllables = lyricsToSyllables(LINE)
    app.makeVoiceNotes(track.id, clip.id, syllables.length)
    expect(clip.notes).toHaveLength(syllables.length)
    app.undo()
    expect(app.clip({ trackId: track.id, clipId: clip.id })?.notes).toHaveLength(8)
  })

  it('makes notes for a hold using the real syllables', () => {
    const text = 'Hap _ py birthday'
    const count = lyricNoteCount(text, lyricsToSyllables)
    expect(count).toBe(5)
    expect(lyricNoteCount('of+the', lyricsToSyllables)).toBe(1)
    const app = new DawApp()
    const track = app.addTrack('voice')
    app.makeVoiceNotes(track.id, track.clips[0].id, count)
    expect(track.clips[0].notes).toHaveLength(5)
    const sung = assignSyllables([{ notes: 5, slots: lyricSlots(text, lyricsToSyllables) }], la)[0]
    expect(sung.map(s => s.syllables[0].text)).toEqual(['Hap', '~', 'py', 'birt', 'hday'])
    expect(sung.flatMap(s => s.syllables).filter(s => !s.melisma)).toEqual(lyricsToSyllables('Hap  py birthday'))
  })

  it('keeps joined pronunciation when explicit splits have the same count', () => {
    const joined = lyricsToSyllables('beautiful')
    const split = lyricsToSyllables('beau-ti-ful')
    const slots = lyricSlots('beau-ti-ful', lyricsToSyllables)
    expect(slots.map(s => s.syllables[0].text)).toEqual(['beau', 'ti', 'ful'])
    expect(slots.map(s => s.syllables[0].nucleus)).toEqual(joined.map(s => s.nucleus))
    expect(slots.map(s => s.syllables[0].onset)).toEqual(joined.map(s => s.onset))
    expect(slots.map(s => s.syllables[0].coda)).toEqual(joined.map(s => s.coda))
    expect(split[0].nucleus).not.toEqual(joined[0].nucleus)
  })

  it('sings each word the way the whole line reads, phrase ends included', () => {
    for (const line of ['Hello there, I am a voice made of air', 'the apple and the tree. A song!', "don't stop: believing?"]) {
      expect(lyricSlots(line, lyricsToSyllables).flatMap(s => s.syllables)).toEqual(lyricsToSyllables(line))
    }
  })

  it('keeps split pronunciation when the syllable count differs', () => {
    const candidates = ['be-autiful', 'b-eautiful', 'h-ap-py', 'beaut-iful', 'of-the']
    const word = candidates.find(w => lyricsToSyllables(w).length !== lyricsToSyllables(w.replace(/-/g, '')).length)
    expect(word).toBeDefined()
    expect(lyricSlots(word!, lyricsToSyllables).flatMap(s => s.syllables)).toEqual(lyricsToSyllables(word!))
  })

  it('reads an English line into syllables', () => {
    expect(lyricsToSyllables(LINE).map(s => s.text)).toEqual(['Hel', 'lo', 'there', 'I', 'am', 'a', 'voice', 'made', 'of', 'air'])
    expect(lyricsToSyllables('  ,. ')).toEqual([])
  })

  it('sings one syllable per note; more syllables than notes wait for the next clip', () => {
    const sung = assignSyllables(
      [
        { notes: 8, slots: lyricSlots(LINE, lyricsToSyllables) },
        { notes: 4, slots: [] },
      ],
      la,
    )
    expect(sung[0].map(s => s.syllables[0].text)).toEqual(['Hel', 'lo', 'there', 'I', 'am', 'a', 'voice', 'made'])
    expect(sung[1].map(s => s.syllables[0].text)).toEqual(['of', 'air', '~', '~'])
  })

  it('holds the last vowel when a clip has fewer syllables than notes', () => {
    const [sung] = assignSyllables([{ notes: 5, slots: lyricSlots('Hi there', lyricsToSyllables) }], la)
    expect(sung.map(s => s.syllables[0].text)).toEqual(['Hi', 'there', '~', '~', '~'])
    for (const held of sung.slice(2)) {
      expect(held.syllables[0].melisma).toBe(true)
      expect(held.syllables[0].onset).toEqual([])
      expect(held.syllables[0].nucleus).toEqual(sung[1].syllables[0].nucleus)
    }
  })

  it('sings "la" in a clip with no words to sing', () => {
    const sung = assignSyllables([{ notes: 2, slots: lyricSlots('one', lyricsToSyllables) }, { notes: 3, slots: [] }], la)
    expect(sung[0].map(s => s.syllables[0].text)).toEqual(['one', '~'])
    expect(sung[1].map(s => s.syllables[0].text)).toEqual(['la', 'la', 'la'])
  })
})

describe('singing voice: notes to phrases', () => {
  const map = new TempoMap(120)

  it('sings one line: the top note of a chord, a later note cuts the one before, notes end with the clip', () => {
    const c: Clip = {
      id: 'c',
      start: 4,
      length: 4,
      notes: [
        { start: 0, dur: 1, pitch: 60, vel: 1 },
        { start: 0, dur: 1, pitch: 64, vel: 1 }, // chord: 64 sings
        { start: 1, dur: 2, pitch: 62, vel: 1 },
        { start: 2, dur: 1, pitch: 65, vel: 1 }, // cuts 62 at beat 2
        { start: 3, dur: 4, pitch: 67, vel: 1 }, // ends with the clip
        { start: 5, dur: 1, pitch: 69, vel: 1 }, // past the clip: not sung
      ],
    }
    // 120 bpm: a beat is half a second, counted from the clip start
    expect(voiceNotes(c, map)).toEqual([
      { start: 0, end: 0.5, pitch: 64 },
      { start: 0.5, end: 1, pitch: 62 },
      { start: 1, end: 1.5, pitch: 65 },
      { start: 1.5, end: 2, pitch: 67 },
    ])
  })

  it('splits phrases at rests, sings through short gaps, and starts the sample before the clip', () => {
    const n = [...notes([60, 62], 1), { start: 2.25, dur: 1, pitch: 64, vel: 1 }, { start: 6, dur: 1, pitch: 65, vel: 1 }]
    const [part] = planVoiceTrack(voiceTrack([clip('a', 8, n, 'one two three four')]), map, lyricsToSyllables, la)
    expect(part.startSec).toBeCloseTo(4 - LEAD_SEC)
    // a 0.125 s gap is sung through; a 1.375 s rest starts a new phrase
    expect(part.job.phrases.map(p => [p.t0, p.notes.map(x => x.beats)])).toEqual([
      [LEAD_SEC, [0.5, 0.625, 0.5]],
      [LEAD_SEC + 3, [0.5]],
    ])
    expect(part.sung).toEqual(['one', 'two', 'three', 'four'])
    expect(part.job.female).toBe(1)
    expect(part.job.firstHz).toBeCloseTo(261.63, 1)
    // the audio clip starts half a second before the voice clip, at the sample's start
    const audio = placedClip(part, 'voice-x', 5, map)
    expect(audio.start).toBeCloseTo(7)
    expect(audio.audio?.offsetSec).toBeCloseTo(0)
    expect(audio.length).toBeCloseTo(10)
  })

  it('splits shared notes equally and carries source information between clips', () => {
    const parts = planVoiceTrack(voiceTrack([
      clip('a', 0, notes([60]), 'Hap _ of+the'),
      clip('b', 16, notes([62, 64])),
    ]), map, lyricsToSyllables, la)
    expect(parts[1].sung).toEqual(['~', 'of the'])
    expect(parts[1].sources).toEqual([
      { clipId: 'a', src: { kind: 'mark', mark: 0 } },
      { clipId: 'a', src: { kind: 'syllable', word: 1, index: 0 } },
    ])
    expect(parts[1].job.phrases[0].notes.map(n => [n.midi, n.beats])).toEqual([[62, 0.5], [64, 0.25], [64, 0.25]])
  })

  it('cuts the lead-in at the start of the song', () => {
    const [part] = planVoiceTrack(voiceTrack([clip('a', 0, notes([60]))]), map, lyricsToSyllables, la)
    const audio = placedClip(part, 'voice-x', 2, map)
    expect(audio.start).toBe(0)
    expect(audio.audio?.offsetSec).toBeCloseTo(LEAD_SEC)
  })

  it('renders the line as singing over the notes', () => {
    const track = voiceTrack([clip('a', 0, notes([60, 62, 64, 65, 67, 65, 64, 62]), LINE)])
    const [part] = planVoiceTrack(track, map, lyricsToSyllables, la)
    const samples = renderJob(part.job)
    const seconds = samples.length / VOICE_RATE
    // 8 notes at 120 bpm = 4 s, after the lead-in, plus a short tail
    expect(seconds).toBeGreaterThan(LEAD_SEC + 4)
    expect(seconds).toBeLessThan(LEAD_SEC + 5.5)
    const rms = (from: number, to: number): number => {
      let s = 0
      for (let i = Math.floor(from * VOICE_RATE); i < to * VOICE_RATE; i++) s += samples[i] ** 2
      return Math.sqrt(s / ((to - from) * VOICE_RATE))
    }
    for (let t = LEAD_SEC; t < LEAD_SEC + 4; t += 0.5) expect(rms(t, t + 0.5), `sound at ${t}s`).toBeGreaterThan(0.01)
    expect(samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThan(1)
  }, 60_000)
})

describe('singing voice: saving and sharing', () => {
  const song = () => {
    const p = emptySong()
    const t = newTrack('Voice', { kind: 'voice' })
    t.voice = { body: 'child', vibrato: 60, breathiness: 0.4 }
    t.clips = [clip('a', 0, notes([60, 62, 64]), LINE), clip('b', 16, notes([67]))]
    p.tracks.push(t)
    return p
  }

  it('keeps the voice and the lyrics in a saved project', () => {
    const back = migrateProject(JSON.parse(JSON.stringify(song())))
    const t = back.tracks[back.tracks.length - 1]
    expect(t.kind).toBe('voice')
    expect(t.voice).toEqual({ body: 'child', vibrato: 60, breathiness: 0.4, lyricRules: 2 })
    expect(t.clips.map(c => c.lyrics)).toEqual([LINE, undefined])
    expect(back.tracks[0].voice).toBeUndefined()
  })

  it('repairs a damaged voice', () => {
    const raw = JSON.parse(JSON.stringify(song()))
    const t = raw.tracks[raw.tracks.length - 1]
    t.voice = { body: 'robot', vibrato: 900, breathiness: 'x' }
    t.clips[0].lyrics = 'x'.repeat(2000)
    t.clips[1].lyrics = '   '
    const back = migrateProject(raw).tracks.at(-1)!
    expect(back.voice).toEqual({ body: 'female', vibrato: 100, breathiness: 0.15, lyricRules: 2 })
    expect(back.clips[0].lyrics).toHaveLength(500)
    expect(back.clips[1].lyrics).toBeUndefined()
  })

  it('survives a share link', async () => {
    const p = song()
    const back = await hashToSong(await songToHash(p))
    expect(back).toEqual(migrateProject(JSON.parse(JSON.stringify(p))))
    expect(back!.tracks.at(-1)!.clips[0].lyrics).toBe(LINE)
  })
})

describe('voice control render compatibility', () => {
  it('keeps defaults bit-identical and measures changed controls', async () => {
    const p = singingSong()
    const track = p.tracks.find(t => t.kind === 'voice')!
    const make = (t: TrackData) => planVoiceTrack(t, new TempoMap(p.bpm, p.tempoMap), lyricsToSyllables, la)[0].job
    const job = make(track)
    // each render is synchronous and slow on a build machine: yield between them, or the worker misses the test runner's
    // messages for minutes and the run fails with an RPC timeout although every test passed
    const pause = () => new Promise(r => setTimeout(r, 0))
    const baseline = renderJob(job)
    await pause()
    const bytes = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
    for (const defaults of [{ vibratoRate: 6 }, { epilarynx: 0 }, { brightness: 0.25 }, { vibratoRate: 6, epilarynx: 0, brightness: 0.25 }]) {
      const explicit = renderJob({ ...job, ...defaults })
      expect(bytes(explicit).equals(bytes(baseline))).toBe(true)
      const t = structuredClone(track); Object.assign(t.voice!, defaults)
      expect(JSON.stringify(make(t))).toBe(JSON.stringify(job))
      expect(sampleIdOf(make(t))).toBe(sampleIdOf(job))
      await pause()
    }
    const migrated = migrateProject(JSON.parse(JSON.stringify(p)))
    const oldJob = make(migrated.tracks.find(t => t.kind === 'voice')!)
    expect(bytes(renderJob(oldJob)).equals(bytes(baseline))).toBe(true)
    expect(JSON.stringify(oldJob)).toBe(JSON.stringify(job))
    await pause()
    for (const defaults of [{ vibratoRate: 6 }, { epilarynx: 0 }, { brightness: 0.25 }, { vibratoRate: 6, epilarynx: 0, brightness: 0.25 }]) {
      const oldTrack = structuredClone(migrated.tracks.find(t => t.kind === 'voice')!)
      Object.assign(oldTrack.voice!, defaults)
      const defaultJob = make(oldTrack)
      expect(JSON.stringify(defaultJob)).toBe(JSON.stringify(oldJob))
      expect(sampleIdOf(defaultJob)).toBe(sampleIdOf(oldJob))
      expect(bytes(renderJob(defaultJob)).equals(bytes(baseline))).toBe(true)
      await pause()
    }
    for (const change of [{ vibratoRate: 4 }, { epilarynx: 0.7 }, { brightness: 0.8 }]) {
      const t = structuredClone(track); Object.assign(t.voice!, change)
      const altered = make(t); const samples = renderJob(altered)
      const changed = samples.reduce((n, value, i) => n + Number(value !== baseline[i]), 0)
      console.log('voice control measurement', JSON.stringify(change), 'samples', samples.length, 'different', changed)
      expect(changed).toBeGreaterThan(0)
      expect(sampleIdOf(altered)).not.toBe(sampleIdOf(job))
      await pause()
    }
    const noVibrato = { ...job, vibrato: 0 }
    const plain = renderJob(noVibrato)
    await pause()
    const rate = renderJob({ ...noVibrato, vibratoRate: 4 })
    const different = rate.reduce((n, value, i) => n + Number(value !== plain[i]), 0)
    let maxDifference = 0
    rate.forEach((v, i) => { maxDifference = Math.max(maxDifference, Math.abs(v - plain[i])) })
    console.log('zero vibrato rate measurement', 'samples', plain.length, 'different', different, 'max difference', maxDifference)
    expect(bytes(rate).equals(bytes(plain))).toBe(true)
    // about 14 full renders: a slower build machine has taken 141 s
  }, 600_000)
})
