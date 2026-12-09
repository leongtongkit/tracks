import { tipPlaced } from './controls'
import { t } from '../../i18n/i18n'
import { call, chimeraModule, initChimera } from '../../vendor/chimera/chimera'
import type { CreatureDef, CreatureTelemetry, Gesture, Syllable, VoiceTelemetry } from '../../vendor/chimera/types'
import workletUrl from './live-worklet.ts?worker&url'
import { creatureKeyDown, creatureKeyUp, creatureGate, type CreatureInfo, type KeyContext } from './creature-keys'
import type { CreatureClip } from './creature-format'
import type { Clip, VoiceLang, VoicePatch } from '../project'
import { lyricSlots, lyricTexts, mayDifferUnderRules2, type SlotSource } from './lyrics'
import { assignSyllables, bodyMix, engineState, lyricNoteCount } from './plan'
import { AH, fastEnough, LiveLegato, LoadWatch, SyllableCursor } from './live-logic'
import { liveBenchmark, speechPreview, syllablesForWords, type SpeechPlan, type SpeechReply } from './renderer'
import { keyBend } from './speech'
import { micChain } from './mic-fx'
import type { BeatStep } from './beat-format'
import { ARTIC_SLOTS } from './voice-state'
import { FULL_ENGINE_RATE, LIGHT_ENGINE_RATE, liveEngine, setLiveEngine, setLiveBenchmarkMs, setLiveVoiceSlow, setVoiceStatus, voiceStatus } from './voice-clips'

// where the live keys are in a clip's words: a change of words, rules or reading language starts over
const cursorKey = (key: string, rules: 1 | 2, words: string, lang?: VoiceLang): string => key + '\0' + rules + '\0' + words + (lang ? '\0' + lang : '')

export type LiveTelemetry = { t: VoiceTelemetry; nPh: number; nOr: number; female: number; child: number }

export class LiveSinging {
  private readonly cursor = new SyllableCursor()
  private ready: Promise<AudioWorkletNode | null> | null = null
  private node: AudioWorkletNode | null = null
  private watch: LoadWatch | null = null
  private meter: AnalyserNode | null = null
  private readonly telemetryListeners = new Set<(m: LiveTelemetry) => void>()
  // a creature on this voice: what the worklet says it is, its latest telemetry, the last error, the keys held
  private creatureInfoValue: CreatureInfo | null = null
  private creatureTele: CreatureTelemetry | null = null
  private creatureErr: string | null = null
  private creatureHeld: number[] = []
  // the creature last sent to the worklet (null: none, or a human voice since)
  private creatureSent: string | null = null
  private creatureKeys: { id: string; call?: string } | null = null
  private fast: AnalyserNode | null = null
  private readonly creatureListeners = new Set<() => void>()
  private readonly words = new Map<string, { text: string; rules: 1 | 2; lang?: VoiceLang; value?: Syllable[]; pending: Promise<Syllable[]> }>()
  /** Called when the syllable the next live key sings changes (a key took one, or a chip moved it). */
  onCursor: (() => void) | null = null
  private serial = 0
  private readonly held = new Map<number, number>()
  private queue: Promise<void> | null = null
  private logic: LiveLegato | null = null
  private current: { key: string; syllables: Syllable[]; body: ReturnType<typeof bodyMix> } | null = null
  // Play and speech keys (the site's Play keys, the plugin's Speak): which way each held key went
  private readonly pressedAs = new Map<number, 'sung' | 'play' | 'speech' | 'beat' | 'creature'>()
  private playHeld: number[] = []
  // a beat clip: its keys hum the bass (the site's Beatbox bass keys), held in this order
  private humHeld: number[] = []
  private humVoice: VoicePatch | null = null
  private stateBeat = false // the state sent is the beatbox's ready mouth
  private mic: { input: AudioNode; output: AudioNode } | null = null
  private micOn = false
  private stateOn = false
  private statePlay = false // the state was sent for Play keys or Breathe (the voice's Whisper applies), not for speech
  // the site's Breathe: the breath stays on with no key down
  private hold = false
  private readonly breathListeners = new Set<(on: boolean) => void>()
  private readonly lineCursor = new Map<string, number>()
  private lines: { key: string; reply: Promise<SpeechReply> } | null = null
  constructor(private ctx: AudioContext, private input: AudioNode) {}

