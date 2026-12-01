import { writeGestures } from '../../vendor/chimera/wire'
import type { Gesture } from '../../vendor/chimera/types'

declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown) }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void
type Fn = (...args: number[]) => number
interface Exports { memory: WebAssembly.Memory; engine_new: Fn; engine_free: Fn; engine_set_body: Fn; engine_values: Fn; engine_set_source: Fn; engine_set_artic: Fn; engine_records: Fn; engine_schedule: Fn; engine_release: Fn; engine_render: Fn }
interface Voice { h: number; gain: number; releasing: boolean }
type Settings = { pitch: number; female: number; child: number; breathiness: number; vibratoRate?: number; epilarynx?: number; brightness?: number }
class LiveVoice extends AudioWorkletProcessor {
  private e: Exports
  private voice: Voice | null = null
  private fading: Voice[] = []
  private settings: Settings | null = null
  private restFrames = -1
  constructor(options: { processorOptions: { module: WebAssembly.Module } }) {
    super()
    this.e = new WebAssembly.Instance(options.processorOptions.module, {}).exports as unknown as Exports
    this.port.onmessage = e => {
      const m = e.data
      if (m.type === 'voice') {
        // the sung gestures carry each note's pitch and breath: a running engine only follows changes to the voice itself
        const before = this.settings
        const changed = !before || (['female', 'child', 'breathiness', 'vibratoRate', 'epilarynx', 'brightness'] as const).some(k => before[k] !== m[k])
        this.settings = m
        if (!this.voice) this.create()
        else if (changed) this.apply(this.voice.h, m)
        return
      }
      if (m.type === 'schedule') {
        this.restFrames = -1
        if (!this.voice) this.create()
        if (!this.voice) return
        const h = this.voice.h
        for (let i = 0; i < m.gestures.length; i += 4000) {
          const n = writeGestures(this.e.memory.buffer, this.e.engine_records(h), (m.gestures as Gesture[]).slice(i, i + 4000), 4000)
          this.e.engine_schedule(h, n, m.lead ?? 0.006, 0)
        }
      } else if (m.type === 'release') { if (this.voice) this.e.engine_release(this.voice.h, m.tag) }
      else if (m.type === 'rest') this.restFrames = Math.ceil(sampleRate * 2)
      else if (m.type === 'off') this.fade()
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
    if (!fresh || (s.epilarynx !== undefined && s.epilarynx !== 0)) { values.fill(NaN); values[13] = s.epilarynx ?? 0; this.e.engine_set_artic(h, 2) }
  }
  private create(): void {
    if (!this.settings) return
    const h = this.e.engine_new(sampleRate)
    this.apply(h, this.settings, true)
    this.e.engine_render(h, Math.ceil(sampleRate * 0.012))
    this.voice = { h, gain: 0, releasing: false }
  }
  private fade(): void {
    this.restFrames = -1
    if (this.voice) { this.voice.releasing = true; this.fading.push(this.voice); this.voice = null }
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0][0]
    if (this.restFrames >= 0) { this.restFrames -= out.length; if (this.restFrames <= 0) this.fade() }
    const voices = this.voice ? [...this.fading, this.voice] : this.fading
    for (const voice of voices) {
      const samples = new Float32Array(this.e.memory.buffer, this.e.engine_render(voice.h, out.length), out.length)
      for (let i = 0; i < out.length; i++) {
        if (voice.releasing) voice.gain = Math.max(0, voice.gain - 1 / (sampleRate * 0.08))
        else voice.gain = Math.min(1, voice.gain + 1 / (sampleRate * 0.005))
        out[i] += samples[i] * voice.gain
      }
      if (voice.releasing && voice.gain <= 0) { this.e.engine_free(voice.h); this.fading = this.fading.filter(v => v !== voice) }
    }
    return true
  }
}
registerProcessor('live-voice', LiveVoice)
