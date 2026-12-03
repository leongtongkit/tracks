// What a singing voice track sings, worked out from the project alone (no engine here, so it is
// cheap and testable). Each clip sings its notes one at a time: where notes overlap the top one
// of a chord is kept and a later note cuts off the one before it. The syllables of the track's
// lyrics are handed out in timeline order, one per note: a clip with more notes than syllables
// holds its last vowel over the rest; syllables left over wait for the next clip; a clip with
// nothing to sing sings "la".

import type { Syllable, SungNote } from '../../vendor/chimera/types'
import { normaliseVoiceControls, TempoMap, type Clip, type TrackData, type VoiceLang, type VoicePatch } from '../project'
import { tipPlaced, type PlayControls } from './controls'
import { ARTIC_SLOTS, SOURCE_SLOTS, voiceState } from './voice-state'
import { bodyMix } from './body'
import { fitMatches } from './clip-checks'
import { tidySyllableLabels } from './syllable-labels'
import { lyricSlots, type NoteSlot, type SlotSource } from './lyrics'
import type { BeatStep } from './beat-format'
import { creatureKeyHz, type CreatureClip } from './creature-format'

// kept apart and small, so the studio's first load does not carry the planner
export { bodyMix, fitMatches }
export { hasVoice } from './clip-checks'

/** sample rate of the rendered singing */
export const VOICE_RATE = 44100
/** the sample starts this long before its clip, so the first consonants can land before the beat */
export const LEAD_SEC = 0.5
/** the beat player puts step 0 this long after its engine starts (BeatPlayer::HORIZON) */
export const BEAT_LEAD_SEC = 0.2
/** a rest this long (s) ends a phrase; a shorter one is sung through */
export const PHRASE_GAP_SEC = 0.25
/** shortest note the voice is asked to sing (s) */
const MIN_NOTE_SEC = 0.04
const EPS = 1e-6

export interface VoiceNote {
  start: number // seconds after the clip starts
  end: number
  pitch: number
}

/** The clip's notes as one line, in seconds after the clip starts. */
export function voiceNotes(clip: Clip, map: TempoMap): VoiceNote[] {
  const beats = clip.notes
    .filter(n => n.start < clip.length - EPS)
    .map(n => ({ start: n.start, end: Math.min(n.start + n.dur, clip.length), pitch: n.pitch }))
    .sort((a, b) => a.start - b.start || b.pitch - a.pitch)
  const line: { start: number; end: number; pitch: number }[] = []
  for (const n of beats) {
    const last = line[line.length - 1]
    if (last && n.start < last.end - EPS) {
      if (n.start - last.start < EPS) continue // a chord: the top note sings
      last.end = n.start
    }
    line.push({ ...n })
  }
  const t0 = map.secAtBeat(clip.start)
  const sec = (b: number): number => map.secAtBeat(clip.start + b) - t0
  return line.map(n => ({ start: sec(n.start), end: sec(n.end), pitch: n.pitch }))
}

/** A held vowel: the syllable before it carries on to this note (its coda waits for the last hold). */
export function hold(prev: Syllable): Syllable {
  // a Finnish diphthong's off-glide share goes with it, as the engine's own "-" hold does
  return { text: '~', onset: [], nucleus: prev.nucleus, coda: [], melisma: true, wordEnd: prev.wordEnd, phraseEnd: false, ...(prev.offglideShare !== undefined ? { offglideShare: prev.offglideShare } : {}) }
}

/**
 * Hand out syllables to notes. `clips` are one track's clips in timeline order, each with its
 * note count and the syllables of its own lyrics. Returns the syllable each note sings.
 */
export function lyricNoteCount(text: string, syllablesOf: (text: string) => Syllable[], rules: 1 | 2 = 1): number {
  const slots = lyricSlots(text, syllablesOf, rules)
  while (slots[0]?.hold) slots.shift()
  return slots.length
}

