import { Resampler } from './resample'
import { articFlag, tipPlaced } from './controls'
import { decodeTelemetry, telemetryLength, TELE_HEADER, TELE_LABELS } from './telemetry'
import { fromUtf8, utf8, writeGestures, writeSteps } from '../../vendor/chimera/wire'
import type { Gesture } from '../../vendor/chimera/types'
import { callIndex, creatureTelemetryLength, decodeCreatureTelemetry, type CreatureInfo } from './creature-keys'

declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown) }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void
type Fn = (...args: number[]) => number
interface Exports { memory: WebAssembly.Memory; engine_new: Fn; engine_free: Fn; engine_set_body: Fn; engine_values: Fn; engine_set_source: Fn; engine_set_artic: Fn; engine_set_sung_vibrato: Fn; engine_records: Fn; engine_schedule: Fn; engine_release: Fn; engine_render: Fn; engine_set_gate: Fn; engine_stop_speech: Fn; engine_telemetry: Fn; engine_tele_labels: Fn; engine_beat_hit: Fn; engine_set_creature: Fn; engine_creature_param: Fn; engine_play_call: Fn; engine_stop_call: Fn; engine_creature_telemetry: Fn; chimera_alloc: Fn; chimera_free: Fn; chimera_result_ptr: Fn; chimera_result_len: Fn }
// a sung voice follows `Settings`; a Play or speech voice holds a whole `State`, as the site's engine does
interface Voice { rate: number; resampler?: Resampler; scratch?: Float32Array; h: number; gain: number; releasing: boolean; state?: State; creature?: CreatureInfo }
type Play = { source?: Record<string, number>; artic?: Record<string, number> }
type Settings = { pitch: number; female: number; child: number; breathiness: number; vibratoRate?: number; epilarynx?: number; brightness?: number; play?: Play }
type State = { female: number; child: number; source: number[]; artic: number[]; placed: boolean }
const SOURCE_SLOTS = ['f0', 'glide', 'pressure', 'breathiness', 'tension', 'fry', 'roughness', 'vibratoDepth', 'vibratoRate', 'drift', 'voiced', 'brightness']
const ARTIC_SLOTS = ['jaw', 'tbX', 'tbY', 'ttX', 'ttY', 'ttCurl', 'root', 'lipAp', 'lipProt', 'lipWidth', 'labiodental', 'velum', 'larynx', 'epilarynx', 'ventricular', 'lateral', 'dorsum']
class LiveVoice extends AudioWorkletProcessor {
  private e: Exports
  private voice: Voice | null = null
  private fading: Voice[] = []
  private settings: Settings | null = null
  private telemetryOn = false
  private telemetryBlocks = 0
  private restFrames = -1
  private rate: number
  private load = 0
  private loadBlocks = 0
  private wasRunning = false
  private simulatedLoadMs = 0
  private creatureSettings: { id: string; params: Record<string, number> } | null = null
  // a Play, speech, beat or creature voice: its gate, and on a state voice the keys' pitch (NaN: the state's own),
  // which a rebuild at another rate carries to the new engine
  private gate = 0
  private keyHz = NaN
  constructor(options: { processorOptions: { module: WebAssembly.Module; rate: number } }) {
    super()
    this.rate = options.processorOptions.rate
    this.e = new WebAssembly.Instance(options.processorOptions.module, {}).exports as unknown as Exports
    this.port.onmessage = e => {
      const m = e.data
      if (m.type === 'simulateLoad') { this.simulatedLoadMs = m.ms; return }
      if (m.type === 'rate') {
        const state = this.voice?.state, creature = this.voice?.creature ? this.creatureSettings : null
        const sung = !!this.voice && !state && !creature
        const rest = this.restFrames // a voice winding down after its last note still stops on time
        const before = this.rate
        const gate = this.gate, hz = this.keyHz // a key or Breathe held through the switch sounds on
        const rebuild = (rate: number): void => {
          this.rate = rate
          this.fade()
          if (state) { this.createState(state); if (!Number.isNaN(hz)) this.setPitch(hz); this.setGate(gate) }
          else if (creature) { this.setCreature(creature.id, creature.params); this.setGate(gate) }
          else if (sung) { this.create(); this.restFrames = rest }
        }
        try {
          rebuild(m.rate)
          this.port.postMessage({ type: 'rebuilt', rate: this.rate })
        } catch (err) {
          // as the site: the full-rate voice goes on (and says it can't keep up)
          try { rebuild(before) } catch { this.rate = before }
          this.port.postMessage({ type: 'rateFailed', message: String(err) })
        }
        return
      }
      if (m.type === 'telemetry') { this.telemetryOn = m.on; return }
      if (m.type === 'voice') {
        // the sung gestures carry each note's pitch and breath: a running engine only follows changes to the voice itself
        const before = this.settings
        const changed = !before || (['female', 'child', 'breathiness', 'vibratoRate', 'epilarynx', 'brightness'] as const).some(k => before[k] !== m[k])
        // other Play controls start a fresh voice, so it holds exactly what a render of the clip holds
        if (this.voice?.state || this.voice?.creature || (before && JSON.stringify(before.play) !== JSON.stringify(m.play))) this.fade()
        this.settings = m
        if (!this.voice) this.create()
        else if (changed) this.apply(this.voice.h, m)
        return
      }
      if (m.type === 'state') {
        // a new body builds a new voice; otherwise the running one takes the new values and glides to them
        const s = m as State & { type: 'state' }
        const v = this.voice
        if (v?.state && v.state.female === s.female && v.state.child === s.child) {
          this.setState(v.h, s, v.state)
          v.state = s
        } else {
          this.fade()
          this.settings = null
          this.createState(s)
        }
        return
      }
      if (m.type === 'sungVibrato') { if (this.voice && !this.voice.state && !this.voice.creature) this.e.engine_set_sung_vibrato(this.voice.h, m.cents); return }
      if (m.type === 'gate') { this.setGate(m.level); return }
      if (m.type === 'creature') { this.setCreature(m.id, m.params ?? {}); return }
      if (m.type === 'cparams') {
        const c = this.voice?.creature
        if (!c) return
        if (this.creatureSettings) Object.assign(this.creatureSettings.params, m.values)
        for (const [k, v] of Object.entries(m.values as Record<string, number>)) {
          const i = c.params.indexOf(k)
          if (i >= 0) this.e.engine_creature_param(this.voice!.h, i, v)
        }
        return
      }
      if (m.type === 'call') {
        // an id the creature does not have plays nothing; the panel is told (the site ignores it silently)
        const c = this.voice?.creature
        const i = callIndex(c ?? null, m.id)
        if (!c || i < 0) { this.port.postMessage({ type: 'creatureError', message: c ? `${c.id} has no call "${m.id}"` : `no creature is set, so "${m.id}" cannot play` }); return }
        this.e.engine_play_call(this.voice!.h, i, m.pitch ?? NaN, m.amp ?? NaN)
        return
      }
      if (m.type === 'stopCall') { if (this.voice?.creature) this.e.engine_stop_call(this.voice.h); return }
      if (m.type === 'beatHit') {
        // a beatbox pad: the sound as soon as the mouth can make it, from the state the voice holds
        if (!this.voice?.state) return
        writeSteps(this.e.memory.buffer, this.e.engine_records(this.voice.h), [m.step])
        this.e.engine_beat_hit(this.voice.h)
        return
      }
      if (m.type === 'pitch') { this.setPitch(m.hz); return }
      if (m.type === 'schedule') {
        this.restFrames = -1
        if (!this.voice) this.create()
        if (!this.voice) return
        const h = this.voice.h
        for (let i = 0; i < m.gestures.length; i += 4000) {
          const n = writeGestures(this.e.memory.buffer, this.e.engine_records(h), (m.gestures as Gesture[]).slice(i, i + 4000), 4000)
          this.e.engine_schedule(h, n, m.lead ?? 0.006, m.replace && i === 0 ? 1 : 0)
        }
      } else if (m.type === 'release') { if (this.voice) this.e.engine_release(this.voice.h, m.tag) }
      else if (m.type === 'stopSpeech') { if (this.voice?.state) this.e.engine_stop_speech(this.voice.h) }
      else if (m.type === 'rest') this.restFrames = Math.ceil(sampleRate * 2)
      else if (m.type === 'off') this.fade()
    }
  }
  private setGate(level: number): void {
    if (!this.voice?.state && !this.voice?.creature) return
    this.gate = level
    this.e.engine_set_gate(this.voice.h, level)
  }
  private setPitch(hz: number): void {
    if (!this.voice?.state) return
    this.keyHz = hz
    const values = new Float64Array(this.e.memory.buffer, this.e.engine_values(this.voice.h), 32).fill(NaN)
    values[0] = hz
    this.e.engine_set_source(this.voice.h)
  }
  private makeVoice(h: number, gain: number): Voice {
    return { h, gain, releasing: false, rate: this.rate, ...(this.rate === sampleRate ? {} : { resampler: new Resampler(this.rate, sampleRate), scratch: new Float32Array(128) }) }
  }
  private createState(s: State): void {
    const h = this.e.engine_new(this.rate)
    this.e.engine_set_body(h, s.female, s.child)
    this.setState(h, s)
    this.e.engine_set_gate(h, 0)
    this.gate = 0; this.keyHz = NaN
    this.voice = { ...this.makeVoice(h, 1), state: s }
  }
  /** A creature on a fresh engine (the site's engine_set_creature through the JSON area); the old voice fades. */
  private setCreature(id: string, params: Record<string, number>): void {
    const h = this.e.engine_new(this.rate)
    try {
      const bytes = utf8(JSON.stringify({ id, params })) // no TextEncoder on the audio thread
      const p = this.e.chimera_alloc(bytes.length)
      new Uint8Array(this.e.memory.buffer, p, bytes.length).set(bytes)
      const status = this.e.engine_set_creature(h, p, bytes.length)
      this.e.chimera_free(p, bytes.length)
      const v = JSON.parse(fromUtf8(new Uint8Array(this.e.memory.buffer, this.e.chimera_result_ptr(), this.e.chimera_result_len())))
      if (status !== 0) throw new Error(v.error)
      this.e.engine_set_gate(h, 0)
      this.fade()
      this.settings = null
      const creature = v as CreatureInfo
      this.creatureSettings = { id, params: { ...params } }
      this.gate = 0
      this.voice = { ...this.makeVoice(h, 1), creature }
      this.port.postMessage({ type: 'creatureInfo', info: creature })
    } catch (err) {
      this.e.engine_free(h)
      this.port.postMessage({ type: 'creatureError', message: String((err as Error).message ?? err) })
    }
  }
  private apply(h: number, s: Settings, fresh = false): void {
    this.e.engine_set_body(h, s.female, s.child)
    const values = new Float64Array(this.e.memory.buffer, this.e.engine_values(h), 32).fill(NaN)
    if (fresh) { values[0] = 440 * 2 ** ((s.pitch - 69) / 12); values[2] = 9; values[4] = 0.55; values[10] = 1 }
    values[3] = s.breathiness
    if (!fresh || (s.vibratoRate !== undefined && s.vibratoRate !== 6)) values[8] = s.vibratoRate ?? 6
    if (!fresh || (s.brightness !== undefined && s.brightness !== 0.25)) values[11] = s.brightness ?? 0.25
    this.e.engine_set_source(h)
    if (fresh) for (const [key, value] of Object.entries(s.play?.source ?? {})) if (key !== 'f0') values[SOURCE_SLOTS.indexOf(key)] = value
    this.e.engine_set_source(h)
    const artic: Record<string, number> = fresh ? { ...s.play?.artic } : {}
    if (!fresh || (s.epilarynx !== undefined && s.epilarynx !== 0)) artic.epilarynx = s.epilarynx ?? 0
    if (Object.keys(artic).length) {
      values.fill(NaN)
      for (const [key, value] of Object.entries(artic)) values[ARTIC_SLOTS.indexOf(key)] = value
      this.e.engine_set_artic(h, fresh && tipPlaced(s.play) ? 0 : 2)
    }
  }
  /** The whole state, or only what differs from `before` (a control moved while a key is down). */
  private setState(h: number, s: State, before?: State): void {
    const values = new Float64Array(this.e.memory.buffer, this.e.engine_values(h), 32).fill(NaN)
    s.source.forEach((v, i) => { if (!before || before.source[i] !== v) values[i] = v })
    if (before) values[0] = NaN // the keys own the pitch
    this.e.engine_set_source(h)
    values.fill(NaN)
    s.artic.forEach((v, i) => { if (!before || before.artic[i] !== v) values[i] = v })
    this.e.engine_set_artic(h, articFlag(s.placed, before?.placed))
  }
  private create(): void {
    if (!this.settings) return
    const h = this.e.engine_new(this.rate)
    this.apply(h, this.settings, true)
    this.e.engine_render(h, Math.ceil(this.rate * 0.012))
    this.voice = this.makeVoice(h, 0)
  }
  private fade(): void {
    this.restFrames = -1
    if (this.voice) { this.voice.releasing = true; this.fading.push(this.voice); this.voice = null }
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0][0]
    if (this.restFrames >= 0) { this.restFrames -= out.length; if (this.restFrames <= 0) this.fade() }
    const voices = this.voice ? [...this.fading, this.voice] : this.fading
    const start = Date.now()
    if (this.simulatedLoadMs > 0 && voices.length) while (Date.now() - start < this.simulatedLoadMs) { /* a slow computer, for the tests */ }
    for (const voice of voices) {
      let samples: Float32Array
      if (voice.resampler) { // an engine at its own rate (the lighter 32 kHz), brought to the studio's
        const count = voice.resampler.need(out.length)
        if (voice.scratch!.length < out.length) voice.scratch = new Float32Array(out.length)
        voice.resampler.run(new Float32Array(this.e.memory.buffer, this.e.engine_render(voice.h, count), count), voice.scratch!, out.length)
        samples = voice.scratch!
      } else samples = new Float32Array(this.e.memory.buffer, this.e.engine_render(voice.h, out.length), out.length)
      for (let i = 0; i < out.length; i++) {
        if (voice.releasing) voice.gain = Math.max(0, voice.gain - 1 / (sampleRate * 0.08))
        else voice.gain = Math.min(1, voice.gain + 1 / (sampleRate * 0.005))
        out[i] += samples[i] * voice.gain
      }
      if (voice.releasing && voice.gain <= 0) { this.e.engine_free(voice.h); this.fading = this.fading.filter(v => v !== voice) }
    }
    if (voices.length) {
      this.load += 0.05 * ((Date.now() - start) / (out.length / sampleRate * 1000) - this.load)
      this.wasRunning = true
      if (!this.voice && !this.fading.length) {
        this.port.postMessage({ type: 'load', load: this.load, rate: this.rate, idle: true })
        this.wasRunning = false; this.loadBlocks = 0
      } else if (++this.loadBlocks >= 6) {
        this.loadBlocks = 0
        this.port.postMessage({ type: 'load', load: this.load, rate: this.rate })
      }
    } else if (this.wasRunning) {
      this.port.postMessage({ type: 'load', load: this.load, rate: this.rate, idle: true })
      this.wasRunning = false; this.loadBlocks = 0
    }
    if (this.telemetryOn && this.voice?.creature && ++this.telemetryBlocks >= 6) {
      this.telemetryBlocks = 0
      try {
        const c = this.voice.creature
        const block = new Float64Array(this.e.memory.buffer, this.e.engine_creature_telemetry(this.voice.h), creatureTelemetryLength(c))
        this.port.postMessage({ type: 'ctelemetry', t: decodeCreatureTelemetry(block, c) })
      } catch { this.telemetryOn = false }
    } else if (this.telemetryOn && this.voice && !this.voice.creature && ++this.telemetryBlocks >= 6) {
      this.telemetryBlocks = 0
      try {
        const h = this.voice.h
        const p = this.e.engine_telemetry(h)
        const memory = this.e.memory.buffer
        const block = new Float64Array(memory, p, telemetryLength(new Float64Array(memory, p, TELE_HEADER)))
        const decoded = decodeTelemetry(block, new Uint8Array(memory, this.e.engine_tele_labels(h), TELE_LABELS))
        const body = this.voice.state ?? this.settings!
        this.port.postMessage({ type: 'telemetry', ...decoded, female: body.female, child: body.child })
      } catch { this.telemetryOn = false }
    }
    return true
  }
}
registerProcessor('live-voice', LiveVoice)
