// "Match tempo": guess an audio clip's tempo and set the song to it, so the grid and new parts line
// up with the clip; then "Line up bars" (line-up-bars.ts) puts the clip's downbeats on the bar lines.
// realtime-bpm-analyzer reads the tempo in its own worker (tempo-worker.ts). This module, the worker
// and the analyzer load only when the button is pressed, and the audio never leaves the browser.

import { t } from '../../i18n/i18n'
import { featureUse } from '../analytics'
import type { DawApp } from '../daw-app'
import { TempoMap, warpRate, type Clip } from '../project'
import { sampleStore } from '../samples'
import { toast } from '../../ui/toast'
import type { FinderSection } from '../ui/audio-editor'
import { lineUpBars } from './line-up-bars'
import { alternatives, BPM_RANGE, monoLoop, steady, type TempoReading } from './tempo-rules'

export { alternatives }

export const MAX_MINUTES = 10

export interface TempoRequest { id: number; mono: Float32Array; rate: number }
export type TempoResponse = { id: number; ok: true; reading: TempoReading | null } | { id: number; ok: false; message: string }

/** What the panel shows after a match: the tempo set, and the half and double tempos it offers. */
export interface TempoResult { text: string; bpm?: number; alternatives: number[] }

let worker: Worker | null = null
let nextId = 1

function readTempo(mono: Float32Array, rate: number): Promise<TempoReading | null> {
  worker ??= new Worker(new URL('./tempo-worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  const id = nextId++
  return new Promise((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
    }
    const onMessage = (e: MessageEvent<TempoResponse>) => {
      if (e.data.id !== id) return
      done()
      if (e.data.ok) resolve(e.data.reading)
      else reject(new Error('run'))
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
    w.postMessage({ id, mono, rate } satisfies TempoRequest, [mono.buffer as ArrayBuffer])
  })
}

/** The seconds of its sample that `clip` plays now. */
function playedSeconds(app: DawApp, clip: Clip): number {
  const spb = 60 / new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)
  return clip.length * spb * (clip.audio ? warpRate(clip.audio, app.project.bpm) : 1)
}

/** Sets the song to `bpm` with `clip` as its reference: the clip keeps its own speed (it is at
 *  that tempo) and covers the same sound, so its beats line up with the grid. One undo step. */
export function setClipTempo(app: DawApp, clip: Clip, bpm: number): number {
  const region = clip.audio
  if (!region) return app.project.bpm
  const seconds = playedSeconds(app, clip)
  const song = Math.min(BPM_RANGE[1], Math.max(BPM_RANGE[0], Math.round(bpm)))
  app.checkpoint('match tempo', false) // each tempo set is its own undo step
  app.project.bpm = song
  region.origBpm = song
  const spb = 60 / new TempoMap(song, app.project.tempoMap).bpmAtBeat(clip.start)
  clip.length = Math.max(0.25, seconds / (spb * warpRate(region, song)))
  app.transport.reanchor()
  app.emit('project', 'clips')
  return song
}

/** Reads `clip`'s tempo and sets the song to it. The returned result is what the panel shows. */
export async function matchTempo(app: DawApp, clip: Clip, show: (text: string) => void): Promise<TempoResult> {
  const region = clip.audio
  const buffer = region && sampleStore.get(region.sampleId)
  const before = app.project.bpm
  const outcome = (action: string, text: string): TempoResult => {
    featureUse('tempo', action, 'click')
    return { text, alternatives: [] }
  }
  if (!region || !buffer) return { text: t('Sample missing (it was not embedded in this project file).'), alternatives: [] }
  const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
  const i1 = Math.min(buffer.length, i0 + Math.ceil(playedSeconds(app, clip) * buffer.sampleRate))
  if ((i1 - i0) / buffer.sampleRate > MAX_MINUTES * 60) {
    return outcome('too_long', t('Too long: the tempo can be found in clips of up to {minutes} minutes. Trim this one first.', { minutes: MAX_MINUTES }))
  }
  // both channels mixed to one; a short clip is read as the loop it plays, repeated
  const chans = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c))
  const { mono, peak, n } = monoLoop(chans, i0, i1, buffer.sampleRate)
  const unchanged = t('The song stays at {bpm} BPM.', { bpm: before })
  if (peak < 1e-4) return outcome('silent', `${t('This clip is silent, so it has no tempo.')} ${unchanged}`)
  if (n < buffer.sampleRate) return outcome('too_short', `${t('Too short: the tempo needs at least a second of sound.')} ${unchanged}`)

  show(t('Listening…'))
  let reading: TempoReading | null
  try {
    reading = await readTempo(mono, buffer.sampleRate)
  } catch (e) {
    return (e as Error).message === 'load'
      ? outcome('load_failed', t('The tempo finder could not load. Check your connection and try again.'))
      : outcome('failed', t('Finding the tempo went wrong. Try again.'))
  }
  if (!steady(reading)) {
    return outcome('none', `${t('No steady beat found in this clip.')} ${unchanged}`)
  }
  const bpm = setClipTempo(app, clip, reading.bpm)
  featureUse('tempo', 'match', 'click')
  return { text: t('The clip is at about {bpm} BPM, so the song is now at {bpm} BPM.', { bpm }), bpm, alternatives: alternatives(bpm) }
}