export interface AssignedNote {
  syllables: Syllable[]
  from?: { clip: number; src: SlotSource }
}
/** The syllables a clip's words sing, one by one, as the tune fitter reads them: a hold repeats the vowel before it. */
export function flatSyllables(slots: NoteSlot[]): { syl: Syllable; src: SlotSource }[] {
  const out: { syl: Syllable; src: SlotSource }[] = []
  for (const slot of slots) {
    if (slot.hold) {
      const previous = out.at(-1)
      if (previous) out.push({ syl: { ...hold(previous.syl), phraseEnd: !!slot.phraseEnd }, src: slot.src })
    } else for (const syl of slot.syllables) out.push({ syl, src: slot.src })
  }
  return out
}

export function assignSyllables(clips: { notes: number; slots: NoteSlot[] }[], la: Syllable): AssignedNote[][] {
  let waiting: { slot: NoteSlot; clip: number }[] = []
  let previous: Syllable | undefined
  return clips.map((c, clip) => {
    const queue = [...waiting, ...c.slots.map(slot => ({ slot, clip }))]
    const sung: AssignedNote[] = []
    while (sung.length < c.notes && queue.length) {
      const next = queue.shift()!
      if (next.slot.hold) {
        if (previous) sung.push({ syllables: [{ ...hold(previous), phraseEnd: !!next.slot.phraseEnd }], from: { clip: next.clip, src: next.slot.src } })
      } else if (next.slot.syllables.length) {
        sung.push({ syllables: next.slot.syllables, from: { clip: next.clip, src: next.slot.src } })
        previous = next.slot.syllables.at(-1)
      }
    }
    waiting = queue
    if (!sung.length) return Array.from({ length: c.notes }, () => ({ syllables: [la] }))
    const last = sung[sung.length - 1].syllables.at(-1)!
    while (sung.length < c.notes) sung.push({ syllables: [hold(last)] })
    return sung
  })
}

export interface VoicePhrase {
  t0: number // seconds into the sample
  notes: SungNote[] // beats are seconds (planned at 60 bpm)
}

/** One clip's sound, ready for the engine: render `phrases` into a sample that starts at `startSec` on the song. */
export interface VoiceJob {
  female: number
  child: number
  vibrato: number // cents
  breathiness: number // 0..1
  vibratoRate?: number
  epilarynx?: number
  brightness?: number
  play?: PlayControls // the Play controls the voice was given (never its pitch: the notes set that)
  firstHz: number
  phrases: VoicePhrase[]
}

/** A speech clip: the engine holds the voice's whole state (`source`, `artic` in the engine's slot order) and says the text. */
export interface SpeechJob {
  kind: 'speech'
  placed?: true
  female: number
  child: number
  source: number[]
  artic: number[]
  lang?: VoiceLang
  ipa?: true // the text is IPA
  rate: number
  f0: number // the voice's pitch: its Pitch control, or the body's own
  text: string
  from: number // the line it starts on
  /** null: the clip says its text at its start; otherwise each note says the next line, transposed by `semis` */
  notes: { t: number; semis: number }[] | null
}

/** A Play clip: the voice holds its mouth shape and its notes set the pitch and open the breath, as the site's keys do. */
export interface PlayJob {
  kind: 'play'
  placed?: true
  female: number
  child: number
  source: number[]
  artic: number[]
  events: { t: number; f0?: number; gate: number }[]
}

/** A beatbox clip: the engine's own beat player plays the pattern from the voice's state, at the song's tempo, until the clip ends. */
export interface BeatJob {
  kind: 'beat'
  placed?: true
  female: number
  child: number
  source: number[]
  artic: number[] // the voice's; the worker puts the beatbox's ready pose on it, as the site does
  steps: (BeatStep | null)[]
  swing: number
  tempo: { step: number; bpm: number }[] // the song's tempo from each step on (step 0 first)
  count: number // the steps the clip plays: the pattern loops until then
  mic: boolean
}

/** A creature clip: the creature's own engine plays the notes. Pitches are Hz in the creature's pitch range. */
export interface CreatureJob {
  kind: 'creature'
  creature: string
  params: Record<string, number> // the clip's saved controls, by key
  /** the held voice: a note sets the pitch and opens the gate (what the site's keys do with "Held voice") */
  held: { t: number; hz?: number; gate: number }[]
  /** with a call chosen: each note starts it at this pitch (the call carries its own gate); empty for the held voice */
  call?: string
  starts: { t: number; hz: number }[]
}

