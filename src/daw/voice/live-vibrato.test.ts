// Vitest runs this file in Node; the application TypeScript config omits Node types.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
// @ts-ignore Node types are installed only by some dependencies.
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import type { Gesture } from '../../vendor/chimera/types'
import { loadEngine, lyricsToSyllables } from './engine'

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

// the pitch of a window by the smallest squared difference, searched within half an octave of A3 (220 Hz) so it cannot jump an octave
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

// the spread (cents, max - min) of the sung pitch over one second
function spread(voice: Processor): number {
  const out = new Float32Array(RATE)
  for (let i = 0; i < RATE; i += 128) {
    const block = new Float32Array(128)
    voice.process([], [[block]])
    out.set(block, i)
  }
  const hz: number[] = []
  for (let at = 0; at + 1024 + 320 < out.length; at += 960) hz.push(pitchHz(out, at))
  return 1200 * Math.log2(Math.max(...hz) / Math.min(...hz))
}

describe('a held sung note takes a new vibrato depth', () => {
  it('a vibrato change reaches the note already sounding', () => {
    const voice = new Voice({ processorOptions: { module: engine, rate: RATE } })
    const send = (data: unknown) => voice.port.onmessage({ data })
    const [ah] = lyricsToSyllables('ah')
    const gestures = call<Gesture[]>('planNoteOn', { syl: ah, midi: 57, options: { body: { female: 0, child: 0 }, vibrato: 0, tag: 2 } })
    send({ type: 'voice', pitch: 57, female: 0, child: 0, breathiness: 0.15 })
    send({ type: 'schedule', gestures, lead: 0.006 })
    spread(voice)
    const straight = spread(voice)
    send({ type: 'sungVibrato', cents: 100 })
    spread(voice)
    const wavering = spread(voice)
    expect(straight).toBeLessThan(40)
    expect(wavering).toBeGreaterThan(straight + 80)
  }, 60_000)
})
