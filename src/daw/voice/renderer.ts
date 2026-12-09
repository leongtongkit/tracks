import { t } from '../../i18n/i18n'
// The singing voice, main-thread side (loaded only when a song has a voice track): works out what
// each voice clip sings, has the voice worker render the clips that changed, and publishes the
// results as audio clips. Renders are kept by their content while something plays them, so an
// unchanged clip is not rendered again.

import type { DemoSong, Gesture, Syllable } from '../../vendor/chimera/types'
import { TempoMap, type Clip, type Project, type VoiceLang } from '../project'
import { sampleStore } from '../samples'
import { lyricNoteCount, placedClip, planVoiceTrack, VOICE_RATE, type AnyVoiceJob } from './plan'
import { lyricTexts, type SlotSource } from './lyrics'
import type { CreatureTelemetry } from '../../vendor/chimera/types'
import type { headFrame, Transfer, Areas, CreatureInfo } from './engine'
import type { SkippedIpa } from './speech'
import type { VowelCatalog } from './vowel-space'
import { currentVoiceSnapshot, playingSamples, publishVoices, setVoiceStatus, voiceClips } from './voice-clips'
import { TeleTrack } from '../../show/tele'
import { readingAt, type ClipReading } from './clip-readings'

/** What a speech clip's panel asks: its lines, and what it says from line `from` (the plan and the transcription). */
export interface SpeechAsk { text: string; lang?: VoiceLang; ipa?: true; female: number; child: number; rate: number; f0: number; from: number }
export type SpeechPlan = { gestures: Gesture[]; segments: unknown[]; end: number }
export interface SpeechReply { lines: string[]; linePlans: SpeechPlan[]; transcription: string; plan: SpeechPlan | null; skipped?: SkippedIpa }
type Ask = { type: 'syllables'; texts: string[]; lang?: VoiceLang } | { type: 'render'; job: AnyVoiceJob } | { type: 'benchmark' } | { type: 'catalog' } | { type: 'creatures' } | { type: 'creaturePreview'; creature: string; params: Record<string, number> } | ({ type: 'speech' } & SpeechAsk)
  | { type: 'pad'; consonant: string; vowel: string; female: number; child: number; rate: number; f0: number }
  | { type: 'head'; female: number; child: number; artic: Partial<Record<string, number>>; placed: boolean }
  | { type: 'vowels' } | ({ type: 'formants' } | { type: 'transfer' } | { type: 'areas' }) & { female: number; child: number; artic: Record<string, number> }
export type VoiceRequest = Ask & { id: number }
export type VoiceResponse =
  | { id: number; ok: true; syllables?: Syllable[][]; samples?: Float32Array<ArrayBuffer>; tele?: ArrayBuffer; message?: string; creatures?: CreatureInfo[]; preview?: CreatureTelemetry; elapsed?: number; demos?: DemoSong[]; speech?: SpeechReply; pad?: SpeechPlan; vowels?: VowelCatalog; formants?: number[]; transfer?: Transfer; areas?: Areas; head?: HeadFrame }
  | { id: number; ok: false; error: string }

const ENGINE_BUILD = 'chimera-30f0e937' // part of every render's key: a new engine renders afresh

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (r: VoiceResponse) => void; reject: (e: Error) => void }>()

function ask(req: Ask): Promise<VoiceResponse> {
  if (!worker) {
    worker = new Worker(new URL('./voice-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<VoiceResponse>) => {
      const p = pending.get(e.data.id)
      pending.delete(e.data.id)
      p?.resolve(e.data)
    }
    worker.onerror = e => {
      e.preventDefault()
      worker?.terminate()
      worker = null
      for (const p of pending.values()) p.reject(new Error(e.message || t('the voice engine stopped')))
      pending.clear()
    }
  }
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    worker!.postMessage({ ...req, id })
  })
}

export async function padPlanOf(consonant: string, vowel: string, o: { female: number; child: number; rate: number; f0: number }): Promise<SpeechPlan> {
  const res = await ask({ type: 'pad', consonant, vowel, ...o })
  if (!res.ok || !res.pad) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.pad
}