export type AnyVoiceJob = VoiceJob | SpeechJob | PlayJob | BeatJob | CreatureJob

export interface VoicePart {
  clipId: string
  startSec: number // where the sample's first frame sits on the song (may be before 0)
  job: AnyVoiceJob
  sung: string[] // what each note sings, for the clip panel
  intervals: { start: number; end: number; breath?: true }[] // for the clip panel too: never part of the sound
  sources: ({ clipId: string; src: SlotSource } | null)[]
}

const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12)

/**
 * Split one clip's line into phrases at rests, with times counted from the sample's start. Inside
 * a phrase each note lasts until the next one starts (a short rest is sung through).
 */
function phrases(notes: VoiceNote[], syllables: AssignedNote[], ends?: number[]): VoicePhrase[] {
  const out: VoicePhrase[] = []
  let cur: VoicePhrase | null = null
  notes.forEach((n, i) => {
    const next = notes[i + 1]
    if (!cur) out.push((cur = { t0: LEAD_SEC + n.start, notes: [] }))
    const through = next !== undefined && next.start - n.end < PHRASE_GAP_SEC
    const beats = through ? next.start - n.start : Math.max(n.end - n.start, MIN_NOTE_SEC)
    for (const syl of syllables[i].syllables) cur.notes.push({ midi: n.pitch, beats: beats / syllables[i].syllables.length, syl })
    if (!through || ends?.includes(i)) cur = null
  })
  return out
}

export function sungLines(track: TrackData, map: TempoMap, syllablesOf: (lyrics: string) => Syllable[], la: Syllable) {
  const clips = [...track.clips].filter(c => !c.audio && !c.speech && !c.play && !c.beat && !c.creature).sort((a, b) => a.start - b.start)
  const lines = clips.map(c => voiceNotes(c, map))
  const sung = assignSyllables(
    clips.map((c, i) => ({ notes: lines[i].length, slots: c.lyrics ? lyricSlots(c.lyrics, syllablesOf, track.voice?.lyricRules ?? 1) : [] })),
    la,
  )
  clips.forEach((clip, i) => {
    const fit = clip.fit
    if (!fit || !clip.lyrics || !fitMatches(clip) || lines[i].length !== fit.starts.length || fit.from.length !== fit.starts.length) return
    const flat = flatSyllables(lyricSlots(clip.lyrics, syllablesOf, track.voice?.lyricRules ?? 1))
    if (fit.from.some(n => !Number.isInteger(n) || !flat[n])) return
    sung[i] = fit.from.map((n, j) => {
      const held = j > 0 && fit.from[j - 1] === n
      const syl = held ? hold(flat[n].syl) : { ...flat[n].syl }
      return { syllables: [{ ...syl, phraseEnd: fit.ends.includes(j) }], from: { clip: i, src: flat[n].src } }
    })
  })
  const allSung = sung.flat().flatMap(n => n.syllables)
  const labels = tidySyllableLabels(allSung.map(s => s.text), allSung.map(s => s.wordEnd))
  return { clips, lines, sung, labels }
}

