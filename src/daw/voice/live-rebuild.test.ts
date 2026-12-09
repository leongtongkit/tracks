// Vitest runs this file in Node; the application TypeScript config omits Node types.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
// @ts-ignore Node types are installed only by some dependencies.
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import type { Gesture } from '../../vendor/chimera/types'
import { loadEngine, lyricsToSyllables } from './engine'
import { LiveLegato } from './live-logic'
import { bodyMix, engineState } from './plan'
import { defaultVoice } from '../project'

// A slow computer drops the live voice to the lighter 32 kHz engine once, and the worklet builds that engine
// afresh. A key held through the switch must keep sounding on the new engine, at its pitch.

const RATE = 48000
type Processor = { port: { onmessage: (e: { data: unknown }) => void; postMessage: (m: unknown) => void }; process(i: Float32Array[][], o: Float32Array[][]): boolean }
let Voice: new (options: unknown) => Processor
let engine: WebAssembly.Module

beforeAll(async () => {
  const wasm = readFileSync('src/vendor/chimera/chimera.wasm')
  await loadEngine(wasm, gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
  // the live voice is an AudioWorklet: give it the three things the audio thread would
  const g = globalThis as Record<string, unknown>
  g.sampleRate = RATE
  g.AudioWorkletProcessor = class { port = { onmessage: (_: unknown) => {}, postMessage: (_: unknown) => {} } }
  g.registerProcessor = (_: string, c: typeof Voice) => { Voice = c }
  await import('./live-worklet')
  engine = new WebAssembly.Module(wasm)
})

function render(voice: Processor, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(RATE * seconds / 128) * 128)
  for (let i = 0; i < out.length; i += 128) {
    const block = new Float32Array(128)
    voice.process([], [[block]])
    out.set(block, i)
  }
  return out
}
const rms = (x: Float32Array): number => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length)
// the pitch of a window by the smallest squared difference, searched within half an octave of A3 (220 Hz)
function pitchHz(x: Float32Array, at: number): number {
  let best = 0, bestD = Infinity
  for (let lag = Math.floor(RATE / 311); lag <= Math.ceil(RATE / 156); lag++) {
    let d = 0, e = 0
    for (let i = 0; i < 1024; i++) { const a = x[at + i], b = x[at + i + lag]; d += (a - b) ** 2; e += a * a + b * b }
    const n = d / (e || 1)
    if (n < bestD) { bestD = n; best = lag }
  }
  return RATE / best
}
// the last half second: past the old engine's 80 ms fade, so only the new engine sounds there
const last = (x: Float32Array): Float32Array => x.subarray(x.length - RATE / 2)
const cents = (hz: number, ref: number): number => Math.abs(1200 * Math.log2(hz / ref))

function setup() {
  const voice = new Voice({ processorOptions: { module: engine, rate: RATE } })
  const posted: { type: string; rate?: number }[] = []
  voice.port.postMessage = m => posted.push(m as { type: string })
  const send = (data: unknown) => voice.port.onmessage({ data })
  return { voice, posted, send }
}

describe('a key held through the switch to the lighter engine', () => {
  it('a sung note sounds on at its pitch', () => {
    const { voice, posted, send } = setup()
    const logic = new LiveLegato(send, {
      noteOn: (syl, midi, options) => call<Gesture[]>('planNoteOn', { syl, midi, options }),
      melisma: (midi, options) => call<Gesture[]>('planMelisma', { midi, options }),
      noteOff: (syl, midi, body) => call<Gesture[]>('planNoteOff', { syl, midi, body }),
    }, call<{ exhaleLabel: string }>('catalog', {}).exhaleLabel)
    const body = { female: 0, child: 0 }
    logic.press(57, 96, lyricsToSyllables('hello'), 0, body, 0, { type: 'voice', pitch: 57, ...body, breathiness: 0.15 })
    const before = last(render(voice, 1))
    send({ type: 'rate', rate: 32000 })
    expect(posted).toContainEqual({ type: 'rebuilt', rate: 32000 })
    logic.rebuilt() // what LiveSinging does when the worklet says it built the engine again
    const after = last(render(voice, 1))
    expect(rms(before)).toBeGreaterThan(0.01)
    expect(rms(after)).toBeGreaterThan(rms(before) * 0.5)
    expect(cents(pitchHz(after, after.length - 2048), 220)).toBeLessThan(50)
  }, 60_000)

  it('a Play key sounds on at its pitch', () => {
    const { voice, posted, send } = setup()
    const v = defaultVoice()
    const { source, artic } = engineState(v, true)
    send({ type: 'state', ...bodyMix(v), source, artic, placed: false })
    send({ type: 'pitch', hz: 220 })
    send({ type: 'gate', level: 1 })
    const before = last(render(voice, 1))
    send({ type: 'rate', rate: 32000 })
    expect(posted).toContainEqual({ type: 'rebuilt', rate: 32000 })
    const after = last(render(voice, 1))
    expect(rms(before)).toBeGreaterThan(0.01)
    expect(rms(after)).toBeGreaterThan(rms(before) * 0.5)
    expect(cents(pitchHz(after, after.length - 2048), 220)).toBeLessThan(50)
  }, 60_000)
})
