// The voice panel's Record video: the track's head singing the song as a 9:16 video with the song's sound, as the
// site's Sing screen films a line (SingPanel.tsx:149, src/song/record.ts at 9ce7771). The head follows the readings
// each clip's render saved, the line under it shows the syllable being sung, and the take runs from the top of the
// song to a moment after its last sound, or until the song is stopped or Save is pressed.
import type { DawApp } from '../../daw-app'
import { projectEndBeat, TempoMap } from '../../project'
import { sungNoteAt } from '../../voice/chips'
import { voiceFrameAt } from '../../voice/renderer'
import { ensureVoices, sungIntervals, sungSyllables } from '../../voice/voice-clips'
import { DuetHead } from './head-stage'
import { ShowRecorder } from './show-video'

const FOOT = 150 // the band at the foot with the song's name and the studio's
const PANEL = 760 // the head's panel: the head at full width, its pitch line, and the syllable under it
const TAIL_SEC = 1 // filmed after the song's last clip ends: the last breath dies away

export interface SongTake { save(): void; cancel(): void }

/** Start filming; null when this browser cannot record. `end` is called once, however the take ends. */
export async function filmSong(app: DawApp, trackId: string, on: { tick(seconds: number): void; end(): void }): Promise<SongTake | null> {
  await ensureVoices(app.project)
  const map = () => new TempoMap(app.project.bpm, app.project.tempoMap)
  const head = new DuetHead(document.createElement('div'), { name: app.track(trackId)?.name ?? '' })
  head.setTrack({ frameAt: sec => voiceFrameAt(trackId, sec, map())?.frame ?? null })
  const syllableAt = (beat: number): string | null => {
    for (const clip of app.track(trackId)?.clips ?? []) {
      const i = sungNoteAt(sungIntervals(clip.id) ?? [], beat - clip.start)
      if (i >= 0) return sungSyllables(clip.id)?.[i] ?? null
    }
    return null
  }
  let played = false, ended = false
  const finish = (keep: boolean, stop: boolean): void => {
    if (ended) return
    ended = true
    if (keep) recorder.save(); else recorder.cancel()
    if (stop && app.transport.playing) app.togglePlay()
    on.end()
  }
  const recorder = new ShowRecorder(app, (ctx, theme) => {
    const m = map(), beat = app.transport.positionBeat(), sec = m.secAtBeat(beat)
    head.update(sec, syllableAt(beat))
    // one head, centred above the foot band as the site centres its face
    ctx.fillStyle = theme.panel; ctx.fillRect(0, 0, 720, 1280 - FOOT)
    head.drawPanel(ctx, 0, (1280 - FOOT - PANEL) / 2, 720, PANEL, theme)
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#f4f3ee'; ctx.font = '500 26px system-ui, sans-serif'; ctx.fillText(app.project.name, 360, 1280 - FOOT + 58)
    ctx.fillStyle = theme.accent; ctx.font = '600 30px system-ui, sans-serif'; ctx.fillText('freetracks.app', 360, 1280 - FOOT + 106)
    on.tick((performance.now() - recorder.startedAt) / 1000)
    // after this frame is painted: the recorder stops its paint loop
    if (app.transport.playing) played = true
    if (played && !app.transport.playing) queueMicrotask(() => finish(true, false))
    else if (played && sec >= m.secAtBeat(projectEndBeat(app.project)) + TAIL_SEC) queueMicrotask(() => finish(true, true))
  }, 'video')
  if (!recorder.start()) return null
  app.transport.setPosition(0)
  if (!app.transport.playing) app.togglePlay()
  return { save: () => finish(true, true), cancel: () => finish(false, true) }
}