/** Everything a voice track sings, clip by clip. `syllablesOf` reads a lyrics line into syllables. */
export function planVoiceTrack(track: TrackData, map: TempoMap, syllablesOf: (lyrics: string) => Syllable[], la: Syllable): VoicePart[] {
  const voice = track.voice
  if (track.kind !== 'voice' || !voice) return []
  const { clips, lines, sung, labels } = sungLines(track, map, syllablesOf, la)
  let labelOffset = 0
  const parts: VoicePart[] = []
  clips.forEach((clip, i) => {
    if (!lines[i].length) return
    const clipLabels = sung[i].map(note => {
      const label = labels.slice(labelOffset, labelOffset + note.syllables.length).join(' ')
      labelOffset += note.syllables.length
      return label
    })
    parts.push({
      clipId: clip.id,
      startSec: map.secAtBeat(clip.start) - LEAD_SEC,
      job: {
        ...bodyMix(voice),
        vibrato: voice.vibrato,
        breathiness: voice.breathiness,
        firstHz: hz(lines[i][0].pitch),
        phrases: phrases(lines[i], sung[i], clip.fit && fitMatches(clip) ? clip.fit.ends : undefined),
        ...normaliseVoiceControls(voice),
        ...sungPlay(voice.play),
      },
      sung: clipLabels,
      intervals: lines[i].map((n, j) => ({
        start: map.beatAtSec(map.secAtBeat(clip.start) + n.start) - clip.start,
        end: map.beatAtSec(map.secAtBeat(clip.start) + n.end) - clip.start,
        ...(sung[i][j]?.syllables.at(-1)?.phraseEnd ? { breath: true as const } : {}),
      })),
      sources: sung[i].map(n => n.from ? { clipId: clips[n.from.clip].id, src: n.from.src } : null),
    })
  })
  for (const clip of track.clips) {
    if (clip.audio) continue
    const job = clip.creature ? creatureJob(voice, clip, map) : clip.beat ? beatJob(voice, clip, map) : clip.speech ? speechJob(voice, clip, map) : clip.play ? playJob(voice, clip, map) : null
    if (job) parts.push({ clipId: clip.id, startSec: map.secAtBeat(clip.start) - (job.kind === 'beat' ? BEAT_LEAD_SEC : LEAD_SEC), job, sung: [], intervals: [], sources: [] })
  }
  return parts
}

/** The Play controls a sung clip takes: all but the pitch, and only when there are some. */
function sungPlay(play: PlayControls | undefined): { play?: PlayControls } {
  if (!play) return {}
  const { f0: _pitch, ...source } = play.source ?? {}
  const kept: PlayControls = { ...(Object.keys(source).length ? { source } : {}), ...(play.artic ? { artic: play.artic } : {}) }
  return kept.source || kept.artic ? { play: kept } : {}
}

/** The voice's whole state in the engine's slot order, and its pitch. `whisper`: the voice's Whisper
 *  applies (Play notes and Breathe; the site's Whisper is Play's alone, so speech stays voiced). */
export function engineState(voice: VoicePatch, whisper = false) {
  const state = voiceState({ ...bodyMix(voice), ...voice })
  if (whisper && voice.whisper) state.source.voiced = 0
  return { source: SOURCE_SLOTS.map(k => state.source[k]), artic: ARTIC_SLOTS.map(k => state.artic[k]), f0: state.source.f0 }
}

export function speechJob(voice: VoicePatch, clip: Clip, map: TempoMap): SpeechJob | null {
  const speech = clip.speech
  if (!speech || !speech.text.trim()) return null
  const { source, artic, f0 } = engineState(voice)
  const notes = voiceNotes(clip, map)
  return {
    kind: 'speech', ...bodyMix(voice), source, artic, ...(tipPlaced(voice.play) ? { placed: true as const } : {}),
    ...(speech.lang ? { lang: speech.lang } : {}),
    ...(speech.ipa ? { ipa: true as const } : {}),
    rate: speech.rate, f0, text: speech.text, from: speech.from ?? 0,
    notes: notes.length ? notes.map(n => ({ t: LEAD_SEC + n.start, semis: n.pitch - 60 })) : null,
  }
}

/** The site's key logic over a clip's notes: a note sets the pitch and opens the breath; letting go falls back to the latest note still held, and the breath closes with the last. Pitches are MIDI numbers. */
function keyEvents(clip: Clip, map: TempoMap): { t: number; pitch?: number; gate: number }[] {
  const t0 = map.secAtBeat(clip.start)
  const sec = (b: number): number => LEAD_SEC + map.secAtBeat(clip.start + b) - t0
  const edges = clip.notes
    .filter(n => n.start < clip.length - EPS && n.dur > 0)
    .flatMap((n, i) => [{ t: sec(n.start), on: true, pitch: n.pitch, i }, { t: sec(Math.min(n.start + n.dur, clip.length)), on: false, pitch: n.pitch, i }])
    .sort((a, b) => a.t - b.t || Number(a.on) - Number(b.on) || a.i - b.i)
  const held: number[] = []
  const events: { t: number; pitch?: number; gate: number }[] = []
  for (const e of edges) {
    if (e.on) {
      const at = held.indexOf(e.pitch)
      if (at >= 0) held.splice(at, 1)
      held.push(e.pitch)
      events.push({ t: e.t, pitch: e.pitch, gate: 1 })
    } else {
      const at = held.lastIndexOf(e.pitch)
      if (at < 0) continue
      held.splice(at, 1)
      events.push(held.length ? { t: e.t, pitch: held[held.length - 1], gate: 1 } : { t: e.t, gate: 0 })
    }
  }
  return events
}

