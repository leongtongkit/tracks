// "Line up bars", offered after Match tempo: the Beat This! model (beat-worker.ts) finds the clip's
// downbeats, and the clip moves so its first downbeat sits on the nearest bar line; when the song's
// bars cannot hold whole bars of the clip's, the song takes the clip's (3/4 for a waltz; a 4/4 song
// keeps 4/4 for bars of 2, where every downbeat already lands on beat 1 or 3).
// The worker, the model and its runtime load only when the button is pressed, and the audio never
// leaves the browser.

import { t } from '../../i18n/i18n'
import { featureUse } from '../analytics'
import type { DawApp } from '../daw-app'
import { beatsPerBar, TempoMap, warpRate, type Clip } from '../project'
import { sampleStore } from '../samples'
import { barsAt } from './beat-this'

/** The bars are found in the first two minutes of the clip: enough to place them, and quick. */
export const LISTEN_SECONDS = 120

export interface BeatRequest { id: number; mono: Float32Array; rate: number }
export type BeatResponse =
  | { id: number; type: 'progress'; frac: number }
  | { id: number; type: 'done'; beats: number[]; downbeats: number[] }
  | { id: number; type: 'error'; stage: 'load' | 'run'; message: string }

let worker: Worker | null = null
let nextId = 1

function findBeats(mono: Float32Array, rate: number, progress: (frac: number) => void): Promise<{ beats: number[]; downbeats: number[] }> {
  worker ??= new Worker(new URL('./beat-worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  const id = nextId++
  return new Promise((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
    }
    const onMessage = (e: MessageEvent<BeatResponse>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') return progress(m.frac)
      done()
      if (m.type === 'done') resolve(m)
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
    w.postMessage({ id, mono, rate } satisfies BeatRequest, [mono.buffer as ArrayBuffer])
  })
}

/** Finds `clip`'s bars and lines the song up with them. `show` gets the button's progress text; the
 *  returned text is the plain outcome for the status line. One undo step. */
export async function lineUpBars(app: DawApp, clip: Clip, show: (text: string) => void): Promise<string> {
  const region = clip.audio
  const buffer = region && sampleStore.get(region.sampleId)
  if (!region || !buffer) return t('Sample missing (it was not embedded in this project file).')
  const outcome = (action: string, text: string): string => {
    featureUse('bars', action, 'click')
    return text
  }
  const bpm = new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)
  const spb = 60 / bpm
  const rate = warpRate(region, app.project.bpm) // seconds of audio per second of song
  const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
  const played = Math.ceil(clip.length * spb * rate * buffer.sampleRate)
  const i1 = Math.min(buffer.length, i0 + played, i0 + LISTEN_SECONDS * buffer.sampleRate)
  // upstream's mono mix: the mean of the channels
  const mono = new Float32Array(Math.max(0, i1 - i0))
  let peak = 0
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c)
    for (let i = 0; i < mono.length; i++) mono[i] += ch[i0 + i] / buffer.numberOfChannels
  }
  for (const v of mono) peak = Math.max(peak, Math.abs(v))
  if (peak < 1e-4) return outcome('silent', `${t('This clip is silent, so it has no bars.')} ${t('Nothing moved.')}`)

  show(t('Loading…'))
  let found: { beats: number[]; downbeats: number[] }
  try {
    found = await findBeats(mono, buffer.sampleRate, frac => show(t('Finding bars {percent}%', { percent: Math.round(frac * 100) })))
  } catch (e) {
    return (e as Error).message === 'load'
      ? outcome('load_failed', t('The bar finder could not load. Check your connection and try again.'))
      : outcome('failed', t('Finding the bars went wrong. Try again.'))
  }
  // downbeats in seconds of the song, the way the clip plays (warped or not)
  const bars = barsAt(found.downbeats.map(d => d / rate), bpm)
  if (bars === 'none') return outcome('none', `${t('No bars found in this clip.')} ${t('Nothing moved.')}`)
  if (bars === 'off_tempo') {
    return outcome('off_tempo', `${t('This clip’s bars do not fit the song’s tempo of {bpm} BPM. Try the half or double tempo, then line up again.', { bpm: app.project.bpm })} ${t('Nothing moved.')}`)
  }
  // the clip moves to put its first downbeat on the nearest bar line (never before the song's start)
  app.checkpoint('line up bars', false)
  const songBar = beatsPerBar(app.project.timeSig)
  const perBar = songBar % bars.perBar === 0 ? songBar : bars.perBar
  const meter = perBar !== songBar
  if (meter) Object.assign(app.project.timeSig, { num: perBar, den: 4 })
  const into = bars.first / rate / spb // beats from the clip's start to its first downbeat
  let line = Math.round((clip.start + into) / perBar) * perBar
  if (line - into < 0) line += perBar
  clip.start = line - into
  app.transport.reanchor()
  // the lanes and the ruler redraw ('project'); the clip panel stays up to show the outcome
  app.emit('project')
  const bar = line / perBar + 1
  const text = meter
    ? t('Bars lined up: the song is now in {num}/4, and the clip’s first downbeat is on bar {bar}.', { num: perBar, bar })
    : t('Bars lined up: the clip’s first downbeat is on bar {bar}.', { bar })
  return outcome('lined_up', text)
}
