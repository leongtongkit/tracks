import { t } from '../i18n/i18n'
import { normaliseSpeech, normaliseVoiceControls, TempoMap, VOICE_LANGS, type Speech, type VoiceLang } from './project'
import { defaultBeat, normaliseBeat, type Beat, type BeatId } from './voice/beat-format'
import { defaultCreature, normaliseCreature, type CreatureClip } from './voice/creature-format'
import { normaliseMix } from './voice/body'
import { normalisePlay } from './voice/controls'
import { liveEngine, liveVoiceInfo, voiceSources } from './voice/voice-clips'
import { chipOf } from './voice/chips'
// Central DAW state: the project document, the audio graph, the transport,
// selection/arm state, undo history, and a coarse change bus the UI
// re-renders from.

import { scheduleAutomation } from './automation'
import { History } from './history'
import { MicRecorder } from './mic'
import {
  beatsPerBar,
  defaultMixer,
  defaultProject,
  MAX_LYRICS,
  newId,
  newTrack,
  projectEndBeat,
  pruneSamples,
  warpRate,
  type AutoTarget,
  type Clip,
  type KeySig,
  type Note,
  type Project,
  type TrackData,
  type TrackKind,
  type VoicePatch,
} from './project'
import { renderProject } from './render'
import { sampleStore } from './samples'
import { quantizeLaunch, sessionAudioEvents, sessionNoteEvents } from './session'
import { settings } from './settings'
import { autoCleanRecording } from './voice/cleanup'
import { SongEngine } from './song-engine'
import { Transport } from './transport'
import { track, trackOnce } from './analytics'
import { clampInto, foldLayer, mixLayers, seamFade, type StereoLayer } from './looper/timing'
import { LoopRecorder, roundTripLatency } from './looper/recorder'
import { LooperFx } from './looper/fx'
import { PerfMonitor } from './perf-monitor'
import { isLight } from './light-mode'
import { ensureVoices, syncVoices } from './voice/voice-clips'
import { fitMatches, hasVoice } from './voice/clip-checks'
import { voiceMelody } from './voice/melody'

export type LiveMove = { type: 'launch' | 'stop'; slot: string; atBeat: number } | { type: 'loop'; trackId: string; scene: number } | { type: 'fx' }

export type DawEvent = 'project' | 'tracks' | 'clips' | 'selection' | 'transport' | 'mixer' | 'arm' | 'syllable'

const TRACK_PRESETS = ['Fat Saw', 'EP Glow', 'Retro Solo', 'Warm Pad', 'Pop Pluck', 'FM Bell', 'Synth Brass', 'Dub Wob']

/** A copy of `buffer` with `seconds` of silence in front, on a context of its own:
 *  the punch-in pad that keeps a stacked take at its real time inside the host clip. */
function padBuffer(buffer: AudioBuffer, seconds: number): AudioBuffer {
  if (!(seconds > 0.001)) return buffer
  const ctx = buffer.sampleRate ? new OfflineAudioContext(1, 1, buffer.sampleRate) : null
  if (!ctx) return buffer
  const out = ctx.createBuffer(buffer.numberOfChannels, Math.ceil((buffer.duration + seconds) * buffer.sampleRate), buffer.sampleRate)
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) out.copyToChannel(buffer.getChannelData(ch), ch, Math.round(seconds * buffer.sampleRate))
  return out
}

export class DawApp {
  readonly perf = new PerfMonitor()
  readonly liveVoiceInfo = liveVoiceInfo
  readonly liveEngine = liveEngine
  project: Project = defaultProject()
  song: SongEngine | null = null
  readonly transport: Transport
  readonly history: History
  selectedClip: { trackId: string; clipId: string } | null = null
  lastNewAudioClip: { trackId: string; clipId: string } | null = null
  // what Delete removes: the notes picked in the piano roll, or the clip, whichever was picked last
  lastPick: 'notes' | 'clip' = 'clip'
  armedTrackId: string | null = null
  recording = false

  private ctx: AudioContext | null = null
  private clickGain: GainNode | null = null
  private clipboard: Clip | null = null
  // notes copied in the piano roll (Cmd/Ctrl+C with notes selected); a clip copied after them takes over
  copiedNotes: Note[] | null = null
  private readonly listeners = new Map<DawEvent, Set<() => void>>()
  readonly liveMoveListeners = new Set<(move: LiveMove) => void>()
  liveConnection: import('./looper/live-client').LiveSession | null = null
  get liveSession(): { code: string; url: string; listeners: number; ended: boolean } | null {
    const session = this.liveConnection
    return session ? { code: session.code, url: session.url, listeners: session.listeners(), ended: session.ended } : null
  }
  private liveMove(move: LiveMove): void { for (const fn of this.liveMoveListeners) fn(move) }
  readonly editListeners = new Set<() => void>()