  /** A test hook (DawApp.simulateEngineLoad): the worklet busy-waits `ms` on every block, as a slow computer would. */
  simulateEngineLoad(ms: number): void {
    this.simulatedLoadMs = ms
    this.node?.port.postMessage({ type: 'simulateLoad', ms })
  }
  private simulatedLoadMs = 0

  onTelemetry(listener: (m: LiveTelemetry) => void): () => void {
    const first = this.telemetryListeners.size === 0
    this.telemetryListeners.add(listener)
    if (first) this.node?.port.postMessage({ type: 'telemetry', on: true })
    return () => {
      if (this.telemetryListeners.delete(listener) && this.telemetryListeners.size === 0) this.node?.port.postMessage({ type: 'telemetry', on: false })
    }
  }

  /** The site's analyserFast: fftSize 2048, no smoothing, off the live output (the creature panel's 2-second spectrogram). */
  fastAnalyser(): AnalyserNode | null {
    if (!this.node) return null
    if (!this.fast) {
      this.fast = this.ctx.createAnalyser()
      this.fast.fftSize = 2048
      this.fast.smoothingTimeConstant = 0
      this.node.connect(this.fast)
    }
    return this.fast
  }

  /** The creature the worklet holds: param keys, call ids, tubes and sources in the engine's order (null until set). */
  get creatureInfo(): CreatureInfo | null { return this.creatureInfoValue }
  /** The latest decoded telemetry (null before the first block or with no creature). */
  get creatureTelemetry(): CreatureTelemetry | null { return this.creatureTele }
  /** The last thing the creature path refused (an unknown creature or call id), for the panel to say. */
  get creatureError(): string | null { return this.creatureErr }
  /** Hear when the info, the error or the telemetry changes. */
  onCreature(listener: () => void): () => void {
    this.creatureListeners.add(listener)
    const off = this.onTelemetry(() => {}) // the worklet posts telemetry only while someone listens
    return () => { this.creatureListeners.delete(listener); off() }
  }
  private creatureChanged(): void { for (const l of this.creatureListeners) l() }

  private creatureDef(id: string): CreatureDef | undefined {
    return call<{ creatures: CreatureDef[] }>('catalog', {}).creatures?.find(c => c.id === id)
  }
  private creatureCtx(c: { id: string; call?: string }): KeyContext {
    const pp = this.creatureDef(c.id)?.params.find(p => p.role === 'pitch')
    return { ...(c.call ? { call: c.call } : {}), ...(pp ? { pitch: { key: pp.key, min: pp.min, max: pp.max } } : {}), hold: this.hold }
  }
  private send(msg: Record<string, unknown>): Promise<void> {
    const ready = this.prepare()
    return this.enqueue(async () => { (await ready)?.port.postMessage(msg) })
  }

  /** Put this clip's creature on the voice (a new engine; the keys' call and held keys start over when the creature changes). */
  setCreature(clip: CreatureClip): Promise<void> {
    if (this.creatureKeys?.id !== clip.id) this.creatureHeld = []
    this.creatureKeys = { id: clip.id, ...(clip.call ? { call: clip.call } : {}) }
    this.creatureSent = clip.id
    this.creatureErr = null
    return this.send({ type: 'creature', id: clip.id, params: clip.params }).then(() => this.send({ type: 'gate', level: this.creatureGateLevel() }))
  }
  /** Controls moved (by param key). */
  creatureParams(values: Record<string, number>): Promise<void> { return this.send({ type: 'cparams', values }) }
  /** Play a call by id (at Hz when given); an id the creature lacks plays nothing and sets creatureError. */
  playCall(callId: string, hz?: number): Promise<void> { return this.send({ type: 'call', id: callId, ...(hz ? { pitch: hz } : {}) }) }
  stopCall(): Promise<void> { return this.send({ type: 'stopCall' }) }
  /** The site's Breathe for a creature: the breath stays on with no key down. */
  breatheCreature(on: boolean): Promise<void> {
    this.setHold(on)
    return this.send({ type: 'gate', level: this.creatureGateLevel() })
  }
  private creatureGateLevel(): number { return creatureGate(this.creatureHeld, { call: this.creatureKeys?.call, hold: this.hold }) }

