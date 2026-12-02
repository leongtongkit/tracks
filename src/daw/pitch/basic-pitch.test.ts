// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import * as ort from 'onnxruntime-web'
import { describe, expect, it } from 'vitest'
import { AUDIO_N_SAMPLES, decodeNotes, frameTimes, N_FREQ_BINS, SAMPLE_RATE, unwrap, windowAudio } from './basic-pitch'
import { resample, toMono } from './resample'
import { MELODY, testMelody } from './test-melody'

const F = N_FREQ_BINS
const FRAME = 256 / SAMPLE_RATE

describe('Basic Pitch windows and frames (inference.py)', () => {
  it('cuts the audio and trims the output to the lengths the Python reference gives', () => {
    // audio lengths at 22,050 Hz -> output frames, from Spotify's basic-pitch on the same audio
    for (const [samples, frames] of [[198450, 779], [183015, 718], [441000, 1731], [220500, 865], [81585, 320]]) {
      const windows = windowAudio(new Float32Array(samples))
      expect(windows.every(w => w.length === AUDIO_N_SAMPLES)).toBe(true)
      const parts = windows.map(() => new Float32Array(172 * F))
      expect(unwrap(parts, F, samples).frames).toBe(frames)
    }
  })

  it('puts half an overlap of silence in front and drops 15 frames from each end of each window', () => {
    const audio = new Float32Array(50000).fill(1)
    const [first, second] = windowAudio(audio)
    expect(first[3839]).toBe(0)
    expect(first[3840]).toBe(1)
    expect(second[0]).toBe(1)
    const parts = [0, 1].map(w => Float32Array.from({ length: 172 * F }, (_, i) => w * 1000 + Math.floor(i / F)))
    const { grid } = unwrap(parts, F, 50000)
    expect(grid[0]).toBe(15) // window 0, frame 15
    expect(grid[141 * F]).toBe(156) // window 0, frame 156: the last one kept
    expect(grid[142 * F]).toBe(1015) // window 1, frame 15
  })

  it('times frames as model_frames_to_time does, with the per-window shift', () => {
    const t = frameTimes(400)
    expect(t[0]).toBe(0)
    expect(t[171]).toBeCloseTo((171 * 256) / 22050, 12)
    const shift = (256 / 22050) * (172 - 43844 / 256) + 0.0018
    expect(t[172]).toBeCloseTo((172 * 256) / 22050 - shift, 12)
    expect(t[344]).toBeCloseTo((344 * 256) / 22050 - 2 * shift, 12)
  })
})

describe('Basic Pitch note decoding (note_creation.py)', () => {
  const grids = (T: number) => ({ frames: new Float32Array(T * F), onsets: new Float32Array(T * F) })
  const bin = (midi: number) => midi - 21

  it('makes a note from an onset peak and follows it until the energy stays low', () => {
    const T = 100
    const { frames, onsets } = grids(T)
    for (let t = 10; t < 40; t++) frames[t * F + bin(60)] = 0.8
    onsets[10 * F + bin(60)] = 0.9
    const notes = decodeNotes(frames, onsets, T)
    expect(notes).toHaveLength(1)
    expect(notes[0].pitch).toBe(60)
    expect(notes[0].start).toBeCloseTo(10 * FRAME, 9)
    expect(notes[0].end).toBeCloseTo(40 * FRAME, 9)
    expect(notes[0].amplitude).toBeCloseTo(0.8, 6)
  })

  it('finds a note without an onset through the melodia pass, and drops notes of 11 frames or less', () => {
    const T = 100
    const { frames, onsets } = grids(T)
    for (let t = 20; t < 60; t++) frames[t * F + bin(67)] = 0.6 // no onset at all
    for (let t = 70; t < 81; t++) frames[t * F + bin(48)] = 0.9 // 11 frames: too short
    const notes = decodeNotes(frames, onsets, T)
    expect(notes.map(n => n.pitch)).toEqual([67])
    expect(notes[0].start).toBeCloseTo(20 * FRAME, 9)
    expect(notes[0].end).toBeCloseTo(59 * FRAME, 9) // upstream's melodia pass ends on the last loud frame
  })

  it('gives no notes on an all-quiet grid', () => {
    const { frames, onsets } = grids(200)
    expect(decodeNotes(frames, onsets, 200)).toEqual([])
  })
})

