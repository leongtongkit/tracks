// "Clean up voice": the DPDFNet model (cleanup-worker.ts) strips fan and room
// noise from an audio clip. The switch is non-destructive — the region keeps
// the original sample id in `cleanupFrom`, so off restores the original bit
// for bit — and it is saved with the song like any clip property. The worker,
// the model and its runtime load only when the switch is first pressed, and
// the audio never leaves the browser.

import { t } from '../../i18n/i18n'
import { track } from '../analytics'
import type { DawApp } from '../daw-app'
import { TempoMap, warpRate, type Clip } from '../project'
import { sampleStore } from '../samples'
import { toast } from '../../ui/toast'
import { alreadyClean, frameEnergy, voiceKept } from './cleanup-guard'

export const MAX_MINUTES = 10

export type CleanupRequest =
  | { id: number; type: 'clean'; channels: Float32Array[]; rate: number }
  | { id: number; type: 'cancel' }
export type CleanupResponse =
  | { id: number; type: 'progress'; stage: 'model' | 'run'; frac: number }
  | { id: number; type: 'done'; channels: Float32Array[]; rate: number }
  | { id: number; type: 'aborted'; message: string }
  | { id: number; type: 'error'; stage: 'load' | 'run'; message: string }

let worker: Worker | null = null
let nextId = 1

function runCleaner(channels: Float32Array[], rate: number, onProgress: (stage: 'model' | 'run', frac: number) => void): { promise: Promise<Float32Array[]>; cancel: () => void } {
  worker ??= new Worker(new URL('./cleanup-worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  const id = nextId++
  const promise = new Promise<Float32Array[]>((resolve, reject) => {
    const done = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
    }
    const onMessage = (e: MessageEvent<CleanupResponse>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') return onProgress(m.stage, m.frac)
      done()
      if (m.type === 'done') resolve(m.channels)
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
    const transfer = channels.map(c => c.buffer as ArrayBuffer)
    w.postMessage({ id, type: 'clean', channels, rate } satisfies CleanupRequest, transfer)
  })
  return { promise, cancel: () => w.postMessage({ id, type: 'cancel' } satisfies CleanupRequest) }
}

/** One cleanup at a time, app-wide: the model is heavy and the worker is one. */
let running: { clipId: string; cancel: () => void } | null = null
const waiting = new Set<() => void>()

// the running switch's live text, fanned out to whatever panel is showing the
// clip (a rebuild swaps the button; the run keeps going)
let runningText: { clipId: string, text: string } | null = null
const textListeners = new Set<(clipId: string, text: string) => void>()

export function onCleanupText(cb: (clipId: string, text: string) => void): () => void {
  textListeners.add(cb)
  return () => textListeners.delete(cb)
}

export function cleanupRunningText(clipId: string): string | null {
  return runningText?.clipId === clipId ? runningText.text : null
}

// the last outcome per clip, so a panel rebuild (the run's own completion
// emit rebuilds it) keeps saying what happened beside the switch
let lastOutcome: { clipId: string, text: string } | null = null
const said = (clip: Clip, text: string): string => {
  lastOutcome = { clipId: clip.id, text }
  return text
}

export function cleanupOutcomeText(clipId: string): string | null {
  return lastOutcome?.clipId === clipId ? lastOutcome.text : null
}

export function voiceCleanupActive(clipId?: string): boolean {
  return running !== null && (clipId === undefined || running.clipId === clipId)
}

/** Stops the running cleanup, if any (the switch's press during its own run). */
export function cancelVoiceCleanup(): void {
  running?.cancel()
}

/** Is the cleanup switched on for this clip? */
export function voiceCleanupOn(clip: Clip): boolean {
  return !!clip.audio?.cleanupFrom
}

/** Swaps the region to the cleaned sample (the original id is kept in
 *  `cleanupFrom`). Pure region surgery, so the tests can check it directly. */
export function applyCleanupToRegion(clip: Clip, cleanedSampleId: string): void {
  const region = clip.audio
  if (!region || region.cleanupFrom) return
  region.cleanupFrom = region.sampleId
  region.sampleId = cleanedSampleId
  region.offsetSec = 0
}

/** Swaps the region back to its original sample — bit for bit, by id. */
export function removeCleanupFromRegion(clip: Clip): void {
  const region = clip.audio
  if (!region?.cleanupFrom) return
  region.sampleId = region.cleanupFrom
  delete region.cleanupFrom
}

/** Turns the cleanup on: runs the model over the clip's audio span, keeps the
 *  cleaned take beside the original, and points the clip at it. `show`
 *  receives the switch's progress text. */
export async function cleanUpVoice(app: DawApp, clip: Clip, show: (text: string) => void): Promise<string> {
  const region = clip.audio
  const buffer = region && sampleStore.get(region.sampleId)
  if (!region || !buffer) return said(clip, t('Sample missing (it was not embedded in this project file).'))
  if (running) {
    if (running.clipId === clip.id) return said(clip, t('Already cleaning up this clip.'))
    return said(clip, t('Another clip is being cleaned up right now. Wait for it, then try again.'))
  }
  const spb = 60 / new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)
  const rate = warpRate(region, app.project.bpm)
  const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
  const i1 = Math.min(buffer.length, i0 + Math.ceil(clip.length * spb * rate * buffer.sampleRate))
  if ((i1 - i0) / buffer.sampleRate > MAX_MINUTES * 60) {
    return said(clip, t('Too long: voice cleanup works on clips of up to {minutes} minutes. Trim this one first.', { minutes: MAX_MINUTES }))
  }
  const channels: Float32Array<ArrayBuffer>[] = []
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
    channels.push(buffer.getChannelData(c).slice(i0, i1))
  }
  let peak = 0
  for (const v of channels[0]!) peak = Math.max(peak, Math.abs(v))
  if (peak < 1e-4) return said(clip, t('This clip is silent, so there is nothing to clean up.'))
  // measured before the audio is handed to the worker (the transfer empties it)
  const before = frameEnergy(channels, buffer.sampleRate)
  if (alreadyClean(before)) {
    track('voice_cleanup_error', { kind: 'already_clean' })
    return said(clip, t('This take is already clean: there is no background noise to remove, so it stays as recorded.'))
  }

  const started = Date.now()
  // the id names the exact span that was cleaned, so two clips on one sample
  // never share a take, and a re-press after off finds its own cache
  const cleanId = `${region.sampleId}-clean-${i0}-${i1}`
  if (sampleStore.get(cleanId)) {
    // cleaned before and the take is still here: swap straight back to it
    app.checkpoint('clean up voice')
    applyCleanupToRegion(clip, cleanId)
    void app.song?.syncTracks(app.project)
    const cleanedText = said(clip, t('Cleaned: fan and room noise removed. Switch off to hear the original.'))
    app.emit('tracks', 'clips')
    return cleanedText
  }
  running = { clipId: clip.id, cancel: () => {} }
  const say = (text: string): void => {
    show(text)
    runningText = { clipId: clip.id, text }
    for (const cb of textListeners) cb(clip.id, text)
  }
  say(t('Loading…'))
  const run = runCleaner(channels, buffer.sampleRate, (stage, frac) => {
    say(stage === 'model' ? t('Loading…') : t('Cleaning {percent}%', { percent: Math.round(frac * 100) }))
  })
  running.cancel = run.cancel
  app.emit('clips') // the switch shows its busy state
  try {
    const cleaned = await run.promise
    if (!voiceKept(before, frameEnergy(cleaned, 48000))) {
      // the model would carve the voice itself on this take: keep the original
      track('voice_cleanup_error', { kind: 'dulls_voice' })
      return said(clip, t('Cleaning would dull the singing on this take, so the original is kept.'))
    }
    const out = new AudioBuffer({ length: cleaned[0]!.length, numberOfChannels: cleaned.length, sampleRate: 48000 })
    for (let c = 0; c < cleaned.length; c++) out.copyToChannel(cleaned[c] as Float32Array<ArrayBuffer>, c)
    const base = (sampleStore.name(region.sampleId) ?? 'audio').replace(/ \(.*\)$/, '').replace(/\.[a-z0-9]{2,5}$/i, '')
    const name = t('{base} (cleaned)', { base })
    app.checkpoint('clean up voice')
    sampleStore.put(cleanId, name, out)
    app.project.samples[cleanId] = { name, duration: out.duration }
    applyCleanupToRegion(clip, cleanId)
    void app.song?.syncTracks(app.project)
    const cleanedText = said(clip, t('Cleaned: fan and room noise removed. Switch off to hear the original.'))
    app.emit('tracks', 'clips')
    track('voice_cleanup', { on: 1, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)) })
    return cleanedText
  } catch (e) {
    const message = (e as Error).message === 'abort'
      ? t('Stopped.')
      : (e as Error).message === 'load'
        ? t('The voice cleaner could not load. Check your connection and try again.')
        : t('Cleaning the voice went wrong. Try again.')
    track('voice_cleanup_error', { kind: (e as Error).message })
    return said(clip, message)
  } finally {
    running = null
    runningText = null
    app.emit('clips')
    for (const wake of waiting) wake()
    waiting.clear()
  }
}