  /** A key on a creature track (the site's noteOn bestiary branch): with a key call it plays that call at the key's Hz, else it sets the pitch and opens the gate. */
  creatureKeyOn(midi: number, creature: CreatureClip): Promise<void> {
    // the first key on this creature puts it on the voice first, with the clip's controls (the messages keep their order)
    if (this.creatureSent !== creature.id) void this.setCreature(creature)
    this.creatureKeys = { id: creature.id, ...(creature.call ? { call: creature.call } : {}) }
    const r = creatureKeyDown(this.creatureHeld, midi, this.creatureCtx(this.creatureKeys))
    this.creatureHeld = r.held
    return this.creatureOut(r, creature)
  }
  creatureKeyOff(midi: number, creature: CreatureClip): Promise<void> {
    this.creatureKeys = { id: creature.id, ...(creature.call ? { call: creature.call } : {}) }
    const r = creatureKeyUp(this.creatureHeld, midi, this.creatureCtx(this.creatureKeys))
    this.creatureHeld = r.held
    return this.creatureOut(r, creature)
  }
  private creatureOut(r: ReturnType<typeof creatureKeyDown>, creature: CreatureClip): Promise<void> {
    const pp = this.creatureDef(creature.id)?.params.find(p => p.role === 'pitch')
    const out: Promise<void>[] = []
    if (r.playCall) out.push(this.playCall(r.playCall.id, r.playCall.hz))
    else if (r.pitchHz && pp) out.push(this.creatureParams({ [pp.key]: r.pitchHz }))
    out.push(this.send({ type: 'gate', level: r.gate }))
    return Promise.all(out).then(() => undefined)
  }

  analyser(): AnalyserNode | null {
    if (!this.node) return null
    if (!this.meter) {
      this.meter = this.ctx.createAnalyser()
      this.meter.fftSize = 4096
      this.meter.smoothingTimeConstant = 0.6
      this.node.connect(this.meter)
    }
    return this.meter
  }

  /** A key on a voice track: a Play clip holds the mouth shape at the key's pitch, a speech clip says its next line, any other clip sings. */
  press(pitch: number, velocity: number, clip: Clip | undefined, fallbackKey: string, voice: VoicePatch): void | Promise<void> {
    if (clip?.creature) { this.pressedAs.set(pitch, 'creature'); return this.creatureKeyOn(pitch, clip.creature) }
    // any other clip puts a human voice on the worklet, so the next creature key sets its creature again
    this.creatureSent = null
    if (clip?.beat) { this.pressedAs.set(pitch, 'beat'); return this.humOn(pitch, voice, clip.beat.mic) }
    if (this.node) this.route(this.node, false)
    if (clip?.play) { this.pressedAs.set(pitch, 'play'); return this.playOn(pitch, voice) }
    if (clip?.speech) { this.pressedAs.set(pitch, 'speech'); return this.sayLine(pitch, clip, voice) }
    this.pressedAs.set(pitch, 'sung')
    // a sung note builds a sung voice: the held breath stops with the Play voice
    if (this.stateOn) { this.stateOn = false; this.stateBeat = false; this.playHeld = []; this.humHeld = []; this.setHold(false) }
    return this.on(pitch, velocity, clip?.id ?? fallbackKey, clip?.lyrics ?? '', voice)
  }

  release(pitch: number): void {
    const as = this.pressedAs.get(pitch)
    this.pressedAs.delete(pitch)
    if (as === 'creature') { if (this.creatureKeys) void this.creatureKeyOff(pitch, { ...this.creatureKeys, params: {} } as CreatureClip) }
    else if (as === 'play') this.playOff(pitch)
    else if (as === 'beat') this.humOff(pitch)
    else if (as !== 'speech') this.off(pitch) // a spoken line is a one-shot: its key's release does nothing
  }

