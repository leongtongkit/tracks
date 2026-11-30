import { t } from '../../i18n/i18n'
import type { Syllable } from '../../vendor/chimera/types'
import { endTrack, pushVarLen, trackChunk } from '../midi'
import { TempoMap, type Project, type TrackData } from '../project'
import { words, type SlotSource } from './lyrics'
import { bodyLabel } from './body'
import { PHRASE_GAP_SEC, sungLines } from './plan'

export interface PluginNote {
  start: number; end: number; pitch: number; syllable: Syllable; label: string
  clip: number; through: boolean; nextStart?: number; nextPitch?: number; from?: { clip: number; src: SlotSource }
}

export function pluginNotes(track: TrackData, map: TempoMap, syllablesOf: (s: string) => Syllable[], la: Syllable): PluginNote[] {
  const { clips, lines, sung, labels } = sungLines(track, map, syllablesOf, la)
  const notes: PluginNote[] = []
  let label = 0
  clips.forEach((clip, c) => lines[c].forEach((note, i) => {
    const assigned = sung[c][i]
    const s0 = map.secAtBeat(clip.start) + note.start, s1 = map.secAtBeat(clip.start) + note.end
    assigned.syllables.forEach((syllable, m) => {
      const from = assigned.from && m > 0 && assigned.from.src.kind === 'syllable'
        ? { clip: assigned.from.clip, src: { kind: 'syllable' as const, word: assigned.from.src.word + m, index: 0 } }
        : assigned.from
      const next = lines[c][i + 1]
      notes.push({ start: map.beatAtSec(s0 + (s1 - s0) * m / assigned.syllables.length), end: map.beatAtSec(s0 + (s1 - s0) * (m + 1) / assigned.syllables.length), pitch: note.pitch, syllable, label: labels[label++], clip: c, nextStart: m + 1 < assigned.syllables.length ? map.beatAtSec(s0 + (s1 - s0) * (m + 1) / assigned.syllables.length) : next ? map.beatAtSec(map.secAtBeat(clip.start) + next.start) : undefined, nextPitch: m + 1 < assigned.syllables.length ? note.pitch : next?.pitch, through: m + 1 < assigned.syllables.length || !!next && next.start - note.end < PHRASE_GAP_SEC, from })
    })
  }))
  return notes.sort((a, b) => a.start - b.start)
}

export function pluginLyrics(track: TrackData, notes: PluginNote[], syllablesOf: (s: string) => Syllable[]): string {
  const clips = [...track.clips].filter(c => !c.audio).sort((a, b) => a.start - b.start)
  const tokens: string[] = []
  for (const n of notes) {
    if (n.syllable.melisma) { tokens.push('~'); continue }
    if (!n.from) { tokens.push(n.syllable.melisma ? '~' : 'la'); continue }
    const { clip, src } = n.from
    if (src.kind === 'mark') { tokens.push('~'); continue }
    const text = clips[clip].lyrics ?? '', ws = words(text), word = ws[src.word]
    if (!word) continue
    const pieces = word.text.split('_')
    let prefix = ''
    for (let p = 0; p < pieces.length; p++) {
      const start = p ? syllablesOf(prefix.replace(/_/g, '-')).length : 0
      if (src.index === start) {
        let token = pieces[p]
        if (p === pieces.length - 1) token += text.slice(word.end, ws[src.word + 1]?.start ?? text.length).match(/[,.;:!?，。！？；：、､｡]/u)?.[0] ?? ''
        tokens.push(token)
      }
      prefix += (p ? '_' : '') + pieces[p]
    }
  }
  return tokens.join(' ')
}

export function checkPluginLyrics(readBack: Syllable[], notes: PluginNote[]): string | null {
  for (let i = 0; i < notes.length; i++) {
    const a = readBack[i], b = notes[i].syllable
    if (!a || Boolean(a.melisma) !== Boolean(b.melisma) || (!b.melisma && a.text !== b.text))
      return t('Note {number}: the plugin would sing "{actual}" where Tracks sings "{expected}".', { number: i + 1, actual: a?.text ?? t('(nothing)'), expected: b.text })
  }
  return null
}

