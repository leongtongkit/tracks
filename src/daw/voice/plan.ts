// What a singing voice track sings, worked out from the project alone (no engine here, so it is
// cheap and testable). Each clip sings its notes one at a time: where notes overlap the top one
// of a chord is kept and a later note cuts off the one before it. The syllables of the track's
// lyrics are handed out in timeline order, one per note: a clip with more notes than syllables
// holds its last vowel over the rest; syllables left over wait for the next clip; a clip with
// nothing to sing sings "la".

import type { Syllable, SungNote } from '../../vendor/chimera/types'
import { TempoMap, type Clip, type Project, type TrackData, type VoicePatch } from '../project'
import { tidySyllableLabels } from './syllable-labels'
import { parseLyrics } from './lyrics'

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
  return { text: '~', onset: [], nucleus: prev.nucleus, coda: [], melisma: true, wordEnd: prev.wordEnd, phraseEnd: false }
}

/**
 * Hand out syllables to notes. `clips` are one track's clips in timeline order, each with its
 * note count and the syllables of its own lyrics. Returns the syllable each note sings.
 */
export function lyricSyllables(text: string, syllablesOf: (text: string) => Syllable[]): (Syllable | null)[] {
  const parsed = parseLyrics(text)
  const syllables = syllablesOf(parsed.text)
  const positions = parsed.beforeHolds.map(prefix => syllablesOf(prefix).length)
  const result: (Syllable | null)[] = []
  for (let i = 0; i <= syllables.length; i++) {
    for (const position of positions) if (position === i) result.push(null)
    if (i < syllables.length) result.push(syllables[i])
  }
  return result
}

export function lyricNoteCount(text: string, syllablesOf: (text: string) => Syllable[]): number {
  const slots = lyricSyllables(text, syllablesOf)
  while (slots[0] === null) slots.shift()
  return slots.length
}

export function assignSyllables(clips: { notes: number; syllables: (Syllable | null)[] }[], la: Syllable): Syllable[][] {
  let waiting: (Syllable | null)[] = []
  let previous: Syllable | undefined
  return clips.map(c => {
    const queue = [...waiting, ...c.syllables]
    const sung: Syllable[] = []
    while (sung.length < c.notes && queue.length) {
      const next = queue.shift()!
      if (next) { sung.push(next); previous = next }
      else if (previous) sung.push(hold(previous))
    }
    waiting = queue
    if (!sung.length) return Array.from({ length: c.notes }, () => la)
    const last = sung[sung.length - 1]
    while (sung.length < c.notes) sung.push(hold(last))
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
  firstHz: number
  phrases: VoicePhrase[]
}

export interface VoicePart {
  clipId: string
  startSec: number // where the sample's first frame sits on the song (may be before 0)
  job: VoiceJob
  sung: string[] // what each note sings, for the clip panel
}

export function bodyMix(voice: VoicePatch): { female: number; child: number } {
  return { female: voice.body === 'female' ? 1 : 0, child: voice.body === 'child' ? 1 : 0 }
}

const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12)

/**
 * Split one clip's line into phrases at rests, with times counted from the sample's start. Inside
 * a phrase each note lasts until the next one starts (a short rest is sung through).
 */
function phrases(notes: VoiceNote[], syllables: Syllable[]): VoicePhrase[] {
  const out: VoicePhrase[] = []
  let cur: VoicePhrase | null = null
  notes.forEach((n, i) => {
    const next = notes[i + 1]
    if (!cur) out.push((cur = { t0: LEAD_SEC + n.start, notes: [] }))
    const through = next !== undefined && next.start - n.end < PHRASE_GAP_SEC
    const beats = through ? next.start - n.start : Math.max(n.end - n.start, MIN_NOTE_SEC)
    cur.notes.push({ midi: n.pitch, beats, syl: syllables[i] })
    if (!through) cur = null
  })
  return out
}

/** Everything a voice track sings, clip by clip. `syllablesOf` reads a lyrics line into syllables. */
export function planVoiceTrack(track: TrackData, map: TempoMap, syllablesOf: (lyrics: string) => Syllable[], la: Syllable): VoicePart[] {
  const voice = track.voice
  if (track.kind !== 'voice' || !voice) return []
  const clips = [...track.clips].filter(c => !c.audio).sort((a, b) => a.start - b.start)
  const lines = clips.map(c => voiceNotes(c, map))
  const sung = assignSyllables(
    clips.map((c, i) => ({ notes: lines[i].length, syllables: c.lyrics ? lyricSyllables(c.lyrics, syllablesOf) : [] })),
    la,
  )
  const allSung = sung.flat()
  const labels = tidySyllableLabels(allSung.map(s => s.text), allSung.map(s => s.wordEnd))
  let labelOffset = 0
  const parts: VoicePart[] = []
  clips.forEach((clip, i) => {
    if (!lines[i].length) return
    const clipLabels = labels.slice(labelOffset, labelOffset + sung[i].length)
    labelOffset += sung[i].length
    parts.push({
      clipId: clip.id,
      startSec: map.secAtBeat(clip.start) - LEAD_SEC,
      job: {
        ...bodyMix(voice),
        vibrato: voice.vibrato,
        breathiness: voice.breathiness,
        firstHz: hz(lines[i][0].pitch),
        phrases: phrases(lines[i], sung[i]),
      },
      sung: clipLabels,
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
