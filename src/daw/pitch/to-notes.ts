// "Turn into notes": the sound of an audio clip becomes an editable note clip on a new instrument
// track, starting where the audio starts. Spotify's Basic Pitch model finds the notes in its own
// worker (pitch-worker.ts). This module, the worker, the model and its runtime load only when the
// button is pressed, and the audio never leaves the browser.

import { t } from '../../i18n/i18n'
import { featureUse } from '../analytics'
import type { DawApp } from '../daw-app'
import { newId, newTrack, TempoMap, warpRate, type Clip, type Note } from '../project'
import { sampleStore } from '../samples'
import type { PitchNote } from './basic-pitch'

export const MAX_MINUTES = 3

export interface PitchRequest {
  id: number
  channels: Float32Array[]
  rate: number
}
export type PitchResponse =
  | { id: number; type: 'progress'; frac: number }
  | { id: number; type: 'done'; notes: PitchNote[] }
  | { id: number; type: 'error'; stage: 'load' | 'run'; message: string }

let worker: Worker | null = null
let nextId = 1

function findNotes(channels: Float32Array[], rate: number, progress: (frac: number) => void): Promise<PitchNote[]> {
  worker ??= new Worker(new URL('./pitch-worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  const id = nextId++
  return new Promise((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
    }
    const onMessage = (e: MessageEvent<PitchResponse>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') return progress(m.frac)
      done()
      if (m.type === 'done') resolve(m.notes)
      else reject(new Error(m.stage))
    }
    const onError = (e: ErrorEvent) => {
      // the worker's own code failed to load
      e.preventDefault()
      done()
      w.terminate()
      if (worker === w) worker = null
      reject(new Error('load'))
    }
    w.addEventListener('message', onMessage)
    w.addEventListener('error', onError)
    w.postMessage({ id, channels, rate } satisfies PitchRequest, channels.map(c => c.buffer as ArrayBuffer))
  })
}

/** Runs the note finder on `clip` and adds the note clip. `show` gets the button's progress
 *  text; the returned text is the plain outcome for the status line. */
export async function turnIntoNotes(app: DawApp, clip: Clip, show: (text: string) => void): Promise<string> {
  const region = clip.audio
  const buffer = region && sampleStore.get(region.sampleId)
  if (!region || !buffer) return t('Sample missing (it was not embedded in this project file).')
  const spb = 60 / new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)
  const rate = warpRate(region, app.project.bpm)
  const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
  const i1 = Math.min(buffer.length, i0 + Math.ceil(clip.length * spb * rate * buffer.sampleRate))
  const outcome = (action: string, text: string, count?: number): string => {
    featureUse('to_notes', action, 'click', count === undefined ? undefined : { count })
    return text
  }
  if ((i1 - i0) / buffer.sampleRate > MAX_MINUTES * 60) {
    return outcome('too_long', t('Too long: notes can be found in clips of up to {minutes} minutes. Trim this one first.', { minutes: MAX_MINUTES }))
  }
  const channels: Float32Array[] = []
  let peak = 0
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
    const ch = buffer.getChannelData(c).slice(i0, i1)
    for (const v of ch) peak = Math.max(peak, Math.abs(v))
    channels.push(ch)
  }
  if (peak < 1e-4) return outcome('silent', t('This clip is silent, so it has no notes.'))

  show(t('Loading…'))
  let found: PitchNote[]
  try {
    found = await findNotes(channels, buffer.sampleRate, frac => show(t('Finding notes {percent}%', { percent: Math.round(frac * 100) })))
  } catch (e) {
    return (e as Error).message === 'load'
      ? outcome('load_failed', t('The note finder could not load. Check your connection and try again.'))
      : outcome('failed', t('Finding notes went wrong. Try again.'))
  }
  if (!found.length) return outcome('none', t('No notes found. It works best on one voice or instrument, clearly heard.'), 0)

  // seconds of the clip's audio -> beats of the song, the way the clip plays (warped or not);
  // 'repitch' playback also moves the pitch, so the notes follow what is heard
  const shift = region.warp === 'repitch' ? Math.round(12 * Math.log2(rate)) : 0
  const notes: Note[] = found
    .map(n => ({
      start: n.start / rate / spb,
      dur: Math.max(1 / 16, (n.end - n.start) / rate / spb),
      pitch: Math.min(127, Math.max(0, n.pitch + shift)),
      vel: Math.max(1, Math.round(127 * n.amplitude)) / 127, // Basic Pitch's own MIDI velocity
    }))
    .sort((a, b) => a.start - b.start || a.pitch - b.pitch)
  app.checkpoint('turn into notes')
  const base = (sampleStore.name(region.sampleId) ?? 'audio').replace(/ \(.*\)$/, '').replace(/\.[a-z0-9]{2,5}$/i, '')
  const track = newTrack(t('{base} notes', { base: base.slice(0, 14) }), { preset: 'EP Glow' })
  track.clips = [{ id: newId(), start: clip.start, length: clip.length, notes }]
  app.project.tracks.push(track)
  app.armedTrackId = track.id
  void app.song?.syncTracks(app.project)
  app.emit('tracks', 'clips', 'arm')
  return outcome('made', t('{count} notes found. They are on the new track “{name}”.', { count: notes.length, name: track.name }), notes.length)
}