  private postState(node: AudioWorkletNode, voice: VoicePatch, play: boolean): void {
    this.creatureSent = null // a human voice replaces the creature
    const { source, artic } = engineState(voice, play)
    node.port.postMessage({ type: 'state', ...bodyMix(voice), source, artic, placed: tipPlaced(voice.play) })
    this.stateOn = true
    this.statePlay = play
    this.stateBeat = false
  }

  // the beatbox's ready mouth on the voice (the site's beatReady), or its hum: lips shut, the nose open
  private postBeat(node: AudioWorkletNode, voice: VoicePatch, hum: boolean): void {
    const { source, artic } = engineState(voice)
    const ready = call<Partial<Record<string, number>>>('beatReady', { body: bodyMix(voice) })
    const pose = ARTIC_SLOTS.map((k, i) => ready[k] ?? artic[i])
    if (hum) { pose[ARTIC_SLOTS.indexOf('lipAp')] = -0.25; pose[ARTIC_SLOTS.indexOf('velum')] = 0.9 }
    node.port.postMessage({ type: 'state', ...bodyMix(voice), source, artic: pose, placed: tipPlaced(voice.play) })
    this.stateOn = true
    this.statePlay = false
    this.stateBeat = true
  }

  // a beat clip with Mic FX on plays through the site's close-mic effect
  private route(node: AudioWorkletNode, mic: boolean): void {
    if (this.micOn === mic) return
    if (mic && !this.mic) { this.mic = micChain(this.ctx); this.mic.output.connect(this.input) }
    node.disconnect(this.micOn ? this.mic!.input : this.input)
    node.connect(mic ? this.mic!.input : this.input)
    this.micOn = mic
  }

  /** The voice's controls moved: a Play, speech or beat voice takes them at once (a held key keeps sounding). */
  update(voice: VoicePatch): void {
    if (this.stateOn && this.node) {
      if (this.stateBeat) this.postBeat(this.node, voice, this.humHeld.length > 0)
      else this.postState(this.node, voice, this.statePlay)
    } else this.logic?.setVibrato(voice.vibrato)
  }

  /** A beatbox pad: its sound as soon as the mouth can make it. */
  beatHit(step: BeatStep, voice: VoicePatch, mic: boolean): Promise<void> {
    const ready = this.prepare()
    return this.enqueue(async () => {
      const node = await ready
      if (!node) return
      if (!this.stateOn) { this.logic?.stop(); this.current = null }
      this.route(node, mic)
      if (!this.stateBeat) {
        this.postBeat(node, voice, false)
        this.setHold(false)
        node.port.postMessage({ type: 'gate', level: 0 })
      }
      node.port.postMessage({ type: 'beatHit', step })
    })
  }

  private humOn(pitch: number, voice: VoicePatch, mic: boolean): Promise<void> {
    const serial = ++this.serial
    this.held.set(pitch, serial)
    const ready = this.prepare()
    return this.enqueue(async () => {
      const node = await ready
      if (!node || this.held.get(pitch) !== serial) return
      if (!this.stateOn) { this.logic?.stop(); this.current = null }
      this.route(node, mic)
      this.setHold(false)
      if (!this.humHeld.length || !this.stateBeat) this.postBeat(node, voice, true)
      this.humVoice = voice
      this.humHeld = this.humHeld.filter(p => p !== pitch).concat(pitch)
      node.port.postMessage({ type: 'pitch', hz: 440 * 2 ** ((pitch - 69) / 12) })
      node.port.postMessage({ type: 'gate', level: 1 })
    })
  }