export function pluginMidi(project: Project, track: TrackData, notes: PluginNote[], map: TempoMap): Uint8Array {
  const meta = (data: number[], type: number, bytes: number[]): void => { data.push(0xff, type); pushVarLen(data, bytes.length); data.push(...bytes) }
  const conductor: number[] = []
  pushVarLen(conductor, 0); meta(conductor, 0x58, [project.timeSig.num, Math.log2(project.timeSig.den), 24, 8])
  let last = 0
  for (const p of map.points()) {
    const tick = Math.round(p.beat * 480), us = Math.round(60_000_000 / p.bpm)
    pushVarLen(conductor, tick - last); last = tick; meta(conductor, 0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255])
  }
  endTrack(conductor)
  const data: number[] = [], encoder = new TextEncoder()
  pushVarLen(data, 0); meta(data, 3, [...encoder.encode(track.name)])
  const events: { tick: number; on: boolean; note: PluginNote }[] = []
  notes.forEach(n => {
    const start = Math.round(n.start * 480)
    let end = Math.round(n.end * 480)
    if (n.through && n.nextStart !== undefined) end = Math.round(n.nextStart * 480) + (n.nextPitch === n.pitch ? -10 : 15)
    events.push({ tick: start, on: true, note: n }, { tick: Math.max(start + 1, end), on: false, note: n })
  })
  events.sort((a, b) => a.tick - b.tick || Number(a.on) - Number(b.on))
  last = 0
  for (const e of events) {
    pushVarLen(data, e.tick - last); last = e.tick
    if (e.on) { meta(data, 5, [...encoder.encode(e.note.label)]); pushVarLen(data, 0) }
    data.push(e.on ? 0x90 : 0x80, e.note.pitch & 127, e.on ? 96 : 0)
  }
  endTrack(data)
  const chunks = [trackChunk(conductor), trackChunk(data)]
  const out = new Uint8Array(14 + chunks.reduce((n, c) => n + c.length, 0))
  out.set([77, 84, 104, 100]); const view = new DataView(out.buffer)
  view.setUint32(4, 6); view.setUint16(8, 1); view.setUint16(10, 2); view.setUint16(12, 480)
  let offset = 14; for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
  return out
}

export function pluginSettingsText(track: TrackData): string {
  const voice = track.voice!
  const body = voice.mix ? t('{body} (click the body triangle under the Male / Female / Child buttons, press Home, then the Right arrow {right} times and the Down arrow {down} times)', { body: bodyLabel(voice.mix), right: Math.round(voice.mix.female * 20), down: Math.round(voice.mix.child * 20) }) : { male: t('Male'), female: t('Female'), child: t('Child') }[voice.body]
  return t(`CHIMERA plugin settings for "{name}", to sound like Tracks

In the plugin's window:
  Mode: Sing
  Body: {body}
  Posture: leave the face as a new plugin starts it (Tracks sings with that posture)

Plugin parameters (your music app lists them under the plugin):
  Vibrato: {vibrato} ct
  Vibrato Rate: {vibratoRate} Hz
  Breath: 9.0 cmH2O
  Pressed: 55 %
  Bright: {brightness} %
  Breathy: {breathiness} %
  Rough: 10 %
  Fry: 0 %
  Glide: 60 ms
  Ring: {ring} %
  Gain: 0.0 dB
  Restart Lyrics On Play: On

No equivalent in the plugin:
  - The track's volume, pan and effects in Tracks: set them on your music app's track.
  - Note loudness: Tracks' voice ignores it, so every note in the MIDI file has the same velocity (96).
  - Two syllables on one note ("of+the"): the plugin sings one syllable per note, so the MIDI file splits that note.
  - Chords: Tracks sings the top note only, so the MIDI file has only the top note.
  - Tracks plans each phrase before singing it; the plugin sings note by note as your app plays them, so breaths and joins can sound a little different.`, { name: track.name, body, vibrato: voice.vibrato, vibratoRate: (voice.vibratoRate ?? 6).toFixed(1), brightness: Math.round((voice.brightness ?? 0.25) * 100), breathiness: Math.round(voice.breathiness * 100), ring: Math.round((voice.epilarynx ?? 0) * 100) })
}

export function pluginHowToText(trackName: string, base: string): string {
  return t(`Sing "{trackName}" from Tracks in your music app

Tracks works with the free CHIMERA plugin. CHIMERA is made by Jameson Hodge, not by Tracks.

1. Get the free CHIMERA plugin: https://chimera.audio/plugin/
2. Add CHIMERA to a MIDI (instrument) track, set its Mode to Sing, and drop {base}.mid at the start of the song.
3. Open CHIMERA's window and paste everything in {base}-lyrics.txt into its lyrics box. Press play.

To sound closer to Tracks, set the plugin as listed in {base}-settings.txt.`, { trackName, base })
}
