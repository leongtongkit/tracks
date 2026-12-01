import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { defaultProject, newTrack, TempoMap, type Clip, type TrackData } from '../../src/daw/project'
import { singingSong } from '../../src/daw/templates'
import { loadEngine, lyricsToSyllables } from '../../src/daw/voice/engine'
import { planVoiceTrack } from '../../src/daw/voice/plan'
import { checkPluginLyrics, pluginHowToText, pluginLyrics, pluginMidi, pluginNotes, pluginSettingsText } from '../../src/daw/voice/plugin-export'
import type { Syllable } from '../../src/vendor/chimera/types'

let la: Syllable
beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
  la = lyricsToSyllables('la')[0]
})
const clip = (lyrics: string, count: number, start = 0): Clip => ({ id: String(start), start, length: 16, lyrics, notes: Array.from({ length: count }, (_, i) => ({ start: i, dur: 1, pitch: 60 + i, vel: 0.8 })) })
const voice = (...clips: Clip[]): TrackData => { const t = newTrack('Voice', { kind: 'voice' }); t.clips = clips; return t }
function make(track: TrackData, map = new TempoMap(120)) {
  const notes = pluginNotes(track, map, lyricsToSyllables, la)
  const lyrics = pluginLyrics(track, notes, lyricsToSyllables)
  return { notes, lyrics }
}
function parse(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const events: { tick: number; status: number; type?: number; data: number[] }[] = []
  let p = 14
  for (let t = 0; t < view.getUint16(10); t++) {
    const end = p + 8 + view.getUint32(p + 4); p += 8; let tick = 0
    const variable = () => { let n = 0, b: number; do { b = bytes[p++]; n = n * 128 + (b & 127) } while (b & 128); return n }
    while (p < end) {
      tick += variable(); const status = bytes[p++]
      if (status === 255) { const type = bytes[p++], len = variable(); events.push({ tick, status, type, data: [...bytes.slice(p, p + len)] }); p += len }
      else { events.push({ tick, status, data: [bytes[p++], bytes[p++]] }) }
    }
  }
  return events
}
describe('CHIMERA export', () => {
  it('exports the singing demo and checks alignment', () => {
    const project = singingSong(), track = project.tracks.find(t => t.kind === 'voice')!, map = new TempoMap(project.bpm, project.tempoMap)
    const { notes, lyrics } = make(track, map)
    expect(notes).toHaveLength(16)
    expect(notes.length).toBe(planVoiceTrack(track, map, lyricsToSyllables, la).flatMap(p => p.job.phrases.flatMap(x => x.notes)).length)
    expect(lyrics).toBe('We sing beneath the summer sun and let the music take us home')
    expect(checkPluginLyrics(lyricsToSyllables(lyrics), notes)).toBeNull()
    expect(checkPluginLyrics(lyricsToSyllables(lyrics.split(' ').slice(1).join(' ')), notes)).toMatch(/Note 1:/)
    const events = parse(pluginMidi(project, track, notes, map))
    expect(events.filter(e => e.status === 0x90)).toHaveLength(16)
    expect(events.filter(e => e.type === 5)).toHaveLength(16)
    expect(events.find(e => e.type === 0x51)?.data).toEqual([9, 39, 192])
    expect(events.find(e => e.type === 0x58)?.data).toEqual([4, 2, 24, 8])
  })
  it('places punctuation before a hold', () => {
    const { notes, lyrics } = make(voice(clip('Twin-kle star _, how I won-der', 8)))
    expect(lyrics).toBe('Twin-kle star, ~ how I won-der')
    expect(notes.map(n => n.syllable.text)).toEqual(['Twin', 'kle', 'star', '~', 'how', 'I', 'won', 'der'])
    expect(checkPluginLyrics(lyricsToSyllables(lyrics), notes)).toBeNull()
  })
  it('splits shared notes and words with internal holds', () => {
    const a = make(voice(clip('sing of+the sun', 4)))
    expect(a.notes).toHaveLength(5); expect(a.lyrics).toBe('sing of the sun ~'); expect(checkPluginLyrics(lyricsToSyllables(a.lyrics), a.notes)).toBeNull()
    expect(a.notes[1].end - a.notes[1].start).toBeCloseTo(0.5)
    expect(a.notes[2].end - a.notes[2].start).toBeCloseTo(0.5)
    const b = make(voice(clip('hap_py day', 4)))
    expect(b.notes).toHaveLength(4); expect(b.lyrics).toBe('hap ~ py day')
  })
  it('carries words between clips and fills notes', () => {
    expect(make(voice(clip('one two three', 2), clip('four', 2, 4))).lyrics).toBe('one two three four')
    expect(make(voice(clip('', 3))).lyrics).toBe('la la la')
    expect(make(voice(clip('one', 3))).lyrics).toBe('one ~ ~')
    expect(make(voice(clip('_ one', 1))).lyrics).toBe('one')
  })
  it('writes tempo changes and phrase note ends', () => {
    const project = defaultProject(); project.bpm = 120; project.tempoMap = [{ beat: 4, bpm: 60 }]
    const c = clip('one two three four', 4); c.notes = [0, 1, 2, 4].map((start, i) => ({ start, dur: 1, pitch: [60, 62, 62, 64][i], vel: 1 }))
    const track = voice(c), map = new TempoMap(project.bpm, project.tempoMap), { notes } = make(track, map)
    const events = parse(pluginMidi(project, track, notes, map))
    expect(events.filter(e => e.type === 0x51).map(e => e.data)).toEqual([[7, 161, 32], [15, 66, 64]])
    expect(events.filter(e => e.status === 0x90).map(e => e.tick)).toEqual([0, 480, 960, 1920])
    expect(events.filter(e => e.status === 0x80).map(e => e.tick)).toEqual([495, 950, 1440, 2400])
  })
  it('describes settings and the three steps', () => {
    const t = voice(clip('one', 1)); t.voice = { ...t.voice!, body: 'female', vibrato: 35, breathiness: 0.15 }
    const settings = pluginSettingsText(t)
    for (const text of ['Body: Female', 'Vibrato: 35 ct', 'Breathy: 15 %', 'Breath: 9.0 cmH2O', 'Pressed: 55 %']) expect(settings).toContain(text)
    const how = pluginHowToText('Voice', 'song-Voice-chimera')
    expect(how).toContain('Tracks works with the free CHIMERA plugin.')
    expect(how).toContain('https://chimera.audio/plugin/')
    expect(how.match(/^\d\. /gm)).toHaveLength(3)
  })
})

it('exports lone holds for the plugin', () => {
  const { notes, lyrics } = make(voice(clip('Twin-kle star ~ how', 5)))
  expect(lyrics).toBe('Twin-kle star ~ how')
  expect(checkPluginLyrics(lyricsToSyllables(lyrics), notes)).toBeNull()
})