  private humOff(pitch: number): void {
    this.held.delete(pitch)
    const off = () => {
      if (!this.node || !this.stateBeat || !this.humHeld.includes(pitch)) return
      this.humHeld = this.humHeld.filter(p => p !== pitch)
      const last = this.humHeld[this.humHeld.length - 1]
      if (last !== undefined) { this.node.port.postMessage({ type: 'pitch', hz: 440 * 2 ** ((last - 69) / 12) }); return }
      // the last key up: the hum stops and the mouth goes back to ready
      this.node.port.postMessage({ type: 'gate', level: 0 })
      if (this.humVoice) this.postBeat(this.node, this.humVoice, false)
    }
    if (this.queue) void this.enqueue(off); else off()
  }

  /** Whether the breath is held (Breathe), and a way to hear when that changes. */
  get breathing(): boolean { return this.hold }
  onBreath(listener: (on: boolean) => void): () => void {
    this.breathListeners.add(listener)
    return () => this.breathListeners.delete(listener)
  }
  private setHold(on: boolean): void {
    if (this.hold === on) return
    this.hold = on
    for (const l of this.breathListeners) l(on)
  }
  private gateLevel(): number { return this.hold || this.playHeld.length ? 1 : 0 }

  /** The site's Breathe: the voice sounds with no key down, at its own pitch (or the last key's), until
   *  Breathe again; keys still set the pitch, and letting go of them leaves the breath on. */
  breathe(on: boolean, voice: VoicePatch): Promise<void> {
    this.setHold(on)
    const ready = on ? this.prepare() : null
    return this.enqueue(async () => {
      const node = on ? await ready : this.node
      if (!node || this.hold !== on) { if (on && !node) this.setHold(false); return }
      if (on) {
        if (!this.stateOn) { this.logic?.stop(); this.current = null }
        else if (!this.statePlay) node.port.postMessage({ type: 'stopSpeech' })
        this.route(node, false)
        this.postState(node, voice, true)
      }
      if (this.stateOn) node.port.postMessage({ type: 'gate', level: this.gateLevel() })
    })
  }

  private playOn(pitch: number, voice: VoicePatch): Promise<void> {
    const serial = ++this.serial
    this.held.set(pitch, serial)
    const ready = this.prepare()
    return this.enqueue(async () => {
      const node = await ready
      if (!node || this.held.get(pitch) !== serial) return
      if (!this.stateOn) { this.logic?.stop(); this.current = null }
      this.postState(node, voice, true)
      this.playHeld = this.playHeld.filter(p => p !== pitch).concat(pitch)
      node.port.postMessage({ type: 'pitch', hz: 440 * 2 ** ((pitch - 69) / 12) })
      node.port.postMessage({ type: 'gate', level: 1 })
    })
  }

  private playOff(pitch: number): void {
    this.held.delete(pitch)
    const off = () => {
      if (!this.node || !this.stateOn) return
      this.playHeld = this.playHeld.filter(p => p !== pitch)
      const last = this.playHeld[this.playHeld.length - 1]
      if (last !== undefined) this.node.port.postMessage({ type: 'pitch', hz: 440 * 2 ** ((last - 69) / 12) })
      this.node.port.postMessage({ type: 'gate', level: this.gateLevel() })
    }
    if (this.queue) void this.enqueue(off); else off()
  }

  /** The lines a speech clip's keys say, planned in the voice worker (kept while the words and the voice stay the same). */
  speechLines(clip: Clip, voice: VoicePatch): Promise<SpeechReply> {
    const speech = clip.speech!
    const { f0 } = engineState(voice)
    const ask = { text: speech.text, ...(speech.lang ? { lang: speech.lang } : {}), ...(speech.ipa ? { ipa: true as const } : {}), ...bodyMix(voice), rate: speech.rate, f0, from: 0 }
    const key = JSON.stringify(ask)
    if (this.lines?.key !== key) {
      const reply = speechPreview(ask)
      reply.catch(() => { if (this.lines?.reply === reply) this.lines = null })
      this.lines = { key, reply }
    }
    return this.lines.reply
  }

  /** The next key on this speech clip says this line (a line chip, or From the start). */
  seekLine(clipId: string, line: number): void {
    this.lineCursor.set(clipId, line)
  }