  constructor() {
    this.transport = new Transport({
      getNow: () => (this.ctx ? this.ctx.currentTime : 0),
      getProject: () => this.project,
      events: {
        noteOn: (trackId, pitch, vel, t) => this.song?.noteOn(trackId, pitch, vel, t),
        noteOff: (trackId, pitch, t) => this.song?.noteOff(trackId, pitch, t),
        audio: (trackId, region, t, offsetSec, durSec, rate, fadeInSec, fadeOutSec) => this.song?.playClip(trackId, region, t, offsetSec, durSec, rate, fadeInSec, fadeOutSec),
        audioStopAll: at => this.song?.stopAudioClips(at),
        slice: (from, to, beatToTime) => this.scheduleAutomationSlice(from, to, beatToTime),
        discontinuity: at => {
          this.song?.cancelAutomation(at)
          if (!this.transport.playing) this.song?.applyAutomationStatic(this.transport.positionBeat())
        },
        click: (t, accent) => this.click(t, accent),
        sessionActiveTrack: trackId => this.sessionActiveTrack(trackId),
        sessionSlice: (from, to, beatToTime) => this.bookSessionSlice(from, to, beatToTime),
      },
    })
    this.on('transport', () => this.transport.playing ? this.perf.start() : this.perf.stop())
    this.on('project', () => this.rebindSessionClips())
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => this.perf.visibilityChanged())
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => this.perf.report())
    this.history = new History(this)
    this.armedTrackId = this.project.tracks[0]?.id ?? null
  }

  // ---------- events ----------

  on(event: DawEvent, fn: () => void): void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(fn)
  }

  off(event: DawEvent, fn: () => void): void { this.listeners.get(event)?.delete(fn) }

  emit(...events: DawEvent[]): void {
    // a voice track sings what its notes and lyrics say: keep the singing in step
    if (events.some(ev => ev === 'project' || ev === 'tracks' || ev === 'clips')) {
      for (const track of this.project.tracks) for (const clip of track.clips) {
        if (clip.fit && !fitMatches(clip)) delete clip.fit
      }
      syncVoices(this.project)
      const live = this.liveVoice
      if (live) for (const clip of this.track(live.trackId)?.clips ?? []) {
        if (clip.speech || clip.play || clip.beat) continue
        void live.instance.refreshWords(clip.id, clip.lyrics ?? '', this.track(live.trackId)?.voice?.lyricRules ?? 1, this.track(live.trackId)?.voice?.lang).catch(e => console.error('Could not read live lyrics', e))
      }
      const liveVoice = live && this.track(live.trackId)?.voice
      if (live && liveVoice) live.instance.update(liveVoice)
    }
    for (const ev of events) {
      for (const fn of this.listeners.get(ev) ?? []) fn()
    }
  }

  // take an undo snapshot before a mutation; same-label calls coalesce
  checkpoint(label: string, coalesce = true): void {
    for (const listener of this.editListeners) listener()
    this.history.checkpoint(label, coalesce)
  }

  undo(): void {
    this.history.undo()
  }

  redo(): void {
    this.history.redo()
  }

  // ---------- audio ----------

  ensureAudio(): SongEngine {
    if (!this.song) {
      this.ctx = new AudioContext({ latencyHint: isLight() && !this.recording ? 'balanced' : 'interactive' })
      this.perf.setAudioContext(this.ctx)
      this.song = new SongEngine(this.ctx)
      void this.song.syncTracks(this.project)
      this.clickGain = this.ctx.createGain()
      this.clickGain.connect(this.ctx.destination)
      this.applyAudioSettings()
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.ctx && this.ctx.state !== 'running') {
          this.ctx.resume().catch(() => {})
        }
      })
    }
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {})
    return this.song
  }

  audioCtx(): AudioContext | null {
    return this.ctx
  }

  // live monitoring levels from settings (exports are unaffected — the
  // offline render builds its own graph at full level)
  applyAudioSettings(): void {
    const t = this.ctx?.currentTime ?? 0
    this.song?.masterGain.gain.setTargetAtTime(0.9 * settings.outputVolume, t, 0.02)
    this.clickGain?.gain.setTargetAtTime(settings.clickVolume, t, 0.02)
  }

  private click(t: number, accent: boolean): void {
    if (!this.ctx || !this.clickGain) return
    const osc = this.ctx.createOscillator()
    const env = this.ctx.createGain()
    osc.frequency.value = accent ? 1660 : 1108
    env.gain.setValueAtTime(0.9, t)
    env.gain.setTargetAtTime(0, t + 0.012, 0.012)
    osc.connect(env)
    env.connect(this.clickGain)
    osc.start(t)
    osc.stop(t + 0.09)
    osc.onended = () => {
      osc.disconnect()
      env.disconnect()
    }
  }

  // ---------- transport ----------

  private playRequest = 0
  private playWaiting = false

  togglePlay(): void {
    this.ensureAudio()
    const request = ++this.playRequest
    if (this.playWaiting) {
      this.playWaiting = false
      this.emit('transport')
      return
    }
    if (this.transport.playing) {
      if (this.recording) {
        this.recording = false
        this.finishMic()
      }
      this.transport.stop()
      this.song?.allNotesOff()
    } else if (hasVoice(this.project)) {
      this.playWaiting = true
      void ensureVoices(this.project).then(() => {
        if (request !== this.playRequest) return
        this.playWaiting = false
        this.transport.start()
        this.emit('transport')
      })
    } else {
      this.transport.start()
    }
    this.emit('transport')
  }

  rewind(): void {
    this.transport.setPosition(0)
    this.emit('transport')
  }

  // a play was asked for and is still loading voice engines (lock-screen
  // pause keys count it as playing so they can cancel it)
  get playPending(): boolean {
    return this.playWaiting
  }

  setBpm(bpm: number): void {
    this.checkpoint('bpm')
    this.project.bpm = Math.min(240, Math.max(40, Math.round(bpm)))
    this.transport.reanchor()
    this.emit('project')
  }

  setKey(key: Partial<KeySig>): void {
    this.checkpoint('key')
    Object.assign(this.project.key, key)
    this.emit('project')
  }

  setTimeSig(ts: Partial<{ num: number; den: number }>): void {
    this.checkpoint('time signature')
    Object.assign(this.project.timeSig, ts)
    this.emit('project')
  }

  // ---------- tempo map ----------

  addTempo(beat: number, bpm: number): void {
    if (beat <= 0) {
      this.setBpm(bpm)
      return
    }
    this.checkpoint('add tempo')
    const b = Math.max(0.001, beat)
    const existing = this.project.tempoMap.find(e => Math.abs(e.beat - b) < 0.01)
    if (existing) existing.bpm = Math.min(240, Math.max(20, Math.round(bpm)))
    else this.project.tempoMap.push({ beat: b, bpm: Math.min(240, Math.max(20, Math.round(bpm))) })
    this.project.tempoMap.sort((a, c) => a.beat - c.beat)
    this.transport.reanchor()
    this.emit('project')
  }

  removeTempo(index: number): void {
    if (index < 0 || index >= this.project.tempoMap.length) return
    this.checkpoint('remove tempo')
    this.project.tempoMap.splice(index, 1)
    this.transport.reanchor()
    this.emit('project')
  }

  // ---------- markers ----------

  addMarker(beat: number, name: string): void {
    this.checkpoint('add marker')
    this.project.markers.push({ beat: Math.max(0, beat), name: name.slice(0, 40) || t('Mark') })
    this.project.markers.sort((a, b) => a.beat - b.beat)
    this.emit('project')
  }

  removeMarker(index: number): void {
    if (index < 0 || index >= this.project.markers.length) return
    this.checkpoint('remove marker')
    this.project.markers.splice(index, 1)
    this.emit('project')
  }

  // ---------- session view (clip launch) ----------

  // tracks with a launched session clip → { clip, launchBeat (quantised) }
  private readonly sessionActive = new Map<string, { clip: Clip; launchBeat: number }>()
  liveLaunchBeat(trackId: string, scene: number): number | undefined {
    const active = this.sessionActive.get(trackId)
    return active && this.track(trackId)?.session[scene]?.id === active.clip.id ? active.launchBeat : undefined
  }

  isSlotPlaying(trackId: string, sceneIndex: number): boolean {
    const a = this.sessionActive.get(trackId)
    return !!a && this.track(trackId)?.session[sceneIndex] === a.clip
  }

  sessionActiveTrack(trackId: string): boolean {
    return this.sessionActive.has(trackId)
  }

  addScene(): void {
    this.checkpoint('add scene')
    this.project.scenes.push({ name: t('Scene {n}', { n: this.project.scenes.length + 1 }) })
    this.emit('tracks')
  }

  // put a copy of the currently-selected clip (or a new empty one) into a slot
  captureToSlot(trackId: string, sceneIndex: number): void {
    const track = this.track(trackId)
    if (!track) return
    const sel = this.selectedClip ? this.clip(this.selectedClip) : null
    const src = sel && this.selectedClip?.trackId === trackId ? sel : null
    const clip: Clip = src
      ? { ...structuredClone(src), id: newId(), start: 0 }
      : { id: newId(), start: 0, length: 4, notes: [] }
    this.checkpoint('capture session clip')
    while (track.session.length <= sceneIndex) track.session.push(null)
    track.session[sceneIndex] = clip
    if (sceneIndex >= this.project.scenes.length) this.project.scenes.push({ name: t('Scene {n}', { n: sceneIndex + 1 }) })
    this.emit('tracks')
  }

  // open a session slot in the piano roll for editing (creates a blank clip if
  // the slot is empty). Edits mutate the clip in place — a launched copy hears
  // them on its next loop.
  editSessionSlot(trackId: string, sceneIndex: number): void {
    const track = this.track(trackId)
    if (!track) return
    let clip = track.session[sceneIndex]
    if (!clip) {
      this.checkpoint('new session clip')
      clip = { id: newId(), start: 0, length: 4, notes: [] }
      while (track.session.length <= sceneIndex) track.session.push(null)
      track.session[sceneIndex] = clip
      if (sceneIndex >= this.project.scenes.length) this.project.scenes.push({ name: t('Scene {n}', { n: sceneIndex + 1 }) })
    }
    this.selectClip(trackId, clip.id)
  }

  clearSlot(trackId: string, sceneIndex: number): void {
    const track = this.track(trackId)
    if (!track || !track.session[sceneIndex]) return
    this.checkpoint('clear session clip')
    if (this.isSlotPlaying(trackId, sceneIndex)) this.stopSlot(trackId)
    track.session[sceneIndex] = null
    this.emit('tracks')
  }

  // launch a slot: it loops on its track from the next bar, overriding the arrangement
  launchSlot(trackId: string, sceneIndex: number): void {
    const atBeat = this.transport.positionBeat()
    const clip = this.track(trackId)?.session[sceneIndex]
    if (!clip) {
      this.stopSlot(trackId)
      return
    }
    this.ensureAudio()
    // register the override BEFORE (re)starting the transport, so the first
    // pump books the session clip instead of the arrangement on this track
    const bar = beatsPerBar(this.project.timeSig)
    const launchBeat = quantizeLaunch(atBeat, bar)
    const previous = this.sessionActive.get(trackId)
    const previousScene = previous ? this.track(trackId)?.session.findIndex(item => item?.id === previous.clip.id) ?? -1 : -1
    if (previousScene >= 0 && previousScene !== sceneIndex) this.liveMove({ type: 'stop', slot: `${trackId}:${previousScene}`, atBeat })
    this.sessionActive.set(trackId, { clip, launchBeat })
    this.liveMove({ type: 'launch', slot: `${trackId}:${sceneIndex}`, atBeat: launchBeat })
    if (!this.transport.playing) this.transport.start()
    this.emit('tracks', 'transport')
  }

  stopSlot(trackId: string): void {
    const atBeat = this.transport.positionBeat()
    const active = this.sessionActive.get(trackId)
    if (!active || !this.sessionActive.delete(trackId)) return
    const scene = this.track(trackId)?.session.findIndex(clip => clip?.id === active.clip.id) ?? -1
    if (scene >= 0) this.liveMove({ type: 'stop', slot: `${trackId}:${scene}`, atBeat })
    this.song?.channel(trackId)?.allNotesOff()
    this.emit('tracks', 'transport')
  }

  launchScene(sceneIndex: number): void {
    track('scene_launch', { scene: sceneIndex })
    for (const track of this.project.tracks) {
      if (track.session[sceneIndex]) this.launchSlot(track.id, sceneIndex)
      else this.stopSlot(track.id)
    }
  }

  stopAllSession(): void {
    for (const id of [...this.sessionActive.keys()]) this.stopSlot(id)
  }

  /** an undo/redo or a song load replaces every clip object; a launched slot
   * must keep pointing at its surviving clip (matched by id) so the pad keeps
   * telling the truth about what is sounding. A slot whose clip the change
   * removed stops — undoing a recording stops its own loop. */
  private rebindSessionClips(): void {
    for (const [trackId, a] of this.sessionActive) {
      const fresh = this.track(trackId)?.session.find(s => s?.id === a.clip.id)
      if (fresh) a.clip = fresh
      else {
        this.sessionActive.delete(trackId)
        this.song?.channel(trackId)?.allNotesOff()
      }
    }
  }

  // ---------- looper mode ----------
  // The session view worn as a performance looper: each track is a loop slot,
  // each scene a launch snapshot. Recorded loops become real clips — the same
  // clip object sits in the slot and in the arrangement, so loops stay with the
  // song, show on the timeline and export like any track.

  looperMode = false
  looperScene = 0 // the scene column new loops record into
  looperNotice: string | null = null // short word when a pass catches nothing
  private looperRec: LoopRecorder | null = null
  private looperRecTrack: string | null = null
  private looperRecScene = 0
  private looperRecPhase = 0 // beats into the loop where an overdub's pass began
  private looperMic: MicRecorder | null = null
  private looperMicAt = 0
  private looperFx: LooperFx | null = null
  looperMasterFilter = 0.5
  // layer stacks per slot (in-memory; an existing loop overdubs as one base layer)
  private readonly loopLayers = new Map<string, StereoLayer[]>()
  private readonly loopUndo: { slot: string; layers?: number; notes?: { trackId: string; scene: number; notes: Note[] } }[] = []

  toggleLooperMode(): void {
    this.looperMode = !this.looperMode
    if (!this.looperMode) {
      this.cancelLoopPass()
      this.looperFx?.disengage()
    } else {
      track('looper_open')
      this.ensureAudio()
      if (this.song && this.ctx) {
        this.looperFx = new LooperFx({
          ctx: () => this.audioCtx(),
          channel: id => this.song?.channel(id),
          insertMasterLive: (first, last) => this.song?.insertMasterLive(first, last),
        })
        this.looperFx.engageMaster()
        this.looperFx.reengage(this.project.tracks.map(tr => tr.id))
      }
    }
    this.emit('transport')
  }

  /** live FX got unwired by a channel rebuild (track added/removed) — re-apply */
  looperFxRefresh(): void {
    if (this.looperMode) this.looperFx?.reengage(this.project.tracks.map(tr => tr.id))
  }

  setLooperCrossfade(x: number): void {
    this.looperFx?.setCrossfade(x)
    this.liveMove({ type: 'fx' })
    track('crossfade', { to: Math.round(Math.max(0, Math.min(1, x)) * 100) })
  }

  setLooperSlotFilter(trackId: string, t: number): void {
    this.looperFx?.setSlotFilter(trackId, t)
    this.liveMove({ type: 'fx' })
  }

  setLooperMasterFilter(t: number): void {
    this.looperFx?.setMasterFilter(t)
    this.looperMasterFilter = t
    this.liveMove({ type: 'fx' })
  }

  setLooperGroup(trackId: string, group: 'A' | 'B'): void {
    this.looperFx?.setGroup(trackId, group)
    this.liveMove({ type: 'fx' })
  }

  looperGroup(trackId: string): 'A' | 'B' {
    return this.looperFx?.group(trackId) ?? 'A'
  }

  looperSlotFilter(trackId: string): number { return this.looperFx?.slotFilter(trackId) ?? 0.5 }

  looperCrossfadeValue(): number {
    return this.looperFx?.crossfadeValue() ?? 0.5
  }

  get looperPass(): { trackId: string; scene: number; state: 'armed' | 'recording' } | null {
    if (!this.looperRec || this.looperRec.state === 'idle') return null
    return { trackId: this.looperRecTrack!, scene: this.looperRecScene, state: this.looperRec.state }
  }

  /** press a slot's record button: mic on audio tracks, live keys/MIDI on
   *  instrument tracks; a second press finishes the loop (open length rounds
   *  up to whole bars). Fixed bars = 1/2/4/8. */
  async looperRecord(trackId: string, sceneIndex = this.looperScene, fixedBars?: number): Promise<void> {
    if (this.looperRec) {
      if (this.looperRecTrack === trackId && this.looperRecScene === sceneIndex) await this.finishLoopPass()
      return // a pass on another slot: ignore (the panel disables those buttons)
    }
    const target = this.track(trackId)
    if (!target) return
    const kind = target.kind === 'audio' ? 'mic' : 'notes'
    // the selector sets how long ANY pass records (Open = until the second
    // press, N = N bars); what an overdub plays then folds into the existing
    // loop, which keeps its own length
    const bars = fixedBars ?? undefined
    this.ensureAudio()
    if (!this.transport.playing) this.transport.start()
    this.armTrack(trackId)
    const ctx = this.audioCtx()
    if (!ctx) return
    if (kind === 'mic') {
      this.looperMic = new MicRecorder()
      try {
        await this.looperMic.start(ctx, false)
        this.looperMicAt = ctx.currentTime
      } catch {
        this.looperMic = null
        this.micError = t('Microphone unavailable or denied.')
        this.emit('transport')
        return
      }
    }
    this.looperRecTrack = trackId
    this.looperRecScene = sceneIndex
    const rec = new LoopRecorder({
      positionBeat: () => this.transport.positionBeat(),
      beatToTime: b => this.transport.beatToTime(b),
      bpm: () => this.project.bpm,
      barBeats: () => this.project.timeSig.num * 4 / this.project.timeSig.den,
      sampleRate: () => ctx.sampleRate,
      latency: () => roundTripLatency(ctx),
      startMic: async () =>
        this.looperMic
          ? { startedAt: this.looperMicAt, stop: () => ({ toChannels: () => this.stopLooperMic() }) }
          : null,
      songLoop: () => (this.project.loop.on ? { start: this.project.loop.start, end: this.project.loop.end } : null),
      now: () => ctx.currentTime,
    })
    this.looperRec = rec
    await rec.press(kind, bars)
    if (this.looperRec.state === 'idle') {
      // the mic failed after all
      this.looperRec = null
      this.looperRecTrack = null
      return
    }
    // the bar line arrives: the pass is officially rolling — and a fixed
    // length ends itself on its own last bar, so the loop lands without a
    // second press
    const barSec = this.nextBeatOccurrence(rec.loopStart)
    const lead = Math.max(0, (barSec - ctx.currentTime) * 1000)
    const passLenBeats = bars ? bars * (this.project.timeSig.num * 4 / this.project.timeSig.den) : 0
    // an overdub on a PLAYING loop must land in the loop's phase: where the
    // loop itself is at the pass's start bar
    const active = this.sessionActive.get(trackId)
    const loopClip = target.session[sceneIndex]
    this.looperRecPhase = active && loopClip && loopClip.length > 0 ? ((rec.loopStart - active.launchBeat) % loopClip.length + loopClip.length) % loopClip.length : 0
    window.setTimeout(() => {
      if (this.looperRec !== rec) return
      rec.begin(barSec)
      this.emit('transport')
      if (passLenBeats > 0) this.scheduleLoopAutoStop(rec, Math.max(0, (this.nextBeatOccurrence(rec.loopStart + passLenBeats) - ctx.currentTime) * 1000))
    }, lead)
    this.emit('transport')
  }

  /** the audio-clock time a beat next sounds: a wrapped song loop makes plain
   *  beatToTime point one pass into the past — lift it by one loop length */
  private nextBeatOccurrence(beat: number): number {
    const t = this.transport.beatToTime(beat)
    const now = this.audioCtx()?.currentTime ?? 0
    if (t > now || !this.project.loop.on) return t
    const { start, end } = this.project.loop
    return t + (this.transport.beatToTime(end) - this.transport.beatToTime(start))
  }

  private scheduleLoopAutoStop(rec: LoopRecorder, ms: number): void {
    window.setTimeout(() => {
      if (this.looperRec === rec && rec.state === 'recording') void this.finishLoopPass()
    }, Math.max(0, ms))
  }

  private stopLooperMic(): StereoLayer | null {
    const buffer = this.looperMic?.stop() ?? null
    this.looperMic = null
    if (!buffer) return null
    return [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()]
  }

  /** the second press (or an outside stop): cut the loop into the slot */
  async finishLoopPass(): Promise<void> {
    const rec = this.looperRec
    if (!rec) return
    const trackId = this.looperRecTrack!
    const sceneIndex = this.looperRecScene
    rec.requestStop() // an open pass takes its length from this press
    const result = rec.finish()
    this.looperRec = null
    this.looperRecTrack = null
    if (!result) {
      // nothing usable was caught (pressed before the bar, or silence): say
      // so instead of leaving a dead recording light
      this.looperNotice = t('Nothing was recorded.')
      window.setTimeout(() => {
        if (this.looperNotice === t('Nothing was recorded.')) this.looperNotice = null
        this.emit('transport')
      }, 2500)
      this.emit('transport')
      return
    }
    this.looperNotice = null
    const bars = Math.round(result.lengthBeats / (this.project.timeSig.num * 4 / this.project.timeSig.den))
    const existing = this.track(trackId)?.session[sceneIndex] ?? null
    track(existing ? 'loop_overdub' : 'loop_record', { source: result.kind === 'audio' ? 'mic' : 'keys', bars })
    this.checkpoint(existing ? 'overdub loop' : 'record loop')
    if (result.kind === 'notes') {
      let clip = existing
      if (!clip) {
        clip = { id: newId(), start: result.startBeat, length: result.lengthBeats, notes: [] }
        this.track(trackId)!.session[sceneIndex] = clip
        this.track(trackId)!.clips.push(clip)
      } else {
        this.loopUndo.push({ slot: `${trackId}:${sceneIndex}`, notes: { trackId, scene: sceneIndex, notes: clip.notes.map(n => ({ ...n })) } })
        // an overdub folds into the loop it plays over, IN ITS PLAYING PHASE:
        // the clip keeps its length, and everything played lands where the
        // loop was heard when it was played
        const len = clip.length
        const folded = result.notes.map(n => {
          const start = len > 0 ? (this.looperRecPhase + n.start) % len : n.start
          return { ...n, start, dur: Math.min(n.dur, len - start) }
        }).filter(n => n.dur > 0)
        clip.notes = clip.notes.concat(folded)
        this.selectClip(trackId, clip.id)
        this.liveMove({ type: 'loop', trackId, scene: sceneIndex })
        this.emit('clips', 'tracks', 'transport')
        return
      }
      clip.notes = clip.notes.concat(result.notes)
      this.selectClip(trackId, clip.id)
    } else {
      const key = `${trackId}:${sceneIndex}`
      const layers = this.loopLayers.get(key) ?? (existing?.audio ? [this.channelsOf(existing)] : [])
      this.loopUndo.push({ slot: key, layers: layers.length })
      let layer = result.layer
      let lengthBeats = result.lengthBeats
      if (existing?.audio) {
        // the loop keeps its own length; the overdub's audio folds into it,
        // rotated to where the loop was in its phase when the pass began
        const exBuf = sampleStore.get(existing.audio.sampleId)
        const exFrames = exBuf?.length ?? 0
        if (exFrames > 0) {
          const offsetFrames = (this.looperRecPhase / existing.length) * exFrames
          layer = foldLayer(result.layer, exFrames, offsetFrames)
        }
        lengthBeats = existing.length
      }
      layers.push(layer)
      this.loopLayers.set(key, layers)
      this.writeLoopSample(trackId, sceneIndex, layers, result.startBeat, lengthBeats, existing ?? undefined)
    }
    this.liveMove({ type: 'loop', trackId, scene: sceneIndex })
    this.emit('clips', 'tracks', 'transport')
  }

  /** mix layers → seam fade → clamp → sample, and bind it to the slot's clip */
  private writeLoopSample(trackId: string, sceneIndex: number, layers: StereoLayer[], startBeat: number, lengthBeats: number, existing?: Clip): void {
    const mix = mixLayers(layers)
    if (!mix) return
    const ctx = this.audioCtx()
    const trackData = this.track(trackId)
    if (!ctx || !trackData) return
    seamFade(mix, Math.round(ctx.sampleRate * 0.003)) // 3 ms: the seam dips through zero inaudibly
    const buffer = new AudioBuffer({ length: mix[0].length, numberOfChannels: 2, sampleRate: ctx.sampleRate })
    clampInto(buffer.getChannelData(0), mix[0])
    clampInto(buffer.getChannelData(1), mix[1])
    const prior = existing?.audio?.sampleId
    const id = prior ?? newId()
    const n = Object.keys(this.project.samples).length + 1
    sampleStore.put(id, t('Loop {n}', { n }), buffer)
    this.project.samples[id] = { name: t('Loop {n}', { n }), duration: buffer.duration }
    const region = { sampleId: id, offsetSec: 0, gain: 1, warp: 'repitch' as const, origBpm: this.project.bpm, fadeIn: 0, fadeOut: 0 }
    let clip = existing
    if (!clip) {
      clip = { id: newId(), start: startBeat, length: lengthBeats, notes: [], audio: region }
      trackData.session[sceneIndex] = clip
      trackData.clips.push(clip)
    } else {
      clip.audio = region
      clip.length = lengthBeats
    }
    this.selectClip(trackId, clip.id)
  }

  private channelsOf(clip: Clip): StereoLayer {
    const buffer = clip.audio ? sampleStore.get(clip.audio.sampleId) : null
    if (!buffer) return [new Float32Array(0), new Float32Array(0)]
    return [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()]
  }

  /** undo the last layer: audio rebuilds bit for bit, notes restore the saved copy */
  looperUndoLast(): void {
    const snap = this.loopUndo.pop()
    if (!snap) return
    if (snap.notes) {
      const clip = this.track(snap.notes.trackId)?.session[snap.notes.scene]
      if (clip) clip.notes = snap.notes.notes
      this.selectClip(snap.notes.trackId, clip?.id ?? '')
    } else if (snap.layers !== undefined) {
      const layers = this.loopLayers.get(snap.slot)
      if (layers) {
        layers.length = snap.layers
        const [trackId, sceneStr] = snap.slot.split(':')
        const scene = Number(sceneStr)
        const clip = this.track(trackId)?.session[scene]
        if (clip && layers.length > 0) this.writeLoopSample(trackId, scene, layers, clip.start, clip.length, clip)
        else if (clip) this.clearSlot(trackId, scene)
      }
    }
    this.emit('clips', 'tracks', 'transport')
  }

  cancelLoopPass(): void {
    this.looperRec?.cancel()
    this.looperRec = null
    this.looperRecTrack = null
    this.stopLooperMic()
    this.emit('transport')
  }

  // live keys feed the loop pass while one runs on the armed track
  private looperNoteTap(pitch: number, vel: number, on: boolean): void {
    if (!this.looperRec || this.looperRec.state === 'idle' || this.looperRecTrack !== this.armedTrackId) return
    if (on) this.looperRec.noteOn(pitch, vel)
    else this.looperRec.noteOff(pitch)
  }

  // book the looped session clips due in [from, to) (called from the transport pump)
  private bookSessionSlice(from: number, to: number, beatToTime: (b: number) => number): void {
    if (!this.song) return
    for (const [trackId, a] of this.sessionActive) {
      for (const ev of sessionNoteEvents(a.clip, trackId, a.launchBeat, from, to)) {
        const tOn = beatToTime(ev.startBeat)
        this.song.noteOn(trackId, ev.pitch, ev.vel, tOn)
        this.song.noteOff(trackId, ev.pitch, Math.max(tOn + 0.02, beatToTime(ev.startBeat + ev.durBeats) - 0.01))
      }
      for (const ev of sessionAudioEvents(a.clip, trackId, a.launchBeat, from, to)) {
        const rate = warpRate(ev.region, this.project.bpm)
        const end = ev.startBeat + ev.durBeats
        const wall = beatToTime(end) - beatToTime(ev.startBeat)
        this.song.playClip(trackId, ev.region, beatToTime(ev.startBeat), ev.region.offsetSec, wall * rate, rate, 0, 0)
      }
    }
  }

  // ---------- tracks ----------

  track(id: string): TrackData | undefined {
    return this.project.tracks.find(t => t.id === id)
  }

  /** A new track; `beatbox` is a voice track whose clip beatboxes (CHIMERA's Beatbox), `creature` one whose clip
   *  plays one of CHIMERA's four creatures (its Bestiary). */
  addTrack(kind: TrackKind | 'beatbox' | 'creature' = 'synth'): TrackData {
    this.checkpoint('add track')
    let track: TrackData
    if (kind === 'beatbox') {
      track = newTrack(t('Beatbox'), { kind: 'voice' })
      track.voice!.body = 'male' // the site's Beatbox starts on its default body, male
      const bar = beatsPerBar(this.project.timeSig)
      const clip: Clip = { id: newId(), start: Math.max(0, Math.floor(this.transport.positionBeat() / bar) * bar), length: bar * 2, notes: [], beat: defaultBeat() }
      track.clips.push(clip)
      this.selectedClip = { trackId: track.id, clipId: clip.id }
    } else if (kind === 'creature') {
      // the site's Bestiary starts on the songbird, every control at its default, the keys playing its held voice
      track = newTrack(t('Creature'), { kind: 'voice' })
      // the site's keys start from its default body, male: the A key is C3, which the songbird folds to 1046.5 Hz
      track.voice!.body = 'male'
      const bar = beatsPerBar(this.project.timeSig)
      const clip: Clip = { id: newId(), start: Math.max(0, Math.floor(this.transport.positionBeat() / bar) * bar), length: bar * 2, notes: voiceMelody(this.project.key, 4, bar / 2), creature: defaultCreature() }
      track.clips.push(clip)
      this.selectedClip = { trackId: track.id, clipId: clip.id }
    } else if (kind === 'synth') {
      const preset = TRACK_PRESETS[this.project.tracks.length % TRACK_PRESETS.length]
      track = newTrack(preset, { preset })
      track.nameFromPreset = true
    } else {
      const names: Record<TrackKind, string> = { synth: t('Synth'), drums: t('Drums'), sampler: t('Sampler'), pads: t('Pads'), audio: t('Audio'), bus: t('Group'), soundfont: t('SoundFont'), voice: t('Voice') }
      track = newTrack(names[kind], { kind })
    }
    if (kind === 'voice') {
      const bar = beatsPerBar(this.project.timeSig)
      const clip: Clip = { id: newId(), start: Math.max(0, Math.floor(this.transport.positionBeat() / bar) * bar), length: bar * 2, notes: voiceMelody(this.project.key, 8, bar * 2 / 8), lyrics: t('Type your own words here') }
      track.clips.push(clip)
      this.selectedClip = { trackId: track.id, clipId: clip.id }
    }
    this.project.tracks.push(track)
    this.armedTrackId = track.id // a new track is what you want to play next
    void this.song?.syncTracks(this.project)
    this.looperFxRefresh()
    this.emit('tracks', 'arm')
    if (kind === 'voice' || kind === 'beatbox' || kind === 'creature') this.emit('selection')
    return track
  }

  removeTrack(id: string): void {
    const i = this.project.tracks.findIndex(t => t.id === id)
    if (i === -1) return
    this.checkpoint('remove track')
    this.project.tracks.splice(i, 1)
    if (this.selectedClip?.trackId === id) this.selectedClip = null
    if (this.armedTrackId === id) this.armedTrackId = this.project.tracks[0]?.id ?? null
    void this.song?.syncTracks(this.project)
    this.looperFxRefresh()
    this.emit('tracks', 'selection')
  }

  // Freeze: bounce the track (in isolation, with a neutral strip) to a sample,
  // then play that back through the live strip instead of synthesising it —
  // saves CPU on dense projects. Returns false if the track can't be frozen.
  freezing: string | null = null
  async freezeTrack(id: string): Promise<boolean> {
    const track = this.track(id)
    if (!track || track.kind === 'bus' || track.kind === 'voice' || track.frozen || this.freezing) return false
    this.freezing = id
    this.emit('tracks')
    try {
      const endBeat = projectEndBeat(this.project)
      const clone = structuredClone(track)
      clone.frozen = undefined
      clone.mixer = { ...defaultMixer(), volume: 1, output: 'master' } // neutral: capture the dry tone
      const solo: Project = { ...this.project, tracks: [clone], loop: { on: false, start: 0, end: endBeat } }
      const buf = await renderProject(solo, 44100, { neutralMaster: true })
      const sid = newId()
      const name = t('{name} (frozen)', { name: track.name })
      sampleStore.put(sid, name, buf)
      this.project.samples[sid] = { name, duration: buf.duration }
      this.checkpoint('freeze track')
      track.frozen = { sampleId: sid, lengthBeats: endBeat }
      await this.song?.syncTracks(this.project)
      return true
    } finally {
      this.freezing = null
      this.emit('tracks')
    }
  }

  unfreezeTrack(id: string): void {
    const track = this.track(id)
    if (!track?.frozen) return
    this.checkpoint('unfreeze track')
    const sid = track.frozen.sampleId
    delete track.frozen
    pruneSamples(this.project)
    if (!this.project.samples[sid]) void sampleStore.remove(sid)
    void this.song?.syncTracks(this.project)
    this.emit('tracks')
  }

  setSoundFont(id: string, patch: Partial<TrackData['soundfont']>): void {
    const track = this.track(id)
    if (!track) return
    this.checkpoint(`soundfont ${id}`)
    Object.assign(track.soundfont, patch)
    void this.song?.syncTracks(this.project)
    this.emit('tracks')
  }

  setVoice(id: string, patch: Partial<VoicePatch>): void {
    const track = this.track(id)
    if (!track?.voice) return
    this.checkpoint(`voice ${id} ${Object.keys(patch).join(',')}`)
    const before = JSON.stringify([track.voice.body, track.voice.mix])
    Object.assign(track.voice, patch)
    if (patch.mix) { delete track.voice.mix; Object.assign(track.voice, normaliseMix(patch.mix)) }
    if (track.voice.mix === undefined) delete track.voice.mix
    // a new body speaks at its own pitch, as the site's does
    if (JSON.stringify([track.voice.body, track.voice.mix]) !== before && track.voice.play?.source) delete track.voice.play.source.f0
    const play = normalisePlay(track.voice.play)
    if (play) track.voice.play = play
    else delete track.voice.play
    if (!VOICE_LANGS.includes(track.voice.lang as VoiceLang)) delete track.voice.lang
    if (track.voice.whisper !== true) delete track.voice.whisper
    const controls = normaliseVoiceControls(track.voice)
    delete track.voice.vibratoRate; delete track.voice.epilarynx; delete track.voice.brightness
    Object.assign(track.voice, controls)
    this.emit('tracks')
  }

  // the words a voice clip sings; empty text removes them
  setClipLyrics(trackId: string, clipId: string, text: string, coalesce = true): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    const next = text.slice(0, MAX_LYRICS)
    if (!clip || (clip.lyrics ?? '') === next) return
    this.checkpoint('lyrics', coalesce)
    delete clip.fit
    if (next.trim()) clip.lyrics = next
    else delete clip.lyrics
    this.emit('clips')
  }

  /** What a voice clip does: sing its words, speak a text, play (its notes hold the voice's mouth shape), beatbox,
   *  or play a creature (its notes play the creature's held voice or a call). */
  setVoiceClipKind(trackId: string, clipId: string, kind: 'sing' | 'speak' | 'play' | 'beat' | 'creature', speech?: Speech): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip || clip.audio) return
    const now = clip.creature ? 'creature' : clip.beat ? 'beat' : clip.speech ? 'speak' : clip.play ? 'play' : 'sing'
    if (now === kind) return
    this.checkpoint('voice clip kind', false)
    delete clip.play
    delete clip.speech
    delete clip.beat
    delete clip.creature
    if (kind === 'play') clip.play = true
    // a creature plays the clip's notes as they are
    if (kind === 'creature') clip.creature = defaultCreature()
    // a beat plays its pattern, not notes (Undo brings the tune back)
    if (kind === 'beat') { clip.beat = defaultBeat(); clip.notes = [] }
    if (kind === 'speak') {
      // as the site's Speak: the words, said where the clip starts (notes drawn later say a line each; Undo brings the tune back)
      clip.speech = normaliseSpeech(speech ?? { text: '', rate: 1 })
      clip.notes = []
    }
    this.emit('clips')
  }

  /** A beat clip's pattern, swing or Mic FX; an edited pattern no longer is the preset it came from. */
  setClipBeat(trackId: string, clipId: string, patch: Partial<Beat>, what: string, coalesce = false): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip?.beat) return
    const merged = { ...clip.beat, ...patch }
    if (patch.steps && !('preset' in patch)) delete merged.preset
    const next = normaliseBeat(merged)
    if (!next || JSON.stringify(next) === JSON.stringify(clip.beat)) return
    this.checkpoint(`beat ${what}`, coalesce)
    clip.beat = next
    this.emit('clips')
  }

  /** A creature clip's creature, controls or what its keys play. A new creature starts on its own defaults (the site
   *  resets the controls and the keys' call when another creature is chosen). Controls coalesce into one Undo per turn. */
  setClipCreature(trackId: string, clipId: string, patch: Partial<CreatureClip>, what: string, coalesce = false): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip?.creature) return
    const merged: Partial<CreatureClip> = patch.id && patch.id !== clip.creature.id ? { id: patch.id, params: {}, ...patch } : { ...clip.creature, ...patch }
    if ('call' in patch && !patch.call) delete merged.call
    const next = normaliseCreature(merged)
    if (!next || JSON.stringify(next) === JSON.stringify(clip.creature)) return
    this.checkpoint(`creature ${what}`, coalesce)
    clip.creature = next
    this.emit('clips')
  }

  /** A beatbox preset: its pattern and swing in the clip, its tempo as the song's (one Undo). */
  loadBeatPreset(trackId: string, clipId: string, preset: { name: string; bpm: number; swing: number; steps: Beat['steps'] }): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip?.beat) return
    this.checkpoint('beat preset', false)
    clip.beat = normaliseBeat({ ...clip.beat, steps: preset.steps, swing: preset.swing, preset: preset.name })!
    this.project.bpm = Math.min(240, Math.max(40, Math.round(preset.bpm)))
    this.transport.reanchor()
    this.emit('clips', 'project')
  }

  /** The bass note a new hum step takes: the last key played on a beat clip (the site's bassNote). */
  bassNote = 40

  /** A beatbox pad on a voice track's beat clip: its sound now, through the track's live voice. */
  beatPad(trackId: string, id: BeatId): void {
    const track = this.track(trackId)
    const clip = track && this.liveClip(track)
    if (!track?.voice || !clip?.beat) return
    const beat = clip.beat
    this.onLiveVoice(track, live => live.beatHit(id === 'm' ? { id, note: this.bassNote } : { id }, track.voice!, beat.mic))
  }

  setClipSpeech(trackId: string, clipId: string, patch: Partial<Speech>, coalesce = true): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip?.speech) return
    const next = normaliseSpeech({ ...clip.speech, ...patch, ...('lang' in patch && !patch.lang ? { lang: undefined } : {}) })
    if (!next || JSON.stringify(next) === JSON.stringify(clip.speech)) return
    this.checkpoint(`speech ${Object.keys(patch).join(',')}`, coalesce)
    clip.speech = next
    this.emit('clips')
  }

  /** A speech clip with no notes covers what it says (`sec` seconds). */
  fitSpeechClip(trackId: string, clipId: string, sec: number): boolean {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip?.speech || clip.notes.length || !(sec > 0)) return false
    const map = new TempoMap(this.project.bpm, this.project.tempoMap)
    const start = map.secAtBeat(clip.start)
    const length = Math.max(1, Math.ceil((map.beatAtSec(start + sec) - clip.start) * 4) / 4)
    if (Math.abs(length - clip.length) < 1e-6) return false
    clip.length = length
    this.emit('clips')
    return true
  }

  /** A line chip (or From the start) on a speech clip: the clip starts there, and so does the next live key. */
  seekSpeechLine(trackId: string, clipId: string, line: number): void {
    this.setClipSpeech(trackId, clipId, { from: line }, false)
    if (this.liveVoice?.trackId === trackId) this.liveVoice.instance.seekLine(clipId, line)
  }

  /** The live voice of this track, made if need be (the speech panel's Say plays through it). */
  async liveVoiceFor(trackId: string): Promise<import('./voice/live').LiveSinging | null> {
    const track = this.track(trackId)
    const song = this.ensureAudio()
    const input = song.channel(trackId)?.input
    const ctx = this.ctx
    if (track?.kind !== 'voice' || !input || !ctx) return null
    const { LiveSinging } = this.liveVoiceModule ??= await import('./voice/live')
    if (this.liveVoice?.trackId !== trackId) this.useLiveVoice(trackId, new LiveSinging(ctx, input))
    return this.liveVoice!.instance
  }

  // the live voice moves to another track: a held breath on the old one stops, and Breathe buttons hear the new one
  private readonly breathListeners = new Set<() => void>()
  private useLiveVoice(trackId: string, instance: import('./voice/live').LiveSinging): void {
    if (this.liveVoice?.instance.breathing) this.liveVoice.instance.stop()
    this.liveVoice = { trackId, instance }
    instance.onCursor = () => this.emit('syllable')
    if (this.simulatedLoadMs) instance.simulateEngineLoad(this.simulatedLoadMs)
    instance.onBreath(() => { for (const fn of this.breathListeners) fn() })
    for (const fn of this.breathListeners) fn()
  }

  /** The site's Breathe on a voice track: the voice sounds with no key down (keys still set its pitch)
   *  until Breathe again, a sung key, or Stop. */
  async breathe(trackId: string, on: boolean): Promise<void> {
    const voice = this.track(trackId)?.voice
    if (!voice) return
    if (!on) {
      if (this.liveVoice?.trackId === trackId) await this.liveVoice.instance.breathe(false, voice)
      return
    }
    const live = await this.liveVoiceFor(trackId)
    await live?.breathe(true, this.track(trackId)?.voice ?? voice)
  }

  /** A slow computer, for the tests: the live voice's audio thread does `ms` of extra work on every block, from now on. */
  simulateEngineLoad(ms: number): void { this.simulatedLoadMs = ms; this.liveVoice?.instance.simulateEngineLoad(ms) }
  private simulatedLoadMs = 0
  /** Whether this track's voice is breathing, and a way to hear when any Breathe changes. */
  breathing(trackId: string): boolean { return this.liveVoice?.trackId === trackId && this.liveVoice.instance.breathing }
  onBreathChange(fn: () => void): () => void {
    this.breathListeners.add(fn)
    return () => this.breathListeners.delete(fn)
  }

  /** A voice control on the move: a Play or speech voice sounding live follows it before it is kept. */
  previewVoice(trackId: string, voice: import('./project').VoicePatch): void {
    if (this.liveVoice?.trackId === trackId) this.liveVoice.instance.update(voice)
  }

  makeVoiceNotes(trackId: string, clipId: string, count: number): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip || count < 1) return
    this.checkpoint('notes from words', false)
    delete clip.fit
    clip.notes = voiceMelody(this.project.key, count, 1)
    clip.length = Math.max(clip.length, count)
    this.emit('clips')
  }

  applyVoiceFit(trackId: string, clipId: string, lyrics: string, result: { notes: { midi: number; beats: number; syl: { phraseEnd: boolean } }[]; from: number[] }, bpm?: number): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip || !result.notes.length) return
    this.checkpoint('fit tune', false)
    let beat = 0
    clip.notes = result.notes.map(n => { const start = beat; beat += n.beats; return { start, dur: n.beats, pitch: n.midi, vel: 0.8 } })
    clip.length = Math.max(clip.length, beat)
    clip.lyrics = lyrics
    clip.fit = { lyrics, starts: clip.notes.map(n => n.start), from: result.from, ends: result.notes.flatMap((n, i) => n.syl.phraseEnd ? [i] : []) }
    if (bpm !== undefined) { this.project.bpm = bpm; this.transport.reanchor() }
    this.emit('clips', 'project')
  }

  /** A syllable chip (or From the start) was clicked: the next live key on this track sings from there. */
  seekLiveSyllable(trackId: string, clipId: string, chip: number | 'start', label = ''): void {
    const live = this.liveVoice
    const clip = this.clip({ trackId, clipId })
    if (!live || live.trackId !== trackId || !clip || this.selectedClip?.trackId !== trackId || this.selectedClip.clipId !== clipId) return
    const rules = this.track(trackId)?.voice?.lyricRules ?? 1
    const lang = this.track(trackId)?.voice?.lang
    if (chip === 'start') live.instance.seekStart(clipId, clip.lyrics ?? '', rules, lang)
    else live.instance.seekWord(clipId, clip.lyrics ?? '', rules, voiceSources(clipId)?.[chip], label, lang)
  }

  /** The chip of a sung clip that the next live key sings (the site's "next" mark), or -1 when the keys
   *  do not sing this clip: its track is not armed, another clip is selected, or it has no words. */
  nextLiveChip(trackId: string, clipId: string): number {
    const track = this.track(trackId)
    const clip = track && this.armedTrackId === trackId ? this.liveClip(track) : undefined
    if (!track || clip?.id !== clipId || clip.speech || clip.play || clip.beat || clip.creature) return -1
    const rules = track.voice?.lyricRules ?? 1, lang = track.voice?.lang, words = clip.lyrics ?? ''
    // no live voice yet: no key has sung, so the next one sings the first syllable
    const at = this.liveVoice?.trackId === trackId ? this.liveVoice.instance.nextSyllable(clipId, words, rules, lang) : words.trim() ? { word: 0, index: 0, holds: 0 } : null
    return at ? chipOf(voiceSources(clipId) ?? [], clipId, at) : -1
  }

  renameTrack(id: string, name: string): void {
    const track = this.track(id)
    if (!track || !name.trim()) return
    this.checkpoint('rename track')
    track.name = name.trim().slice(0, 24)
    delete track.nameFromPreset
    this.emit('tracks')
  }

  // a preset was loaded on a synth track: follow its name unless the user named the track
  presetLoaded(id: string, presetName: string): void {
    const track = this.track(id)
    const name = presetName.trim().slice(0, 24)
    if (!track || !track.nameFromPreset || !name || track.name === name) return
    track.name = name
    this.emit('tracks')
  }

  setMixer(id: string, patch: Partial<TrackData['mixer']>): void {
    const track = this.track(id)
    if (!track) return
    this.checkpoint(`mixer ${id} ${Object.keys(patch).join(',')}`)
    // write mode records the move into automation at the playhead
    const captured = this.writeAutomation(id, patch)
    Object.assign(track.mixer, patch)
    this.song?.applyMixers(this.project)
    if (captured) this.emit('clips', 'mixer') // clips event redraws lanes
    else this.emit('mixer')
  }

  armTrack(id: string): void {
    if (id !== this.armedTrackId) this.stopLiveVoice()
    this.armedTrackId = id
    this.emit('tracks', 'arm')
  }

  // ---------- clips ----------

  clip(ref: { trackId: string; clipId: string } | null): Clip | null {
    if (!ref) return null
    const track = this.track(ref.trackId)
    if (!track) return null
    return track.clips.find(c => c.id === ref.clipId) ?? track.session.find((c): c is Clip => c?.id === ref.clipId) ?? null
  }

  addClip(trackId: string, startBeat: number, length = 4): Clip | null {
    const track = this.track(trackId)
    if (!track) return null
    this.checkpoint('add clip')
    const clip: Clip = { id: newId(), start: Math.max(0, startBeat), length, notes: [] }
    track.clips.push(clip)
    this.selectClip(trackId, clip.id)
    this.emit('clips')
    return clip
  }

  deleteClip(trackId: string, clipId: string): void {
    const track = this.track(trackId)
    if (!track) return
    this.checkpoint('delete clip')
    track.clips = track.clips.filter(c => c.id !== clipId)
    if (this.selectedClip?.clipId === clipId) this.selectedClip = null
    this.emit('clips', 'selection')
  }

  selectClip(trackId: string, clipId: string): void {
    this.selectedClip = { trackId, clipId }
    this.lastPick = 'clip'
    this.emit('selection')
  }

  copyClip(): boolean {
    const clip = this.clip(this.selectedClip)
    if (!clip) return false
    this.clipboard = structuredClone(clip)
    this.copiedNotes = null
    return true
  }

  copyNotes(notes: Note[]): void {
    this.copiedNotes = notes.map(n => ({ ...n }))
  }

  // paste at the playhead (floored to the beat) on the source/armed track
  pasteClip(): Clip | null {
    if (!this.clipboard) return null
    const trackId = this.selectedClip?.trackId ?? this.armedTrackId
    const track = trackId ? this.track(trackId) : undefined
    if (!track) return null
    this.checkpoint('paste clip')
    const clip = structuredClone(this.clipboard)
    clip.id = newId()
    clip.start = Math.max(0, Math.floor(this.transport.positionBeat()))
    track.clips.push(clip)
    this.selectClip(track.id, clip.id)
    this.emit('clips')
    return clip
  }

  duplicateClip(trackId: string, clipId: string): Clip | null {
    const track = this.track(trackId)
    const clip = track?.clips.find(c => c.id === clipId)
    if (!track || !clip) return null
    this.checkpoint('duplicate clip')
    const copy = structuredClone(clip)
    copy.id = newId()
    copy.start = clip.start + clip.length
    track.clips.push(copy)
    this.selectClip(trackId, copy.id)
    this.emit('clips')
    return copy
  }

  // split at an absolute timeline beat; returns the new right-hand clip
  splitClip(trackId: string, clipId: string, atBeat: number): Clip | null {
    const track = this.track(trackId)
    const clip = track?.clips.find(c => c.id === clipId)
    if (!track || !clip) return null
    const rel = atBeat - clip.start
    if (rel <= 0 || rel >= clip.length) return null
    this.checkpoint('split clip')
    const right: Clip = {
      id: newId(),
      start: clip.start + rel,
      length: clip.length - rel,
      notes: clip.notes
        .filter(n => n.start >= rel)
        .map(n => ({ ...n, start: n.start - rel })),
    }
    if (clip.audio) {
      const rate = warpRate(clip.audio, this.project.bpm)
      right.audio = { ...clip.audio, offsetSec: clip.audio.offsetSec + rel * (60 / this.project.bpm) * rate }
    }
    clip.notes = clip.notes
      .filter(n => n.start < rel)
      .map(n => ({ ...n, dur: Math.min(n.dur, rel - n.start) }))
    clip.length = rel
    track.clips.push(right)
    this.selectClip(trackId, right.id)
    this.emit('clips')
    return right
  }

  // Snap note starts to `grid`. swing (0..1) delays every off-beat grid cell
  // toward the triplet feel (0 = straight = byte-identical to before).
  quantizeClip(trackId: string, clipId: string, grid: number, swing = 0): void {
    const clip = this.clip({ trackId, clipId })
    if (!clip || grid <= 0) return
    this.checkpoint('quantize')
    const offbeatDelay = grid * Math.max(0, Math.min(1, swing)) * 0.5
    for (const n of clip.notes) {
      const k = Math.round(n.start / grid)
      const pos = k * grid + (k % 2 === 1 ? offbeatDelay : 0)
      n.start = Math.min(clip.length - 1 / 32, Math.max(0, pos))
    }
    this.emit('clips')
  }

  humanizeClip(trackId: string, clipId: string): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip) return
    this.checkpoint('humanize')
    for (const n of clip.notes) {
      n.start = Math.max(0, n.start + (Math.random() - 0.5) * 0.06)
      n.vel = Math.min(1, Math.max(0.05, n.vel + (Math.random() - 0.5) * 0.16))
    }
    this.emit('clips')
  }

  // double the clip and tile its notes into the new half
  repeatClip(trackId: string, clipId: string): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip || clip.audio) return
    this.checkpoint('repeat clip')
    const len = clip.length
    clip.notes.push(...clip.notes.map(n => ({ ...n, start: n.start + len })))
    clip.length = len * 2
    this.emit('clips')
  }

  transposeClip(trackId: string, clipId: string, semitones: number): void {
    const clip = this.track(trackId)?.clips.find(c => c.id === clipId)
    if (!clip) return
    this.checkpoint('transpose')
    for (const n of clip.notes) {
      n.pitch = Math.min(127, Math.max(0, n.pitch + semitones))
    }
    this.emit('clips')
  }

  // live keyboard/MIDI input goes to the armed track
  private liveVoice: { trackId: string; instance: import('./voice/live').LiveSinging } | null = null
  private liveVoiceModule: typeof import('./voice/live') | null = null
  private liveVoiceQueue: Promise<void> | null = null
  private readonly heldRec = new Map<number, { startBeat: number; vel: number }>()

  stopLiveVoice(): void {
    if (this.liveVoiceQueue) {
      const pending = this.liveVoiceQueue.then(() => this.liveVoice?.instance.stop())
      this.liveVoiceQueue = pending
      void pending.finally(() => { if (this.liveVoiceQueue === pending) this.liveVoiceQueue = null })
    } else this.liveVoice?.instance.stop()
  }

  liveNoteOn(pitch: number, vel?: number): void {
    if (!this.armedTrackId) return
    const track = this.track(this.armedTrackId)
    const song = this.ensureAudio()
    if (track?.kind === 'voice' && track.voice) {
      const clip = this.liveClip(track)
      if (clip?.beat) this.bassNote = pitch
      this.onLiveVoice(track, live => void live.press(pitch, vel === undefined ? 96 : Math.round(vel * 127), clip || undefined, track.id, track.voice!))
    } else song.noteOn(this.armedTrackId, pitch, vel ?? 1)
    if (this.recording && this.transport.playing) {
      this.heldRec.set(pitch, { startBeat: this.transport.positionBeat(), vel: vel ?? 1 })
    }
    this.looperNoteTap(pitch, vel ?? 1, true)
  }

  /** The clip a voice track's keys play: the selected one on that track, else its first. */
  liveClip(track: TrackData): Clip | undefined {
    return (this.selectedClip?.trackId === track.id && track.clips.find(c => c.id === this.selectedClip?.clipId)) || track.clips[0]
  }

  // the track's live voice, made if need be; calls run in the order made, also while the voice loads
  private onLiveVoice(track: TrackData, fn: (live: import('./voice/live').LiveSinging) => void): void {
    const input = this.ensureAudio().channel(track.id)?.input
    const ctx = this.ctx
    if (!input || !ctx) return
    const start = ({ LiveSinging }: typeof import('./voice/live')) => {
      if (this.liveVoice?.trackId !== track.id) this.useLiveVoice(track.id, new LiveSinging(ctx, input))
      fn(this.liveVoice!.instance)
    }
    if (this.liveVoiceModule && !this.liveVoiceQueue) start(this.liveVoiceModule)
    else {
      const pending = (this.liveVoiceQueue ?? import('./voice/live').then(module => { this.liveVoiceModule = module })).then(() => start(this.liveVoiceModule!))
      this.liveVoiceQueue = pending
      void pending.finally(() => { if (this.liveVoiceQueue === pending) this.liveVoiceQueue = null })
    }
  }

  liveNoteOff(pitch: number): void {
    if (!this.armedTrackId) return
    if (this.track(this.armedTrackId)?.kind === 'voice') {
      if (this.liveVoiceQueue) {
        const pending = this.liveVoiceQueue.then(() => this.liveVoice?.instance.release(pitch))
        this.liveVoiceQueue = pending
        void pending.finally(() => { if (this.liveVoiceQueue === pending) this.liveVoiceQueue = null })
      } else this.liveVoice?.instance.release(pitch)
    } else this.song?.noteOff(this.armedTrackId, pitch)
    const held = this.heldRec.get(pitch)
    if (held) {
      this.heldRec.delete(pitch)
      this.commitRecordedNote(pitch, held.startBeat, this.transport.positionBeat(), held.vel)
    }
    this.looperNoteTap(pitch, 0, false)
  }

  liveBend(semitones: number): void {
    if (!this.armedTrackId) return
    this.song?.channel(this.armedTrackId)?.setBend(semitones)
  }

  // ---------- automation ----------

  automationWrite = false

  toggleAutomationWrite(): void {
    this.automationWrite = !this.automationWrite
    this.emit('transport')
  }

  // call after editing automation points: re-sync the engine so newly-empty
  // targets fall back to their static mixer value and the cursor reflects edits.
  automationEdited(): void {
    this.song?.applyMixers(this.project)
    if (this.song && !this.transport.playing) this.song.applyAutomationStatic(this.transport.positionBeat())
    this.emit('clips')
  }

  // book every track's automated params over the pump slice
  private scheduleAutomationSlice(from: number, to: number, beatToTime: (beat: number) => number): void {
    const song = this.song
    if (!song) return
    for (const track of this.project.tracks) {
      for (const target of Object.keys(track.auto) as AutoTarget[]) {
        const points = track.auto[target]
        const param = song.automationParam(track.id, target)
        if (!points || points.length === 0 || !param) continue
        scheduleAutomation(param, points, from, to, beatToTime, param.value)
      }
    }
  }

  // write mode: when a mixer param maps to an automation target, recording, and
  // the transport is rolling, drop a breakpoint at the playhead. Returns true
  // if the change was captured as automation.
  private writeAutomation(trackId: string, patch: Partial<TrackData['mixer']>): boolean {
    if (!this.automationWrite || !this.transport.playing) return false
    const track = this.track(trackId)
    if (!track) return false
    const beat = this.transport.positionBeat()
    let wrote = false
    const put = (target: AutoTarget, value: number): void => {
      const list = (track.auto[target] ??= [])
      // replace a point within a 16th of the playhead, else insert sorted
      const near = list.find(p => Math.abs(p.beat - beat) < 0.06)
      if (near) near.value = value
      else {
        list.push({ beat, value })
        list.sort((a, b) => a.beat - b.beat)
      }
      wrote = true
    }
    if (patch.volume !== undefined) put('volume', patch.volume)
    if (patch.pan !== undefined) put('pan', patch.pan)
    if (patch.sendA !== undefined) put('sendA', patch.sendA)
    if (patch.sendB !== undefined) put('sendB', patch.sendB)
    if (patch.eq) {
      if (patch.eq[0]?.gain !== undefined) put('eqLow', patch.eq[0].gain)
      if (patch.eq[1]?.gain !== undefined) put('eqMid', patch.eq[1].gain)
      if (patch.eq[2]?.gain !== undefined) put('eqHigh', patch.eq[2].gain)
    }
    return wrote
  }

  // ---------- audio recording / import ----------

  private mic: MicRecorder | null = null
  private micStartBeat = 0
  micError: string | null = null
  countingIn = false
  private countInTimer: ReturnType<typeof setTimeout> | null = null
  private voiceRequestPending = false

  async recordVoice(): Promise<void> {
    if (this.recording || this.voiceRequestPending) return
    this.voiceRequestPending = true
    try {
      let target = this.track(this.armedTrackId ?? '')
      let choice: 'new' | 'existing' = 'existing'
      if (target?.kind !== 'audio') {
        target = this.project.tracks.find(t => t.kind === 'audio' && t.clips.length === 0)
        if (!target) {
          target = this.addTrack('audio')
          choice = 'new'
        }
      }
      track('record_voice', { track: choice })
      this.armTrack(target.id)
      await this.startMic()
      if (!this.mic?.recording) return
      // Permission is settled before the count-in; discard the preflight capture.
      this.mic.stop()
      this.mic = null
      if (!this.recording) this.toggleRecord()
    } finally {
      this.voiceRequestPending = false
    }
  }

  toggleRecord(): void {
    this.recording = !this.recording
    if (this.recording) {
      if (this.transport.playing) {
        if (this.track(this.armedTrackId ?? '')?.kind === 'audio') void this.startMic()
      } else if (settings.countInBars > 0) {
        this.startWithCountIn()
      } else {
        this.transport.start()
        if (this.track(this.armedTrackId ?? '')?.kind === 'audio') void this.startMic()
      }
    } else {
      if (this.countInTimer !== null) {
        clearTimeout(this.countInTimer)
        this.countInTimer = null
        this.countingIn = false
      }
      this.finishMic()
    }
    this.emit('transport')
  }

  // a bar or two of metronome before recording starts
  private startWithCountIn(): void {
    this.ensureAudio()
    const ctx = this.audioCtx()
    if (!ctx) return
    const beats = settings.countInBars * 4
    const spb = 60 / this.project.bpm
    const t0 = ctx.currentTime + 0.08
    for (let i = 0; i < beats; i++) this.click(t0 + i * spb, i % 4 === 0)
    this.countingIn = true
    this.countInTimer = setTimeout(() => {
      this.countInTimer = null
      this.countingIn = false
      if (this.recording) {
        // the user may have hit play themselves during the count-in
        if (!this.transport.playing) this.transport.start()
        if (this.track(this.armedTrackId ?? '')?.kind === 'audio') void this.startMic()
        this.emit('transport')
      }
    }, (beats * spb - 0.02) * 1000)
  }

  private async startMic(): Promise<void> {
    if (this.mic?.recording) return
    this.ensureAudio()
    const ctx = this.audioCtx()
    if (!ctx) return
    this.mic = new MicRecorder()
    this.micError = null
    try {
      await this.mic.start(ctx, settings.micProcessing)
      this.micStartBeat = this.transport.positionBeat()
    } catch {
      this.micError = t('Microphone unavailable or denied.')
      this.mic = null
      this.emit('transport')
    }
  }

  // turn whatever the mic captured into an audio clip on the armed track
  private finishMic(): void {
    let buffer = this.mic?.stop() ?? null
    this.mic = null
    if (!buffer || buffer.duration < 0.1) return
    const track = this.track(this.armedTrackId ?? '')
    if (!track || track.kind !== 'audio') return
    this.checkpoint('record audio')
    const start = Math.max(0, this.micStartBeat)
    // comping: if a take already covers the punch-in point, stack onto it; the take's
    // sample is padded with the punch-in offset so it sits at its real time — the
    // host clip plays every take from its own start. The offset is measured on the
    // tempo map, the way playback measures it, so tempo changes keep the take on grid
    const host = track.clips.find(c => c.audio && start >= c.start - 1e-6 && start < c.start + c.length)
    if (host) {
      const map = new TempoMap(this.project.bpm, this.project.tempoMap)
      const padSec = map.secAtBeat(start) - map.secAtBeat(host.start)
      try { buffer = padBuffer(buffer, padSec) } catch { /* keep the take, unpadded */ }
      const endSec = map.secAtBeat(host.start) + padSec + buffer.duration
      const coverBeats = map.beatAtSec(endSec) - host.start
      if (coverBeats > host.length) host.length = coverBeats
    }
    const n = Object.keys(this.project.samples).length + 1
    const id = newId()
    sampleStore.put(id, t('Recording {n}', { n }), buffer)
    this.project.samples[id] = { name: t('Recording {n}', { n }), duration: buffer.duration }
    const region = { sampleId: id, offsetSec: 0, gain: 1, warp: 'off' as const, origBpm: this.project.bpm, fadeIn: 0, fadeOut: 0 }
    if (host) {
      host.takes = host.takes ?? (host.audio ? [host.audio] : [])
      host.takes.push(region)
      host.activeTake = host.takes.length - 1
      host.audio = region
      this.selectClip(track.id, host.id)
    } else {
      const clip: Clip = {
        id: newId(),
        start,
        length: Math.max(0.25, buffer.duration * this.project.bpm / 60),
        notes: [],
        audio: region,
        takes: [region],
        activeTake: 0,
      }
      track.clips.push(clip)
      this.selectClip(track.id, clip.id)
    }
    this.lastNewAudioClip = { trackId: track.id, clipId: this.selectedClip!.clipId }
    this.emit('clips')
    // the Record-my-voice option: clean the fresh take (loads the model only
    // now, if it is not already in memory)
    if (settings.voiceCleanup) {
      const made = this.clip({ trackId: track.id, clipId: this.selectedClip!.clipId })
      if (made) void autoCleanRecording(this, made)
    }
  }

  // comping: switch which recorded take an audio clip plays
  setActiveTake(trackId: string, clipId: string, index: number): void {
    const clip = this.clip({ trackId, clipId })
    if (!clip?.takes || index < 0 || index >= clip.takes.length) return
    this.checkpoint('select take')
    clip.activeTake = index
    clip.audio = clip.takes[index]
    this.emit('clips')
  }

  // swipe-comp: set which take plays from `atBeat` onward (clip-relative beats)
  setCompPoint(trackId: string, clipId: string, atBeat: number, take: number): void {
    const clip = this.clip({ trackId, clipId })
    if (!clip?.takes || take < 0 || take >= clip.takes.length) return
    this.checkpoint('comp')
    const b = Math.max(0, Math.min(clip.length, atBeat))
    clip.comp = clip.comp ?? []
    const existing = clip.comp.find(p => Math.abs(p.atBeat - b) < 1e-4)
    if (existing) existing.take = take
    else clip.comp.push({ atBeat: b, take })
    clip.comp.sort((a, c) => a.atBeat - c.atBeat)
    this.emit('clips')
  }

  clearComp(trackId: string, clipId: string): void {
    const clip = this.clip({ trackId, clipId })
    if (!clip?.comp) return
    this.checkpoint('clear comp')
    delete clip.comp
    this.emit('clips')
  }

  removeTake(trackId: string, clipId: string, index: number): void {
    const clip = this.clip({ trackId, clipId })
    if (!clip?.takes || clip.takes.length <= 1 || index < 0 || index >= clip.takes.length) return
    this.checkpoint('delete take')
    clip.takes.splice(index, 1)
    clip.activeTake = Math.min(clip.activeTake ?? 0, clip.takes.length - 1)
    clip.audio = clip.takes[clip.activeTake]
    // fix up comp breakpoints: drop refs to the removed take, shift higher ones down
    if (clip.comp) {
      clip.comp = clip.comp.filter(p => p.take !== index).map(p => (p.take > index ? { ...p, take: p.take - 1 } : p))
      if (clip.comp.length === 0) delete clip.comp
    }
    this.emit('clips')
  }

  // decode any audio file into the sample store; callers register the project
  // metadata AFTER their checkpoint so undo snapshots stay clean
  async decodeAudioFile(file: File): Promise<{ id: string; buffer: AudioBuffer }> {
    this.ensureAudio()
    const ctx = this.audioCtx()
    if (!ctx) throw new Error('no audio context')
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer())
    const id = newId()
    sampleStore.put(id, file.name, buffer)
    return { id, buffer }
  }

  private registerSample(id: string, name: string, buffer: AudioBuffer): void {
    this.project.samples[id] = { name, duration: buffer.duration }
  }

  // load an uploaded file as the sampler's sample
  async loadSamplerFile(trackId: string, file: File): Promise<void> {
    const track = this.track(trackId)
    if (!track) return
    const { id, buffer } = await this.decodeAudioFile(file)
    this.checkpoint('load sample')
    this.registerSample(id, file.name, buffer)
    track.sampler.sampleId = id
    this.emit('tracks')
  }

  // load an uploaded file onto one pad (padIndex 0..15)
  async loadPadFile(trackId: string, padIndex: number, file: File): Promise<void> {
    const track = this.track(trackId)
    const pad = track?.pads.pads[padIndex]
    if (!pad) return
    const { id, buffer } = await this.decodeAudioFile(file)
    this.checkpoint('load pad')
    this.registerSample(id, file.name, buffer)
    pad.sampleId = id
    this.emit('tracks')
  }

  // shared by the file picker and lane drag-drop
  async importAudioFile(file: File, trackId: string, atBeat: number): Promise<Clip | null> {
    const track = this.track(trackId)
    if (!track) return null
    const { id, buffer } = await this.decodeAudioFile(file)
    this.checkpoint('import audio')
    this.registerSample(id, file.name, buffer)
    const spb = 60 / this.project.bpm
    const clip: Clip = {
      id: newId(),
      start: Math.max(0, atBeat),
      length: Math.max(0.25, buffer.duration / spb),
      notes: [],
      audio: { sampleId: id, offsetSec: 0, gain: 1, warp: 'off', origBpm: this.project.bpm, fadeIn: 0, fadeOut: 0 },
    }
    track.clips.push(clip)
    this.selectClip(trackId, clip.id)
    this.lastNewAudioClip = { trackId, clipId: clip.id }
    this.emit('clips')
    return clip
  }

  // Write a played note into a clip on the armed track, creating or extending
  // the clip as needed. Loop wraps can make end < start; floor the duration.
  private commitRecordedNote(pitch: number, startBeat: number, endBeat: number, vel: number): void {
    const track = this.track(this.armedTrackId ?? '')
    if (!track) return
    this.checkpoint('record take')
    let clip = track.clips.find(c => !c.audio && startBeat >= c.start && startBeat < c.start + c.length)
    if (!clip) {
      const at = Math.floor(startBeat / 4) * 4
      clip = { id: newId(), start: at, length: 4, notes: [] }
      track.clips.push(clip)
    }
    const rel = startBeat - clip.start
    const dur = Math.max(0.125, endBeat - startBeat)
    if (rel + dur > clip.length) clip.length = Math.ceil(rel + dur)
    clip.notes.push({ start: rel, dur, pitch, vel })
    trackOnce('first_note')
    this.emit('clips')
  }
}
