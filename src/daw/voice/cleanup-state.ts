// The light half of "Clean up voice", in the studio's first load: what the
// switch shows (on, running, the last outcome) and how to stop a run. The run
// itself — the guard, the worker and the model — lives in cleanup.ts, which
// loads on the first press (loadCleanup), so the first load does not grow.

import { t } from '../../i18n/i18n'
import { toast } from '../../ui/toast'
import { track } from '../analytics'
import type { DawApp } from '../daw-app'
import type { Clip } from '../project'

/** One cleanup at a time, app-wide: the model is heavy and the worker is one. */
export const run: {
  running: { clipId: string; cancel: () => void } | null
  text: { clipId: string, text: string } | null
  outcome: { clipId: string, text: string } | null
} = { running: null, text: null, outcome: null }

const waiting = new Set<() => void>()
const textListeners = new Set<(clipId: string, text: string) => void>()

/** The running switch's live text, fanned out to whatever panel is showing the
 *  clip (a rebuild swaps the button; the run keeps going). */
export function onCleanupText(cb: (clipId: string, text: string) => void): () => void {
  textListeners.add(cb)
  return () => textListeners.delete(cb)
}

export function sayRunning(clipId: string, text: string): void {
  run.text = { clipId, text }
  for (const cb of textListeners) cb(clipId, text)
}

export function cleanupRunningText(clipId: string): string | null {
  return run.text?.clipId === clipId ? run.text.text : null
}

/** Keeps the last outcome per clip, so a panel rebuild (the run's own
 *  completion emit rebuilds it) keeps saying what happened beside the switch. */
export function said(clip: Clip, text: string): string {
  run.outcome = { clipId: clip.id, text }
  return text
}

export function cleanupOutcomeText(clipId: string): string | null {
  return run.outcome?.clipId === clipId ? run.outcome.text : null
}

export function voiceCleanupActive(clipId?: string): boolean {
  return run.running !== null && (clipId === undefined || run.running.clipId === clipId)
}

/** Stops the running cleanup, if any (the switch's press during its own run). */
export function cancelVoiceCleanup(): void {
  run.running?.cancel()
}

/** Is the cleanup switched on for this clip? */
export function voiceCleanupOn(clip: Clip): boolean {
  return !!clip.audio?.cleanupFrom
}

/** Ends a run: clears the busy state and wakes whoever waits for it. */
export function endRun(): void {
  run.running = null
  run.text = null
  for (const wake of waiting) wake()
  waiting.clear()
}

/** Waits for any running cleanup to finish (used after recording a take). */
export function waitForCleanup(): Promise<void> {
  if (!run.running) return Promise.resolve()
  return new Promise(resolve => waiting.add(resolve))
}

export const couldNotLoad = (): string => t('The voice cleaner could not load. Check your connection and try again.')

/** The run's half, fetched on the first press. */
export const loadCleanup = (): Promise<typeof import('./cleanup')> => import('./cleanup')

/** Swaps the region back to its original sample — bit for bit, by id. */
export function removeCleanupFromRegion(clip: Clip): void {
  const region = clip.audio
  if (!region?.cleanupFrom) return
  region.sampleId = region.cleanupFrom
  delete region.cleanupFrom
}

/** The switch's off: the original take, bit for bit. It lives here, in the
 *  first load, so a song saved cleaned can always switch off, even offline. */
export function switchCleanupOff(app: DawApp, clip: Clip): string {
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

/** The Record-my-voice option: cleans a fresh take (its toast says how it went). */
export function cleanNewTake(app: DawApp, clip: Clip): void {
  void loadCleanup().then(m => m.autoCleanRecording(app, clip), () => toast(couldNotLoad()))
}