/** The switch: on runs the model (first press loads it), off restores the
 *  original take bit for bit. Returns the text for the status line. */
export function setVoiceCleanup(app: DawApp, clip: Clip, on: boolean, show: (text: string) => void): Promise<string> | string {
  if (!on) {
    if (!voiceCleanupOn(clip)) return said(clip, t('Already off.'))
    app.checkpoint('clean up voice off')
    removeCleanupFromRegion(clip)
    void app.song?.syncTracks(app.project)
    // said before the redraw, so the rebuilt panel shows it
    const restored = said(clip, t('Original recording restored.'))
    app.emit('tracks', 'clips')
    track('voice_cleanup', { on: 0 })
    return restored
  }
  if (voiceCleanupOn(clip)) return said(clip, t('Already cleaned. Switch off to hear the original.'))
  return cleanUpVoice(app, clip, show)
}

/** Waits for any running cleanup to finish (used after recording a take). */
export function waitForCleanup(): Promise<void> {
  if (!running) return Promise.resolve()
  return new Promise(resolve => waiting.add(resolve))
}

/** The Record-my-voice option: cleans a fresh take once any running cleanup
 *  is done, and says the outcome as a toast. */
export async function autoCleanRecording(app: DawApp, clip: Clip): Promise<void> {
  await waitForCleanup()
  const message = await setVoiceCleanup(app, clip, true, () => {})
  if (message) toast(message)
}