/** A speech clip's lines and what it would say, planned in the voice worker. */
export async function speechPreview(req: SpeechAsk): Promise<SpeechReply> {
  const res = await ask({ type: 'speech', ...req })
  if (!res.ok || !res.speech) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.speech
}

let catalogPromise: Promise<DemoSong[]> | undefined
export function voiceCatalog(): Promise<DemoSong[]> {
  return catalogPromise ??= ask({ type: 'catalog' }).then(res => {
    if (!res.ok || !res.demos) throw new Error('Could not read tunes')
    return res.demos
  })
}

/** The bestiary's creatures (names, controls with their ranges, calls), read from the engine. */
let creaturesPromise: Promise<CreatureInfo[]> | undefined
export function creatureCatalog(): Promise<CreatureInfo[]> {
  return creaturesPromise ??= ask({ type: 'creatures' }).then(res => {
    if (!res.ok || !res.creatures) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
    return res.creatures
  }, e => { creaturesPromise = undefined; throw e })
}

/** A creature's airway at rest with these controls (tube areas, no sound), read from the engine: the still frame the bestiary draws before audio runs. The last 48 are kept. */
const previews = new Map<string, Promise<CreatureTelemetry>>()
export function creaturePreview(id: string, params: Record<string, number>): Promise<CreatureTelemetry> {
  const key = id + JSON.stringify(params)
  let hit = previews.get(key)
  if (!hit) {
    hit = ask({ type: 'creaturePreview', creature: id, params }).then(res => {
      if (!res.ok || !res.preview) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
      return res.preview
    })
    hit.catch(() => previews.delete(key))
    previews.set(key, hit)
    if (previews.size > 48) previews.delete(previews.keys().next().value!)
  }
  return hit
}

/** What the engine said about a rendered clip, by clip id: set when a creature clip asks for a call the creature lacks, absent otherwise. */
const clipMessages = new Map<string, string>()
const sampleMessages = new Map<string, string>()
export const voiceClipMessage = (clipId: string): string | undefined => clipMessages.get(clipId)

/** The vowel map's calibrated vowels (all three presets) and the engine's neutral mouth. */
export async function vowelCatalog(): Promise<VowelCatalog> {
  const res = await ask({ type: 'vowels' })
  if (!res.ok || !res.vowels) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.vowels
}

/** The formants (Hz) a mouth shape gives in this body: where the vowel map shows the voice. */
export async function formantsOf(female: number, child: number, artic: Record<string, number>): Promise<number[]> {
  const res = await ask({ type: 'formants', female, child, artic })
  if (!res.ok || !res.formants) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.formants
}

export async function transferOf(female: number, child: number, artic: Record<string, number>): Promise<Transfer> {
  const res = await ask({ type: 'transfer', female, child, artic })
  if (!res.ok || !res.transfer) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.transfer
}

export async function areasOf(female: number, child: number, artic: Record<string, number>): Promise<Areas> {
  const res = await ask({ type: 'areas', female, child, artic })
  if (!res.ok || !res.areas) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.areas
}

export type HeadFrame = ReturnType<typeof headFrame>

/** The head geometry for a mouth shape in this body. */
export async function headOf(female: number, child: number, artic: Partial<Record<string, number>>, placed: boolean): Promise<HeadFrame> {
  const res = await ask({ type: 'head', female, child, artic, placed })
  if (!res.ok || !res.head) throw new Error(res.ok ? t('the voice engine stopped') : res.error)
  return res.head
}

export async function liveBenchmark(): Promise<number> {
  const res = await ask({ type: 'benchmark' })
  if (!res.ok || res.elapsed === undefined) throw new Error('Voice benchmark failed')
  return res.elapsed
}

const syllableCache = new Map<string, Syllable[]>()
const rendered = new Set<string>() // sample ids this module put in the store
const readings = new Map<string, TeleTrack>() // the engine's readings over each render, by sample id

/** The engine's readings on a voice track at a moment of the song (seconds): null between clips. */
export const voiceFrameAt = (trackId: string, sec: number, map: TempoMap): ClipReading | null => readingAt(voiceClips(trackId), id => readings.get(id), sec, map)