  private sayLine(pitch: number, clip: Clip, voice: VoicePatch): Promise<void> {
    const ready = Promise.all([this.prepare(), this.speechLines(clip, voice)])
    return this.enqueue(async () => {
      const [node, reply] = await ready
      if (!node || !reply.linePlans.length) return
      const n = reply.linePlans.length
      const at = Math.min(this.lineCursor.get(clip.id) ?? clip.speech?.from ?? 0, n - 1)
      this.lineCursor.set(clip.id, (at + 1) % n)
      this.say(node, reply.linePlans[at], voice, keyBend(pitch))
    })
  }

  private say(node: AudioWorkletNode, plan: SpeechPlan, voice: VoicePatch, bend: number): void {
    if (!this.stateOn) { this.logic?.stop(); this.current = null }
    this.route(node, false)
    this.postState(node, voice, false)
    this.playHeld = []
    this.setHold(false)
    node.port.postMessage({ type: 'gate', level: 0 })
    node.port.postMessage({ type: 'pitch', hz: engineState(voice).f0 * bend })
    const gestures = bend === 1 ? plan.gestures : plan.gestures.map(g => ('f0' in g.targets ? { ...g, targets: { ...g.targets, f0: (g.targets as Record<string, number>).f0 * bend } } : g))
    node.port.postMessage({ type: 'schedule', gestures, lead: 0.03, replace: true })
  }

  /** The speech panel's Say: this plan at the voice's own pitch, cutting whatever is being said. */
  sayPlan(plan: SpeechPlan, voice: VoicePatch): Promise<void> {
    const ready = this.prepare()
    return this.enqueue(async () => {
      const node = await ready
      if (node) this.say(node, plan, voice, 1)
    })
  }

  stopSpeech(): void {
    const stop = () => this.node?.port.postMessage({ type: 'stopSpeech' })
    if (this.queue) void this.enqueue(stop); else stop()
  }

