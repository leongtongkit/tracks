// "Show chords": the LV-Chordia model (chord-worker.ts) names the chords of an
// audio clip, they appear in a lane above the timeline with the song's key,
// and one press turns them into an instrument track that plays them. This
// module, the worker, the model and its runtime load only when the button is
// pressed, and the audio never leaves the browser.

import { t } from '../../i18n/i18n'
import { track } from '../analytics'
import type { DawApp } from '../daw-app'
import { newId, newTrack, TempoMap, warpRate, type Clip, type Note } from '../project'
import { sampleStore } from '../samples'
import { chordNotes, estimateKey } from './chord-names'
import { cancelChords, chords, chordsPercent, onChords, setChords, setChordsCancel, type ChordStage } from './state'
import type { ChordSegment } from './lv/analyze'

export const MAX_MINUTES = 10

export type ChordRequest =
  | { id: number; type: 'analyze'; mono: Float32Array; rate: number }
  | { id: number; type: 'cancel' }
export type ChordResponse =
  | { id: number; type: 'progress'; stage: ChordStage; frac: number }
  | { id: number; type: 'done'; chords: ChordSegment[]; tuning: number; durationSeconds: number }
  | { id: number; type: 'aborted'; stage: 'run'; message: string }
  | { id: number; type: 'error'; stage: 'load' | 'run'; message: string }

let worker: Worker | null = null
let nextId = 1