// a short hash of a job (cyrb53), for the sample id
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

// the cache keeps each text once per reading language (English unless the track says 'tr' or 'fi')
const cacheKey = (text: string, lang?: VoiceLang): string => (lang ? `${lang}\0${text}` : text)
const cached = (lang?: VoiceLang) => (text: string): Syllable[] => syllableCache.get(cacheKey(text, lang)) ?? []

async function syllables(texts: string[], lang?: VoiceLang): Promise<void> {
  const missing = [...new Set(texts)].filter(t => t.trim() && !syllableCache.has(cacheKey(t, lang)))
  if (!missing.length) return
  const res = await ask({ type: 'syllables', texts: missing, ...(lang ? { lang } : {}) })
  if (!res.ok || !res.syllables) throw new Error(res.ok ? t('no syllables') : res.error)
  missing.forEach((t, i) => syllableCache.set(cacheKey(t, lang), res.syllables![i]))
}

export async function syllablesForWords(text: string, lang?: VoiceLang): Promise<Syllable[]> {
  const clean = text.replace(/_/g, '').replace(/\+/g, ' ')
  await syllables([clean], lang)
  return cached(lang)(clean)
}

export async function readLyricSlots(text: string, rules: 1 | 2, lang?: VoiceLang) {
  await syllables(lyricTexts(text), lang)
  const { lyricSlots } = await import('./lyrics')
  return lyricSlots(text, cached(lang), rules)
}

export async function voiceNoteCount(text: string, rules: 1 | 2 = 1, lang?: VoiceLang): Promise<number> {
  await syllables(lyricTexts(text), lang)
  return lyricNoteCount(text, cached(lang), rules)
}

/** the parts of the song the voice needs, copied, so edits during a render don't mix in */
function snapshot(project: Project): Pick<Project, 'bpm' | 'tempoMap' | 'tracks'> {
  return {
    bpm: project.bpm,
    tempoMap: structuredClone(project.tempoMap),
    tracks: structuredClone(project.tracks.filter(t => t.kind === 'voice')),
  }
}

async function render(song: ReturnType<typeof snapshot>): Promise<void> {
  const map = new TempoMap(song.bpm, song.tempoMap)
  const first = !syllableCache.has('la')
  if (first) setVoiceStatus({ state: 'loading', message: t('Loading the singing voice…') })
  await syllables(['la'])
  for (const lang of new Set(song.tracks.map(t => t.voice?.lang))) {
    await syllables(song.tracks.filter(t => t.voice?.lang === lang).flatMap(t => t.clips.flatMap(c => lyricTexts(c.lyrics ?? ''))), lang)
  }
  const la = syllableCache.get('la')![0]

  const plans = song.tracks.map(t => ({ track: t, parts: planVoiceTrack(t, map, cached(t.voice?.lang), la) }))
  const todo = plans.flatMap(p => p.parts).filter(part => !sampleStore.has(sampleIdOf(part.job))).length
  let done = 0
  const errors: string[] = []
  const tracks = new Map<string, Clip[]>()
  const sung = new Map<string, string[]>()
  const intervals = new Map<string, import('./chips').SungInterval[]>()
  const sources = new Map<string, ({ clipId: string; src: SlotSource } | null)[]>()
  for (const { track, parts } of plans) {
    const clips: Clip[] = []
    for (const part of parts) {
      const id = sampleIdOf(part.job)
      let buffer = sampleStore.get(id)
      if (!buffer) {
        setVoiceStatus({ state: 'rendering', message: t('Singing… ({done} of {total})', { done: done + 1, total: todo }) })
        const res = await ask({ type: 'render', job: part.job }).catch((e: Error) => ({ id: 0, ok: false as const, error: e.message }))
        done++
        if (!res.ok || !res.samples) {
          errors.push(res.ok ? t('no sound') : res.error)
          continue
        }
        buffer = new AudioBuffer({ length: res.samples.length, numberOfChannels: 1, sampleRate: VOICE_RATE })
        buffer.copyToChannel(res.samples, 0)
        if ('kind' in part.job && part.job.kind === 'beat' && part.job.mic) buffer = await (await import('./mic-fx')).bakeMic(buffer)
        sampleStore.putTransient(id, t('Singing voice'), buffer)
        rendered.add(id)
        if (res.tele) try { readings.set(id, TeleTrack.parse(new Uint8Array(res.tele))) } catch { /* the sound stands without them */ }
        if (res.message) sampleMessages.set(id, res.message)
      }
      const message = sampleMessages.get(id)
      if (message) clipMessages.set(part.clipId, message)
      else clipMessages.delete(part.clipId)
      clips.push(placedClip(part, id, buffer.duration, map))
      sung.set(part.clipId, part.sung)
      intervals.set(part.clipId, part.intervals)
      sources.set(part.clipId, part.sources)
    }
    tracks.set(track.id, clips)
  }
  if (!currentVoiceSnapshot(song)) return
  publishVoices(tracks, sung, sources, intervals)
  // let go of renders nothing plays any more
  const playing = playingSamples()
  for (const id of rendered) {
    if (!playing.has(id)) {
      sampleStore.forget(id)
      sampleMessages.delete(id)
      readings.delete(id)
      rendered.delete(id)
    }
  }
  setVoiceStatus(errors.length ? { state: 'error', message: t('Some notes could not be sung ({error}).', { error: errors[0] }) } : { state: 'ready', message: '' })
}

