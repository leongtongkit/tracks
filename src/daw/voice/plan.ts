// What a singing voice track sings, worked out from the project alone (no engine here, so it is
// cheap and testable). Each clip sings its notes one at a time: where notes overlap the top one
// of a chord is kept and a later note cuts off the one before it. The syllables of the track's
// lyrics are handed out in timeline order, one per note: a clip with more notes than syllables
// holds its last vowel over the rest; syllables left over wait for the next clip; a clip with
// nothing to sing sings "la".

import type { Syllable, SungNote } from '../../vendor/chimera/types'
import { normaliseVoiceControls, TempoMap, type Clip, type Project, type TrackData, type VoicePatch } from '../project'
import { tidySyllableLabels } from './syllable-labels'
import { lyricSlots, type NoteSlot, type SlotSource } from './lyrics'

/** sample rate of the rendered singing */
export const VOICE_RATE = 44100
/** the sample starts this long before its clip, so the first consonants can land before the beat */
export const LEAD_SEC = 0.5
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
/** A fitted clip's record still holds while its words and its note starts are the ones it was fitted to. */
export function fitMatches(clip: Clip): boolean {
  const fit = clip.fit
  if (!fit || clip.lyrics !== fit.lyrics) return false
  const starts = clip.notes.map(n => n.start).sort((a, b) => a - b)
  return starts.length === fit.starts.length && starts.every((n, j) => n === fit.starts[j])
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
  firstHz: number
  phrases: VoicePhrase[]
}

export interface VoicePart {
  clipId: string
  startSec: number // where the sample's first frame sits on the song (may be before 0)
  job: VoiceJob
  sung: string[] // what each note sings, for the clip panel
  intervals: { start: number; end: number }[]
  sources: ({ clipId: string; src: SlotSource } | null)[]
}

export function bodyMix(voice: VoicePatch): { female: number; child: number } {
  return voice.mix ?? { female: voice.body === 'female' ? 1 : 0, child: voice.body === 'child' ? 1 : 0 }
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
  const clips = [...track.clips].filter(c => !c.audio).sort((a, b) => a.start - b.start)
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
      },
      sung: clipLabels,
      intervals: lines[i].map(n => ({ start: map.beatAtSec(map.secAtBeat(clip.start) + n.start) - clip.start, end: map.beatAtSec(map.secAtBeat(clip.start) + n.end) - clip.start })),
      sources: sung[i].map(n => n.from ? { clipId: clips[n.from.clip].id, src: n.from.src } : null),
    })
  })
  return parts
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

/** Does this project need the voice engine at all? */
export function hasVoice(project: Project): boolean {
  return project.tracks.some(t => t.kind === 'voice' && t.clips.some(c => c.notes.length))
}