  private prepare(): Promise<AudioWorkletNode | null> {
    return this.ready ??= (async () => {
      const loading = { state: 'loading' as const, message: t('Loading the singing voice…') }
      setVoiceStatus(loading)
      try {
        const elapsed = await liveBenchmark()
        setLiveBenchmarkMs(elapsed)
        if (!fastEnough(elapsed)) setLiveVoiceSlow()
        await Promise.all([initChimera(), this.ctx.audioWorklet.addModule(workletUrl)])
        const rate = Math.min(this.ctx.sampleRate, liveEngine().light ? LIGHT_ENGINE_RATE : FULL_ENGINE_RATE)
        const node = new AudioWorkletNode(this.ctx, 'live-voice', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { module: chimeraModule(), rate } })
        this.watch = new LoadWatch(rate)
        if (liveEngine().light) this.watch.rebuilt(rate, performance.now())
        else this.watch.built(performance.now())
        node.connect(this.input)
        this.node = node
        if (this.simulatedLoadMs) node.port.postMessage({ type: 'simulateLoad', ms: this.simulatedLoadMs })
        node.port.onmessage = (e: MessageEvent<LiveTelemetry & { type: string }>) => {
          const d = e.data as unknown as { type: string; t?: CreatureTelemetry; info?: CreatureInfo; message?: string; load?: number; rate?: number; idle?: boolean }
          if (d.type === 'load') {
            const load = d.load!, rate = d.rate!
            setLiveEngine({ running: !d.idle, load, rate })
            if (this.watch!.reading(load, performance.now()) === 'lighter') node.port.postMessage({ type: 'rate', rate: LIGHT_ENGINE_RATE })
            setLiveEngine({ overloaded: this.watch!.overloaded })
          } else if (d.type === 'rebuilt') {
            this.watch!.rebuilt(d.rate!, performance.now())
            this.logic?.rebuilt() // the new engine starts empty: a sung note still held sounds on there
            setLiveEngine({ light: true, rate: d.rate! })
            console.warn(`audio: this device can't keep up at ${FULL_ENGINE_RATE} Hz (engine load ${Math.round(this.watch!.load * 100)} %): running at ${d.rate} Hz`)
          } else if (d.type === 'rateFailed') {
            this.watch!.rebuildFailed()
            this.logic?.rebuilt() // built again at the full rate
            console.error("audio: couldn't rebuild at the lighter rate:", d.message)
          } else if (d.type === 'ctelemetry') { this.creatureTele = d.t!; this.creatureChanged() }
          else if (d.type === 'creatureInfo') { this.creatureInfoValue = d.info!; this.creatureChanged() }
          else if (d.type === 'creatureError') { this.creatureErr = d.message!; this.creatureChanged() }
          if (e.data.type === 'telemetry') for (const listener of this.telemetryListeners) listener(e.data)
        }
        if (this.telemetryListeners.size) node.port.postMessage({ type: 'telemetry', on: true })
        return node
      } finally {
        if (voiceStatus() === loading) setVoiceStatus({ state: 'ready', message: '' })
      }
    })()
  }

  refreshWords(key: string, text: string, rules: 1 | 2 = 1, lang?: VoiceLang): Promise<Syllable[]> {
    const current = this.words.get(key)
    if (current?.text === text && current.rules === rules && current.lang === lang) return current.pending
    const entry: { text: string; rules: 1 | 2; lang?: VoiceLang; value?: Syllable[]; pending: Promise<Syllable[]> } = {
      text, rules, lang,
      pending: (rules === 2 && mayDifferUnderRules2(text) ? (async () => {
        const texts = lyricTexts(text)
        const results = await Promise.all(texts.map(t => syllablesForWords(t, lang)))
        const lookup = new Map(texts.map((t, i) => [t, results[i]]))
        const slots = lyricSlots(text, t => lookup.get(t) ?? [], rules)
        const fallback = results.flat()[0]
        return fallback ? assignSyllables([{ notes: lyricNoteCount(text, t => lookup.get(t) ?? [], rules), slots }], fallback)[0].flatMap(n => n.syllables) : []
      })() : syllablesForWords(text, lang)).then(value => { entry.value = value; return value }).catch(error => {
        if (this.words.get(key) === entry) this.words.delete(key)
        throw error
      }),
    }
    this.words.set(key, entry)
    return entry.pending
  }

  /** From the start: the next live key sings this clip's first syllable. */
  seekStart(key: string, words: string, rules: 1 | 2, lang?: VoiceLang): void {
    this.cursor.seek(cursorKey(key, rules, words, lang), 0)
    this.onCursor?.()
  }

  /** The syllable the next live key on this clip sings, counted as seekWord counts them: the word and
   *  syllable of the clip's words, and how many held notes ("~") after it. Null when there are no words. */
  nextSyllable(key: string, words: string, rules: 1 | 2, lang?: VoiceLang): { word: number; index: number; holds: number } | null {
    const entry = this.words.get(key)
    const value = entry?.text === words && entry.rules === rules && entry.lang === lang ? entry.value : undefined
    // words not read yet: no key has sung them, so the next key sings the first syllable
    if (!value) return words.trim() ? { word: 0, index: 0, holds: 0 } : null
    if (!value.length) return null
    const at = this.cursor.at(cursorKey(key, rules, words, lang), value.length)
    let word = 0, index = 0, found: { word: number; index: number; holds: number } | null = null
    for (let i = 0; i <= at; i++) {
      if (value[i].melisma) { if (found) found.holds++; continue }
      found = { word, index, holds: 0 }
      if (value[i].wordEnd) { word++; index = 0 } else index++
    }
    return found
  }

  seekWord(key: string, words: string, rules: 1 | 2, source: { clipId: string; src: SlotSource } | null | undefined, label: string, lang?: VoiceLang): void {
    const entry = this.words.get(key)
    if (source?.clipId !== key || source.src.kind !== 'syllable' || entry?.text !== words || entry.rules !== rules || entry.lang !== lang || !entry.value || label.startsWith('~')) return
    let word = 0, index = 0
    for (let i = 0; i < entry.value.length; i++) {
      const syllable = entry.value[i]
      if (syllable.melisma) continue
      if (word === source.src.word && index === source.src.index) {
        if (syllable.text === label.split(/\s+/)[0]) { this.cursor.seek(cursorKey(key, rules, words, lang), i); this.onCursor?.() }
        return
      }
      if (syllable.wordEnd) { word++; index = 0 } else index++
    }
  }

  on(pitch: number, velocity: number, key: string, words: string, voice: VoicePatch): void | Promise<void> {
    const serial = ++this.serial
    this.held.set(pitch, serial)
    const entry = this.words.get(key)
    if (!this.queue && this.node && entry?.text === words && entry.rules === (voice.lyricRules ?? 1) && entry.lang === voice.lang && entry.value) {
      this.postOn(this.node, pitch, velocity, key, words, voice, entry.value)
      return
    }
    const ready = Promise.all([this.prepare(), this.refreshWords(key, words, voice.lyricRules ?? 1, voice.lang)])
    return this.enqueue(async () => {
      const [node, syllables] = await ready
      if (node && this.held.get(pitch) === serial) this.postOn(node, pitch, velocity, key, words, voice, syllables)
    })
  }

  private enqueue(action: () => void | Promise<void>): Promise<void> {
    const pending = (this.queue ?? Promise.resolve()).then(action).catch(e => { console.error('Live singing could not start', e) })
    this.queue = pending
    void pending.then(() => { if (this.queue === pending) this.queue = null })
    return pending
  }

  private postOn(node: AudioWorkletNode, pitch: number, velocity: number, key: string, words: string, voice: VoicePatch, syllables: Syllable[]): void {
    this.logic ??= new LiveLegato(msg => node.port.postMessage(msg), {
      noteOn: (syl, midi, options) => call<Gesture[]>('planNoteOn', { syl, midi, options }),
      melisma: (midi, options) => call<Gesture[]>('planMelisma', { midi, options }),
      noteOff: (syl, midi, body) => call<Gesture[]>('planNoteOff', { syl, midi, body }),
    }, call<{ exhaleLabel: string }>('catalog', {}).exhaleLabel)
    const at = cursorKey(key, voice.lyricRules ?? 1, words, voice.lang)
    // no words: the key sings "ah", as on the site (a tune or a clip with no words still sings "la")
    const item = this.cursor.take(at, syllables, AH)
    this.onCursor?.()
    const body = bodyMix(voice)
    this.current = { key: at, syllables: item.syllables, body }
    this.logic.press(pitch, velocity, item.syllables, item.index, body, voice.vibrato, { type: 'voice', pitch, ...body, breathiness: voice.breathiness, vibratoRate: voice.vibratoRate, epilarynx: voice.epilarynx, brightness: voice.brightness, ...sungPlay(voice) }, AH)
  }
  off(pitch: number): void {
    this.held.delete(pitch)
    const release = () => {
      if (this.current) this.logic?.release(pitch, !!this.cursor.peek(this.current.key, this.current.syllables)?.melisma, this.current.body)
    }
    if (this.queue) void this.enqueue(release); else release()
  }
  stop(): void {
    this.held.clear()
    this.pressedAs.clear()
    this.setHold(false)
    const stop = () => {
      this.logic?.stop(); this.current = null
      if (this.stateOn) { this.playHeld = []; this.humHeld = []; this.node?.port.postMessage({ type: 'gate', level: 0 }); this.node?.port.postMessage({ type: 'stopSpeech' }) }
    }
    if (this.queue) void this.enqueue(stop); else stop()
  }
}

/** The Play controls a sung live voice takes (as a sung render: all but the pitch). */
function sungPlay(voice: VoicePatch): { play?: { source?: Record<string, number>; artic?: Record<string, number> } } {
  const { f0: _pitch, ...source } = voice.play?.source ?? {}
  const play = { ...(Object.keys(source).length ? { source } : {}), ...(voice.play?.artic ? { artic: voice.play.artic } : {}) }
  return Object.keys(play).length ? { play } : {}
}