/** The site's keys: a note sets the pitch and opens the breath; letting go falls back to the latest note still held, and the breath closes with the last. */
export function playJob(voice: VoicePatch, clip: Clip, map: TempoMap): PlayJob | null {
  const events = keyEvents(clip, map).map(e => (e.pitch === undefined ? { t: e.t, gate: e.gate } : { t: e.t, f0: hz(e.pitch), gate: e.gate }))
  if (!events.length) return null
  const { source, artic } = engineState(voice, true)
  return { kind: 'play', ...bodyMix(voice), source, artic, ...(tipPlaced(voice.play) ? { placed: true as const } : {}), events }
}

/** The pitch control's range (Hz) of each creature, as the engine's catalog gives it (creature.test.ts holds the two together): the planner has no engine to ask. */
export const CREATURE_PITCH_RANGE: Record<CreatureClip['id'], { key: string; min: number; max: number }> = {
  songbird: { key: 'pitch', min: 400, max: 9000 },
  seal: { key: 'pitch', min: 40, max: 6000 },
  alligator: { key: 'pitch', min: 12, max: 120 },
  elephant: { key: 'pitch', min: 8, max: 45 },
}

/** A creature clip's notes as the site's keys play them: the held voice, or (with a call) one call per note. */
export function creatureJob(_voice: VoicePatch, clip: Clip, map: TempoMap): CreatureJob | null {
  const c = clip.creature
  if (!c) return null
  const range = CREATURE_PITCH_RANGE[c.id]
  const toHz = (midi: number): number => creatureKeyHz(midi, range.min, range.max)
  const held = keyEvents(clip, map).map(e => (e.pitch === undefined ? { t: e.t, gate: e.gate } : { t: e.t, hz: toHz(e.pitch), gate: e.gate }))
  if (!held.length) return null
  const starts = voiceNotes(clip, map).map(n => ({ t: LEAD_SEC + n.start, hz: toHz(n.pitch) }))
  return { kind: 'creature', creature: c.id, params: c.params, held, ...(c.call ? { call: c.call } : {}), starts: c.call ? starts : [] }
}

/** A beatbox clip's pattern, looped over the clip at the song's tempo where the clip is. */
export function beatJob(voice: VoicePatch, clip: Clip, map: TempoMap): BeatJob | null {
  const beat = clip.beat
  const count = Math.floor(clip.length * 4 + EPS)
  if (!beat || count < 1 || !beat.steps.some(Boolean)) return null
  const tempo = [{ step: 0, bpm: map.bpmAtBeat(clip.start) }]
  for (const p of map.points()) {
    const step = Math.round((p.beat - clip.start) * 4)
    if (step <= 0 || step >= count) continue
    if (tempo[tempo.length - 1].step === step) tempo.pop()
    if (p.bpm !== tempo[tempo.length - 1].bpm) tempo.push({ step, bpm: p.bpm })
  }
  const { source, artic } = engineState(voice)
  return {
    kind: 'beat', ...bodyMix(voice), source, artic, ...(tipPlaced(voice.play) ? { placed: true as const } : {}),
    steps: beat.steps, swing: beat.swing, tempo, count, mic: beat.mic,
  }
}

/** The audio clip that plays a rendered part on the song timeline. */
export function placedClip(part: VoicePart, sampleId: string, sampleSec: number, map: TempoMap): Clip {
  const from = Math.max(0, part.startSec)
  const start = map.beatAtSec(from)
  const end = map.beatAtSec(part.startSec + sampleSec)
  // warp 'off': the sample plays at its own speed; it was timed to the tempo when it was rendered
  const audio = { sampleId, offsetSec: from - part.startSec, gain: 1, warp: 'off' as const, origBpm: 120, fadeIn: 0, fadeOut: 0 }
  return { id: `voice-${part.clipId}`, start, length: Math.max(EPS, end - start), notes: [], audio }
}
