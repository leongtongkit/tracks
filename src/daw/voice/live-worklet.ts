import { writeGestures } from '../../vendor/chimera/wire'
import type { Gesture } from '../../vendor/chimera/types'
import { scheduleSyllable } from './live-logic'

declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown) }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void
type Fn = (...args: number[]) => number
interface Exports { memory: WebAssembly.Memory; engine_new: Fn; engine_free: Fn; engine_set_body: Fn; engine_values: Fn; engine_set_source: Fn; engine_set_artic: Fn; engine_records: Fn; engine_schedule: Fn; engine_render: Fn; engine_clock: Fn }
interface Voice { h: number; gain: number; remaining: number; releasing: boolean; fade: number }
class LiveVoice extends AudioWorkletProcessor {
  private e: Exports
  private voice: Voice | null = null
  private fading: Voice[] = []
  private tag = 0
  constructor(options: { processorOptions: { module: WebAssembly.Module } }) {
    super()
    this.e = new WebAssembly.Instance(options.processorOptions.module, {}).exports as unknown as Exports
    this.port.onmessage = e => {
      if (e.data.type === 'off') {
        if (this.voice) { this.voice.releasing = true; this.voice.fade = 0.08 }
        return
      }
      const { gestures, female, child, breathiness, pitch, vibratoRate, epilarynx, brightness } = e.data as { gestures: Gesture[]; female: number; child: number; breathiness: number; pitch: number; vibratoRate?: number; epilarynx?: number; brightness?: number }
      if (this.voice) {
        this.voice.releasing = true
        this.voice.fade = 0.005
        this.fading.push(this.voice)
      }
      // A fresh engine cannot retain the old syllable's scheduled gestures.
      const h = this.e.engine_new(sampleRate)
      this.e.engine_set_body(h, female, child)
      const values = new Float64Array(this.e.memory.buffer, this.e.engine_values(h), 32).fill(NaN)
      values[0] = 440 * 2 ** ((pitch - 69) / 12); values[2] = 9; values[3] = breathiness; values[4] = 0.55; values[10] = 1
      if (vibratoRate !== undefined && vibratoRate !== 6) values[8] = vibratoRate
      if (brightness !== undefined && brightness !== 0.25) values[11] = brightness
      this.e.engine_set_source(h)
      if (epilarynx !== undefined && epilarynx !== 0) { values.fill(NaN); values[13] = epilarynx; this.e.engine_set_artic(h, 2) }
      const now = this.e.engine_clock(h)
      const next = scheduleSyllable(now, gestures, ++this.tag, null)
      for (let i = 0; i < next.gestures.length; i += 4000) {
        const n = writeGestures(this.e.memory.buffer, this.e.engine_records(h), next.gestures.slice(i, i + 4000), 4000)
        this.e.engine_schedule(h, n, -now, 0)
      }
      // Advance the fresh engine through its startup transient before exposing it.
      this.e.engine_render(h, Math.ceil(sampleRate * 0.012))
      this.voice = { h, gain: 0, remaining: Math.ceil((Math.max(...next.gestures.map(g => g.t1 - now), 0) + 0.4) * sampleRate), releasing: false, fade: 0.08 }
    }
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0][0]
    const voices = this.voice ? [...this.fading, this.voice] : this.fading
    for (const voice of voices) {
      const samples = new Float32Array(this.e.memory.buffer, this.e.engine_render(voice.h, out.length), out.length)
      for (let i = 0; i < out.length; i++) {
        if (voice.releasing) voice.gain = Math.max(0, voice.gain - 1 / (sampleRate * voice.fade))
        else voice.gain = Math.min(1, voice.gain + 1 / (sampleRate * 0.005))
        out[i] += samples[i] * voice.gain
      }
      voice.remaining -= out.length
      if ((voice.releasing && voice.gain <= 0) || voice.remaining <= 0) {
        this.e.engine_free(voice.h)
        if (voice === this.voice) this.voice = null
        else this.fading = this.fading.filter(v => v !== voice)
      }
    }
    return true
  }
}
registerProcessor('live-voice', LiveVoice)
