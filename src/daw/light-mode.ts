import { saveSettings, settings, type AppSettings } from './settings'
import { toast } from '../ui/toast'

export interface LightSnapshot {
  dropouts: number
  slowFrames: number
  playSeconds: number
}

let automatic = false
const listeners = new Set<() => void>()

export function isLight(): boolean {
  return settings.lightMode === 'on' || (settings.lightMode === 'auto' && automatic)
}

export function shouldGoLight({ dropouts, slowFrames, playSeconds }: LightSnapshot): boolean {
  return playSeconds >= 10 && (dropouts >= 3 || slowFrames >= 0.3 * playSeconds)
}

export function consider(snapshot: LightSnapshot): void {
  if (settings.lightMode !== 'auto' || automatic || !shouldGoLight(snapshot)) return
  automatic = true
  toast('Light mode is on to keep playback smooth. You can turn it off in Settings.')
  for (const listener of listeners) listener()
}

// The Settings choice: saved, so it holds on the next visit, and announced so open panels and the audio can follow.
export function setLightMode(mode: AppSettings['lightMode']): void {
  if (settings.lightMode === mode) return
  settings.lightMode = mode
  saveSettings()
  for (const listener of listeners) listener()
}

export function frameDue(now: number, last: number, intervalMs: number): boolean {
  return !isLight() || now - last >= intervalMs
}

export function onLightChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
