import type { DawApp } from '../../daw-app'
import { applySyllables, importShow, melodySpans } from '../../../show/import'
import { syllablesForWords } from '../../voice/renderer'
import { TeleTrack } from '../../../show/tele'
import type { ImportedShow, ImportedVoice } from '../../../show/types'

export interface ShowVoice { voice: ImportedVoice; tele: TeleTrack | null; spans: [number, number][] }
const registry = new Map<string, ShowVoice>()
let active: DuetShow | null = null
export const getActiveShow = (): DuetShow | null => active
export const getShowVoice = (trackId: string): ShowVoice | undefined => registry.get(trackId)
export function clearActiveShow(): void { active = null; registry.clear() }

export function activeSyllable(entry: ShowVoice, tSeconds: number): string | null {
  // CHIMERA src/show/words.ts:52-64: last start at or before t, then check its end.
  let lo = 0, hi = entry.spans.length - 1, k = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (entry.spans[mid][0] <= tSeconds) { k = mid; lo = mid + 1 } else hi = mid - 1
  }
  return k < 0 || tSeconds >= entry.spans[k][1] ? null : entry.voice.notes[k].syllable ?? null
}

// Fold lyrics-only voices through the engine's language front end, before any song is
// touched, so a melody whose words cannot be folded rejects the import up front (the
// plain message comes from the Songs panel) instead of failing silently later. Voices
// with no words to fold (an instrumental melody) are left as they are.
export async function foldShowLyrics(show: ImportedShow): Promise<void> {
  for (const voice of show.voices) {
    if (!voice.needsSyllabification || voice.notes.length === 0) continue
    if (!voice.lyrics.trim()) { voice.needsSyllabification = false; continue }
    applySyllables(voice.notes, await syllablesForWords(voice.lyrics), show.spell ?? {})
    voice.needsSyllabification = false
  }
}

export class DuetShow {
  private constructor(readonly show: ImportedShow, readonly trackIds: string[]) {}

  static async open(app: DawApp, files: File[]): Promise<DuetShow> {
    return DuetShow.openParsed(app, await importShow(files))
  }

  // callers that need the show parsed before any song is touched (the studio's own
  // flow: a broken folder must leave the current song alone)
  static async openParsed(app: DawApp, show: ImportedShow): Promise<DuetShow> {
    // a lyrics-only melody that reached this point unfolded (tests, direct callers)
    await foldShowLyrics(show)
    const voices = show.voices.filter(voice => voice.hasMelody).map(voice => ({
      voice, tele: voice.teleBytes ? TeleTrack.parse(voice.teleBytes) : null, spans: melodySpans(voice),
    }))
    const entries: [string, ShowVoice][] = []
    const added: string[] = []
    try {
      for (const entry of voices) {
        const track = app.addTrack('voice')
        added.push(track.id)
        track.name = entry.voice.name
        const clip = track.clips[0]
        clip.start = 0
        clip.notes = entry.voice.notes.map(n => ({ pitch: n.midi, start: n.startBeat, dur: n.lengthBeat, vel: 1 }))
        clip.length = Math.max(0.25, ...clip.notes.map(n => n.start + n.dur))
        clip.lyrics = entry.voice.lyrics
        app.setMixer(track.id, { mute: true })
        entries.push([track.id, entry])
      }
      const audio = app.addTrack('audio')
      added.push(audio.id)
      audio.name = show.title
      app.setMixer(audio.id, { mute: false })
      await app.importAudioFile(new File([new Uint8Array(show.audio.bytes)], show.audio.name), audio.id, 0)
    } catch (e) {
      // an undecodable mix must not leave half a show behind
      for (const id of added) app.removeTrack(id)
      throw e
    }
    const bpm = show.bpm ?? voices[0]?.voice.melodyBpm
    if (bpm !== undefined) app.setBpm(bpm)
    app.emit('tracks', 'clips')
    registry.clear()
    for (const [id, entry] of entries) registry.set(id, entry)
    active = new DuetShow(show, entries.map(([id]) => id))
    return active
  }
}