export function sampleIdOf(job: AnyVoiceJob): string {
  return `voice-${hash(ENGINE_BUILD + JSON.stringify(job))}`
}

// one render at a time; a call made while one runs waits for the newest song to be rendered
let queued: { song: ReturnType<typeof snapshot>; waiters: (() => void)[] } | null = null
let running = false

export function renderVoices(project: Project): Promise<void> {
  return new Promise((resolve, reject) => {
    const song = snapshot(project)
    if (queued) {
      queued.song = song
      queued.waiters.push(resolve)
    } else {
      queued = { song, waiters: [resolve] }
    }
    if (!running) void pump().catch(reject)
  })
}

async function pump(): Promise<void> {
  running = true
  try {
    while (queued) {
      const q = queued
      queued = null
      try {
        await render(q.song)
      } catch (e) {
        setVoiceStatus({ state: 'error', message: t('The singing voice could not load ({error}).', { error: e instanceof Error ? e.message : String(e) }) })
      } finally {
        for (const w of q.waiters) w()
      }
    }
  } finally {
    running = false
  }
}

export async function pluginExportFor(project: Project, trackId: string) {
  const track = project.tracks.find(t => t.id === trackId && t.kind === 'voice')
  if (!track?.voice) throw new Error('Voice track not found')
  const lang = track.voice.lang
  await syllables(['la'])
  await syllables(track.clips.flatMap(c => lyricTexts(c.lyrics ?? '')), lang)
  const { pluginNotes, pluginLyrics, pluginMidi, pluginSettingsText, pluginHowToText, checkPluginLyrics } = await import('./plugin-export')
  const { fileBase } = await import('../library')
  const map = new TempoMap(project.bpm, project.tempoMap)
  const read = cached(lang)
  const notes = pluginNotes(track, map, read, cached()('la')[0])
  const lyrics = pluginLyrics(track, notes, read)
  const res = await ask({ type: 'syllables', texts: [lyrics], ...(lang ? { lang } : {}) })
  if (!res.ok || !res.syllables) throw new Error(res.ok ? t('no syllables') : res.error)
  const warning = checkPluginLyrics(res.syllables[0], notes)
  const warnings = [warning, /[\u3040-\u30ff\u31f0-\u31ff]/u.test(lyrics) ? t("The plugin's current release does not read Japanese kana yet, so those words may be skipped.") : null].filter((s): s is string => !!s)
  const base = `${fileBase(project.name)}-${track.name.replaceAll(/\W+/g, '-')}-chimera`
  return { base, midi: pluginMidi(project, track, notes, map), lyrics, settings: pluginSettingsText(track), howTo: pluginHowToText(track.name, base), warnings, noteCount: notes.length }
}
