import { tipPlaced } from './controls'
import { t } from '../../i18n/i18n'
import { call, chimeraModule, initChimera } from '../../vendor/chimera/chimera'
import type { Gesture, Syllable, VoiceTelemetry } from '../../vendor/chimera/types'
import workletUrl from './live-worklet.ts?worker&url'
import type { Clip, VoiceLang, VoicePatch } from '../project'
import { lyricSlots, lyricTexts, mayDifferUnderRules2, type SlotSource } from './lyrics'
import { assignSyllables, bodyMix, engineState, lyricNoteCount } from './plan'
import { fastEnough, LiveLegato, SyllableCursor } from './live-logic'
import { liveBenchmark, speechPreview, syllablesForWords, type SpeechPlan, type SpeechReply } from './renderer'
import { keyBend } from './speech'
import { micChain } from './mic-fx'
import type { BeatStep } from './beat-format'
import { ARTIC_SLOTS } from './voice-state'
import { setLiveBenchmarkMs, setLiveVoiceSlow, setVoiceStatus, voiceStatus } from './voice-clips'

// where the live keys are in a clip's words: a change of words, rules or reading language starts over
const cursorKey = (key: string, rules: 1 | 2, words: string, lang?: VoiceLang): string => key + '\0' + rules + '\0' + words + (lang ? '\0' + lang : '')

export type LiveTelemetry = { t: VoiceTelemetry; nPh: number; nOr: number; female: number; child: number }

export class LiveSinging {
  private readonly cursor = new SyllableCursor()
  private ready: Promise<AudioWorkletNode | null> | null = null
  private node: AudioWorkletNode | null = null
  private meter: AnalyserNode | null = null
  private readonly telemetryListeners = new Set<(m: LiveTelemetry) => void>()
  private readonly words = new Map<string, { text: string; rules: 1 | 2; lang?: VoiceLang; value?: Syllable[]; pending: Promise<Syllable[]> }>()
  private la: Syllable[] | null = null
  private laPending: Promise<Syllable[]> | null = null
  private serial = 0
  private readonly held = new Map<number, number>()
  private queue: Promise<void> | null = null
  private logic: LiveLegato | null = null
  private current: { key: string; syllables: Syllable[]; body: ReturnType<typeof bodyMix> } | null = null
  // Play and speech keys (the site's Play keys, the plugin's Speak): which way each held key went
  private readonly pressedAs = new Map<number, 'sung' | 'play' | 'speech' | 'beat'>()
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

  onTelemetry(listener: (m: LiveTelemetry) => void): () => void {
    const first = this.telemetryListeners.size === 0
    this.telemetryListeners.add(listener)
    if (first) this.node?.port.postMessage({ type: 'telemetry', on: true })
    return () => {
      if (this.telemetryListeners.delete(listener) && this.telemetryListeners.size === 0) this.node?.port.postMessage({ type: 'telemetry', on: false })
    }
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
    if (as === 'play') this.playOff(pitch)
    else if (as === 'beat') this.humOff(pitch)
    else if (as !== 'speech') this.off(pitch) // a spoken line is a one-shot: its key's release does nothing
  }

  private postState(node: AudioWorkletNode, voice: VoicePatch, play: boolean): void {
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
    }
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
        const node = new AudioWorkletNode(this.ctx, 'live-voice', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { module: chimeraModule() } })
        node.connect(this.input)
        this.node = node
        node.port.onmessage = (e: MessageEvent<LiveTelemetry & { type: string }>) => {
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
  }

  seekWord(key: string, words: string, rules: 1 | 2, source: { clipId: string; src: SlotSource } | null | undefined, label: string, lang?: VoiceLang): void {
    const entry = this.words.get(key)
    if (source?.clipId !== key || source.src.kind !== 'syllable' || entry?.text !== words || entry.rules !== rules || entry.lang !== lang || !entry.value || label.startsWith('~')) return
    let word = 0, index = 0
    for (let i = 0; i < entry.value.length; i++) {
      const syllable = entry.value[i]
      if (syllable.melisma) continue
      if (word === source.src.word && index === source.src.index) {
        if (syllable.text === label.split(/\s+/)[0]) this.cursor.seek(cursorKey(key, rules, words, lang), i)
        return
      }
      if (syllable.wordEnd) { word++; index = 0 } else index++
    }
  }

  on(pitch: number, velocity: number, key: string, words: string, voice: VoicePatch): void | Promise<void> {
    const serial = ++this.serial
    this.held.set(pitch, serial)
    const entry = this.words.get(key)
    if (!this.queue && this.node && entry?.text === words && entry.rules === (voice.lyricRules ?? 1) && entry.lang === voice.lang && entry.value && this.la) {
      this.postOn(this.node, pitch, velocity, key, words, voice, entry.value, this.la)
      return
    }
    const la = this.laPending ??= syllablesForWords('la').then(value => { this.la = value; return value }).catch(error => {
      this.laPending = null
      throw error
    })
    const ready = Promise.all([this.prepare(), this.refreshWords(key, words, voice.lyricRules ?? 1, voice.lang), la])
    return this.enqueue(async () => {
      const [node, syllables, fallback] = await ready
      if (node && this.held.get(pitch) === serial) this.postOn(node, pitch, velocity, key, words, voice, syllables, fallback)
    })
  }

  private enqueue(action: () => void | Promise<void>): Promise<void> {
    const pending = (this.queue ?? Promise.resolve()).then(action).catch(e => { console.error('Live singing could not start', e) })
    this.queue = pending
    void pending.then(() => { if (this.queue === pending) this.queue = null })
    return pending
  }

  private postOn(node: AudioWorkletNode, pitch: number, velocity: number, key: string, words: string, voice: VoicePatch, syllables: Syllable[], la: Syllable[]): void {
    this.logic ??= new LiveLegato(msg => node.port.postMessage(msg), {
      noteOn: (syl, midi, options) => call<Gesture[]>('planNoteOn', { syl, midi, options }),
      melisma: (midi, options) => call<Gesture[]>('planMelisma', { midi, options }),
      noteOff: (syl, midi, body) => call<Gesture[]>('planNoteOff', { syl, midi, body }),
    }, call<{ exhaleLabel: string }>('catalog', {}).exhaleLabel)
    const at = cursorKey(key, voice.lyricRules ?? 1, words, voice.lang)
    const item = this.cursor.take(at, syllables, la[0])
    const body = bodyMix(voice)
    this.current = { key: at, syllables: item.syllables, body }
    this.logic.press(pitch, velocity, item.syllables, item.index, body, voice.vibrato, { type: 'voice', pitch, ...body, breathiness: voice.breathiness, vibratoRate: voice.vibratoRate, epilarynx: voice.epilarynx, brightness: voice.brightness, ...sungPlay(voice) }, la[0])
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
