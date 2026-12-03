import { t } from '../../i18n/i18n'
// Singing voice tracks play as audio. Each voice clip's singing is rendered off the main thread
// into a sample, and the transport, the bounce and the share player play that sample like an
// audio clip. This is the small, always-loaded part: it holds what was rendered and loads the
// engine only once a song has a voice track with notes in it.

import type { Clip, Project } from '../project'
import { hasVoice } from './clip-checks'
import type { SlotSource } from './lyrics'
import type { SungInterval } from './chips'

export type VoiceState = 'idle' | 'loading' | 'rendering' | 'ready' | 'error'
export interface VoiceStatus {
  state: VoiceState
  message: string
}

const playable = new Map<string, Clip[]>() // track id → the audio clips that play its singing
const sungByClip = new Map<string, string[]>() // clip id → what each of its notes sings
const intervalsByClip = new Map<string, SungInterval[]>()
const sourcesByClip = new Map<string, ({ clipId: string; src: SlotSource } | null)[]>()
let liveSlow = false
let liveBenchmarkMs: number | null = null
export function liveVoiceInfo(): { slow: boolean; benchmarkMs: number | null } { return { slow: liveSlow, benchmarkMs: liveBenchmarkMs } }
export function setLiveBenchmarkMs(ms: number): void { liveBenchmarkMs = ms }
export function liveVoiceSlow(): boolean { return liveSlow }
export function setLiveVoiceSlow(): void { if (!liveSlow) { liveSlow = true; changed() } }

// The live voice's engine load and rate, as CHIMERA's header shows them (ENGINE LOAD, src/ui/App.tsx:88 at
// 9ce7771): the share of each audio block's time the voice takes, and whether it fell back to the lighter rate.
export const FULL_ENGINE_RATE = 48000
export const LIGHT_ENGINE_RATE = 32000
export interface LiveEngine {
  /** a live voice is running and reporting its load */
  running: boolean
  /** the smoothed share of an audio block's time the voice took (1 = all of it) */
  load: number
  /** the rate the voice engine runs at (the studio's own rate is resampled to, when it differs) */
  rate: number
  /** it could not keep up at the full rate, so it runs at LIGHT_ENGINE_RATE until the page reloads */
  light: boolean
  /** it cannot keep up even so: live singing breaks up or goes silent */
  overloaded: boolean
}
let engine: LiveEngine = { running: false, load: 0, rate: FULL_ENGINE_RATE, light: false, overloaded: false }
const engineListeners = new Set<() => void>()
export function liveEngine(): LiveEngine { return engine }
/** Listeners hear running, rate, light and overloaded changes; the load itself is read on a timer, as the site polls it. */
export function setLiveEngine(next: Partial<LiveEngine>): void {
  const before = engine
  engine = { ...engine, ...next }
  if (before.running !== engine.running || before.rate !== engine.rate || before.light !== engine.light || before.overloaded !== engine.overloaded) for (const fn of engineListeners) fn()
}
export function onLiveEngine(fn: () => void): () => void {
  engineListeners.add(fn)
  return () => engineListeners.delete(fn)
}

let status: VoiceStatus = { state: 'idle', message: '' }
const listeners = new Set<() => void>()

let renderer: Promise<typeof import('./renderer')> | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let voiceFingerprint = ''

function fingerprint(project: Pick<Project, 'bpm' | 'tempoMap' | 'tracks'>): string {
  return JSON.stringify([project.bpm, project.tempoMap, project.tracks.filter(t => t.kind === 'voice')])
}

export function currentVoiceSnapshot(project: Pick<Project, 'bpm' | 'tempoMap' | 'tracks'>): boolean {
  return fingerprint(project) === voiceFingerprint
}

function updateFingerprint(project: Project): void {
  const next = fingerprint(project)
  if (next !== voiceFingerprint) {
    voiceFingerprint = next
    sungByClip.clear()
    intervalsByClip.clear()
    sourcesByClip.clear()
    changed()
  }
}

/** The audio clips a voice track plays (empty until its singing is rendered). */
export function voiceClips(trackId: string): Clip[] {
  return playable.get(trackId) ?? []
}

/** What each note of a voice clip sings, once known. */
export function sungSyllables(clipId: string): string[] | undefined {
  return sungByClip.get(clipId)
}

export function sungIntervals(clipId: string): SungInterval[] | undefined { return intervalsByClip.get(clipId) }

export function voiceSources(clipId: string): ({ clipId: string; src: SlotSource } | null)[] | undefined {
  return sourcesByClip.get(clipId)
}

export function voiceStatus(): VoiceStatus {
  return status
}

export function onVoiceChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function changed(): void {
  for (const fn of listeners) fn()
}

/** for the renderer: new results for some tracks */
export function publishVoices(tracks: Map<string, Clip[]>, sung: Map<string, string[]>, sources: Map<string, ({ clipId: string; src: SlotSource } | null)[]>, intervals: Map<string, SungInterval[]> = new Map()): void {
  for (const [id, clips] of tracks) playable.set(id, clips)
  for (const [id, s] of sung) sungByClip.set(id, s)
  for (const [id, s] of sources) sourcesByClip.set(id, s)
  for (const [id, s] of intervals) intervalsByClip.set(id, s)
  changed()
}

export function setVoiceStatus(next: VoiceStatus): void {
  status = next
  changed()
}

/** sample ids the rendered clips play */
export function playingSamples(): Set<string> {
  const ids = new Set<string>()
  for (const clips of playable.values()) for (const c of clips) if (c.audio) ids.add(c.audio.sampleId)
  return ids
}

/** Forget tracks the song no longer has. */
function prune(project: Project): void {
  const tracks = new Set(project.tracks.filter(t => t.kind === 'voice').map(t => t.id))
  for (const id of playable.keys()) if (!tracks.has(id)) playable.delete(id)
  const clips = new Set(project.tracks.flatMap(t => t.clips.map(c => c.id)))
  for (const id of sungByClip.keys()) if (!clips.has(id)) sungByClip.delete(id)
  for (const id of intervalsByClip.keys()) if (!clips.has(id)) intervalsByClip.delete(id)
  for (const id of sourcesByClip.keys()) if (!clips.has(id)) sourcesByClip.delete(id)
}

/**
 * Bring the singing up to date with the song: now (for an export) or after `delay` ms (while
 * editing). Never throws: a failure shows in the voice status.
 */
export async function ensureVoices(project: Project): Promise<void> {
  clearTimeout(timer)
  updateFingerprint(project)
  prune(project)
  if (!renderer && !hasVoice(project)) return
  renderer ??= import('./renderer')
  try {
    await (await renderer).renderVoices(project)
  } catch (e) {
    renderer = null // a failed download is tried again next time
    setVoiceStatus({ state: 'error', message: t('The singing voice could not load ({error}).', { error: e instanceof Error ? e.message : String(e) }) })
  }
}

export function syncVoices(project: Project, delay = 250): void {
  updateFingerprint(project)
  clearTimeout(timer)
  if (!renderer && !hasVoice(project)) {
    prune(project)
    return
  }
  timer = setTimeout(() => void ensureVoices(project), delay)
}
