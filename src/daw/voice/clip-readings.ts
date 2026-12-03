// Where a voice track's saved engine readings are at a moment of the song: the clip sounding there, and the frame
// of its render's readings at that point of its sample.
import type { TeleFrame, TeleTrack } from '../../show/tele'
import type { Clip, TempoMap } from '../project'

export type ClipReading = { frame: TeleFrame; track: TeleTrack }

/** The frame at `sec` (song seconds) of the placed clip sounding there (the latest to start, where a tail overlaps the
 *  next clip): null between clips, and for a clip without readings (a creature's). */
export function readingAt(clips: readonly Clip[], readings: (sampleId: string) => TeleTrack | undefined, sec: number, map: TempoMap): ClipReading | null {
  let best: ClipReading | null = null, from = -Infinity
  for (const clip of clips) {
    const track = clip.audio ? readings(clip.audio.sampleId) : undefined
    if (!clip.audio || !track) continue
    const start = map.secAtBeat(clip.start), into = sec - start + clip.audio.offsetSec
    if (sec >= start && start > from && into >= 0 && into <= track.durationSec) { best = { frame: track.frameAt(into), track }; from = start }
  }
  return best
}