function findChords(mono: Float32Array, rate: number, onProgress: (stage: ChordStage, frac: number) => void): { promise: Promise<{ chords: ChordSegment[] }>; cancel: () => void } {
  worker ??= new Worker(new URL('./chord-worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  const id = nextId++
  const promise = new Promise<{ chords: ChordSegment[] }>((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
    }
    const onMessage = (e: MessageEvent<ChordResponse>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') return onProgress(m.stage, m.frac)
      done()
      if (m.type === 'done') resolve({ chords: m.chords })
      else reject(new Error(m.type === 'aborted' ? 'abort' : m.stage))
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
    w.postMessage({ id, type: 'analyze', mono, rate } satisfies ChordRequest, [mono.buffer as ArrayBuffer])
  })
  return { promise, cancel: () => w.postMessage({ id, type: 'cancel' } satisfies ChordRequest) }
}

/** A run is over (or never started) with nothing to draw: say it in the lane
 *  itself, where the progress was, so a press from the clip bar never looks
 *  like nothing happened — and hand the same words back for the status line. */
function sayOutcome(clipId: string, sourceName: string, message: string): string {
  setChords({ clipId, sourceName, segments: [], key: null, running: null, outcome: message })
  return message
}

/** Runs the chord finder on `clip` and fills the lane above the timeline.
 *  `show` gets the button's progress text; the returned text is the plain
 *  outcome for the status line. */
export async function showChords(app: DawApp, clip: Clip, show: (text: string) => void): Promise<string> {
  const region = clip.audio
  const buffer = region && sampleStore.get(region.sampleId)
  if (!region || !buffer) return sayOutcome(clip.id, sampleStore.name(clip.audio?.sampleId ?? '') ?? 'audio', t('Sample missing (it was not embedded in this project file).'))
  const spb = 60 / new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)
  const rate = warpRate(region, app.project.bpm)
  const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
  const i1 = Math.min(buffer.length, i0 + Math.ceil(clip.length * spb * rate * buffer.sampleRate))
  const sourceName = (sampleStore.name(region.sampleId) ?? 'audio').replace(/ \(.*\)$/, '').replace(/\.[a-z0-9]{2,5}$/i, '')
  const shown = chords()
  if (shown?.running && shown.clipId === clip.id) {
    // this clip's run is already on (a rebuilt panel asked again): the section
    // waits for the same outcome the running one will report
    show(t('Already finding the chords of this clip.'))
    return new Promise<string>(resolve => {
      const off = onChords(() => {
        const state = chords()
        if (state?.running) return
        off()
        resolve(state?.segments.length
          ? t('{count} chords found. They are shown above the timeline.', { count: state.segments.length })
          : t('Stopped.'))
      })
      if (!chords()?.running) { off(); resolve(chords()?.segments.length ? t('{count} chords found. They are shown above the timeline.', { count: chords()!.segments.length }) : t('Stopped.')) }
    })
  }
  if (shown?.running) cancelChords() // another clip's run: the lane is one, so it makes way
  if (shown?.clipId === clip.id && shown.segments.length) {
    // the panel rebuilt after a finished run: the lane still has them
    return t('{count} chords found. They are shown above the timeline.', { count: shown.segments.length })
  }
  if ((i1 - i0) / buffer.sampleRate > MAX_MINUTES * 60) {
    return sayOutcome(clip.id, sourceName, t('Too long: chords can be found in clips of up to {minutes} minutes. Trim this one first.', { minutes: MAX_MINUTES }))
  }
  const mono = new Float32Array(Math.max(0, i1 - i0))
  let peak = 0
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c)
    for (let i = 0; i < mono.length; i++) mono[i] += ch[i0 + i]! / buffer.numberOfChannels
  }
  for (const v of mono) peak = Math.max(peak, Math.abs(v))
  if (peak < 1e-4) return sayOutcome(clip.id, sourceName, t('This clip is silent, so it has no chords.'))

  const started = Date.now()
  setChords({ clipId: clip.id, sourceName, segments: [], key: null, running: { stage: 'model', frac: 0 } })
  show(t('Loading…'))
  const run = findChords(mono, buffer.sampleRate, (stage, frac) => {
    const state = chords()
    if (state?.clipId !== clip.id || !state.running) return // another clip's run owns the lane now
    setChords({ ...state, running: { stage, frac } })
    show(stage === 'model' ? t('Loading…') : t('Finding chords {percent}%', { percent: chordsPercent(stage, frac) }))
  })
  setChordsCancel(run.cancel)
  try {
    const found = await run.promise
    // audio seconds -> song beats, the way the clip plays (warped or not)
    const segments = found.chords
      .filter(c => c.chord !== 'N')
      .map(c => ({ start: clip.start + c.start / rate / spb, end: clip.start + c.end / rate / spb, chord: c.chord }))
      .filter(c => c.end > c.start)
    if (!segments.length) {
      if (chords()?.clipId === clip.id) sayOutcome(clip.id, sourceName, t('No chords found. It works best on a song you can hear clearly.'))
      return t('No chords found. It works best on a song you can hear clearly.')
    }
    if (!chords() || chords()?.clipId === clip.id) // a newer clip's run owns the lane: this result steps aside
      setChords({ clipId: clip.id, sourceName, segments, key: estimateKey(segments), running: null })
    track('chords_show', { seconds: Math.max(1, Math.round((Date.now() - started) / 1000)) })
    return t('{count} chords found. They are shown above the timeline.', { count: segments.length })
  } catch (e) {
    // only the run that still owns the lane may retell it (a cancelled older
    // clip's abort must not wipe or speak over a newer run's state)
    const message = (e as Error).message === 'abort'
      ? t('Stopped.')
      : (e as Error).message === 'load'
        ? t('The chord finder could not load. Check your connection and try again.')
        : t('Finding the chords went wrong. Try again.')
    if (chords()?.clipId === clip.id) sayOutcome(clip.id, sourceName, message)
    return message
  } finally {
    setChordsCancel(null)
  }
}

/** Puts the chords on show into a new instrument track that plays them. */
export function addChordTrack(app: DawApp): string {
  const state = chords()
  if (!state?.segments.length) return t('No chords on show yet. Press Show chords first.')
  app.checkpoint('add a chord track')
  const notes: Note[] = []
  for (const seg of state.segments) {
    const dur = Math.max(0.25, seg.end - seg.start)
    for (const note of chordNotes(seg.chord)) notes.push({ start: seg.start, dur, pitch: note.pitch, vel: note.vel })
  }
  notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
  const first = state.segments[0]!
  const last = state.segments[state.segments.length - 1]!
  const trackName = t('{base} chords', { base: state.sourceName.slice(0, 14) })
  const chordTrack = newTrack(trackName, { preset: 'Warm Pad' })
  chordTrack.clips = [{ id: newId(), start: first.start, length: last.end - first.start, notes }]
  app.project.tracks.push(chordTrack)
  app.armedTrackId = chordTrack.id
  void app.song?.syncTracks(app.project)
  app.emit('tracks', 'clips', 'arm')
  track('chord_track_add', { count: state.segments.length })
  return t('Chord track added: {count} chords on “{name}”.', { count: state.segments.length, name: chordTrack.name })
}