describe('resampling for the note finder', () => {
  it('keeps librosa’s output length and a tone’s pitch, and filters out what cannot be kept', () => {
    const rate = 48000
    const tone = (hz: number) => Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate))
    const out = resample(tone(440), rate, SAMPLE_RATE)
    expect(out.length).toBe(Math.ceil((rate * SAMPLE_RATE) / rate))
    // correlate the middle with a 440 Hz sine at the new rate
    let dot = 0, norm = 0
    for (let i = 2000; i < 20000; i++) {
      const ref = Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE)
      dot += out[i] * ref
      norm += ref * ref
    }
    expect(dot / norm).toBeGreaterThan(0.98)
    // 15 kHz is above the new Nyquist (11,025 Hz): it must not fold back in
    const high = resample(tone(15000), rate, SAMPLE_RATE)
    let rms = 0
    for (let i = 2000; i < 20000; i++) rms += high[i] * high[i]
    expect(Math.sqrt(rms / 18000)).toBeLessThan(0.001)
    expect(resample(tone(440), SAMPLE_RATE, SAMPLE_RATE)).toEqual(tone(440).map(v => v)) // same rate: a copy
  })

  it('mixes channels to mono by their mean', () => {
    expect(Array.from(toMono([Float32Array.of(1, 0.5), Float32Array.of(0, 0.5)]))).toEqual([0.5, 0.5])
  })
})

describe('the Basic Pitch model in the ONNX runtime', () => {
  // Spotify's basic-pitch 0.4.0 (decoding from commit fa5997a, ONNX back end, predict() defaults)
  // on the same 22,050 Hz samples: [start s, end s, MIDI pitch, amplitude]
  const PYTHON: [number, number, number, number][] = [
    [0.301859, 0.812698, 60, 0.723133],
    [0.801088, 1.300317, 64, 0.735381],
    [1.300317, 1.822766, 67, 0.738319],
    [1.787937, 2.311669, 72, 0.723539],
    [2.288449, 2.439379, 91, 0.341131],
    [2.300059, 2.799288, 67, 0.753165],
    [2.799288, 3.344957, 64, 0.72736],
  ]

  it('finds the notes Spotify’s Python finds in the test melody', async () => {
    ort.env.wasm.numThreads = 1
    const model = await ort.InferenceSession.create(new Uint8Array(readFileSync('src/vendor/basic-pitch/nmp.onnx')))
    const audio = testMelody()
    const notes: Float32Array[] = []
    const onsets: Float32Array[] = []
    for (const w of windowAudio(audio)) {
      const out = await model.run({ 'serving_default_input_2:0': new ort.Tensor('float32', w, [1, w.length, 1]) })
      notes.push(out['StatefulPartitionedCall:1'].data as Float32Array)
      onsets.push(out['StatefulPartitionedCall:2'].data as Float32Array)
    }
    const n = unwrap(notes, F, audio.length)
    const o = unwrap(onsets, F, audio.length)
    expect(n.frames).toBe(320)
    const found = decodeNotes(n.grid, o.grid, n.frames).sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    expect(found.map(x => x.pitch)).toEqual(PYTHON.map(x => x[2]))
    found.forEach((x, i) => {
      expect(Math.abs(x.start - PYTHON[i][0])).toBeLessThan(FRAME / 2)
      expect(Math.abs(x.end - PYTHON[i][1])).toBeLessThan(FRAME / 2)
      expect(Math.abs(x.amplitude - PYTHON[i][3])).toBeLessThan(1e-3)
    })
    // and the melody it was made from is all there
    expect(MELODY.every(m => found.some(x => x.pitch === m))).toBe(true)
  }, 60_000)
})