/** The half or double tempo the panel offers after a match, chosen. */
export function pickTempo(app: DawApp, clip: Clip, bpm: number, which: 'half' | 'double'): TempoResult {
  const set = setClipTempo(app, clip, bpm)
  featureUse('tempo', which, 'click')
  return { text: t('The song is now at {bpm} BPM.', { bpm: set }), bpm: set, alternatives: alternatives(set) }
}

interface Shown extends TempoResult { clipId: string }
// the last result outlives the panel, which redraws when the clip's length changes
let shown: Shown | null = null
let current: ((s: Shown) => void) | null = null

/** Wires the audio panel's Tempo section (built by the panel, without this module) for `clip`:
 *  its button runs a match, and the result shows with the half and double tempos to pick. */
export function tempoSection(app: DawApp, clip: Clip, sec: FinderSection): { match: () => void } {
  const draw = (s: Shown): void => {
    sec.status.textContent = s.text
    sec.row.querySelectorAll('.tempo-alt').forEach(b => b.remove())
    for (const bpm of s.alternatives) {
      const which = bpm < (s.bpm ?? 0) ? 'half' : 'double'
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'seg-btn tempo-alt'
      b.dataset.track = which === 'half' ? 'clip.tempo_half' : 'clip.tempo_double'
      b.textContent = which === 'half' ? t('Half: {bpm} BPM', { bpm }) : t('Double: {bpm} BPM', { bpm })
      b.addEventListener('click', () => show({ clipId: clip.id, ...pickTempo(app, clip, bpm, which) }))
      sec.row.appendChild(b)
    }
    // once the song has the clip's tempo, its bars can be lined up
    if (s.bpm === undefined) return
    const bars = document.createElement('button')
    bars.type = 'button'
    bars.className = 'seg-btn tempo-alt'
    bars.dataset.track = 'clip.line_up_bars'
    const label = t('Line up bars')
    bars.textContent = label
    bars.title = t('Find the downbeats in this clip and move it so they sit on the bar lines')
    bars.addEventListener('click', () => {
      bars.disabled = true
      sec.status.textContent = ''
      void lineUpBars(app, clip, text => (bars.textContent = text)).then(text => {
        const bpm = app.project.bpm
        show({ clipId: clip.id, text, bpm, alternatives: alternatives(bpm) })
        bars.textContent = label
        bars.disabled = false
      })
    })
    sec.row.appendChild(bars)
  }
  // setting the tempo redraws the panel, so news goes to whichever panel is up, or to a toast
  const show = (s: Shown): void => {
    shown = s
    current?.(s)
  }
  current = s => (s.clipId === clip.id && sec.status.isConnected ? draw(s) : toast(s.text))
  if (shown?.clipId === clip.id) draw(shown)
  return {
    match: () => {
      sec.button.disabled = true
      sec.status.textContent = ''
      void matchTempo(app, clip, text => (sec.button.textContent = text)).then(r => {
        show({ clipId: clip.id, ...r })
        sec.button.textContent = sec.label
        sec.button.disabled = false
      })
    },
  }
}
