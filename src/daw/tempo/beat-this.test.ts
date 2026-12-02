// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import * as ort from 'onnxruntime-web'
import { describe, expect, it } from 'vitest'
import { resample, SOXR_HQ } from '../pitch/resample'
import { aggregate, barsAt, beatTimes, chunk, chunkStarts, dedupe, frameCount, logMelSpect, N_MELS } from './beat-this'
import { groove, GROOVE_RATE } from './test-groove'

// The expected values come from upstream's Python package (CPJKU/beat_this at b95c8ab, checkpoint
// small0) run on the same input: split_piece for the chunk starts, deduplicate_peaks, LogMelSpect on
// the signal below, Postprocessor("minimal") on the logits below, and Audio2Beats(dbn=False) on the
// grooves of test-groove.ts.
const REF = JSON.parse(readFileSync('src/daw/tempo/beat-this.reference.json', 'utf8')) as {
  groove: Record<string, { beats: number[]; downbeats: number[] }>
  starts: Record<string, number[]>
  lengths: Record<string, number[]>
  dedupe: number[]
  spect: [number, number, number][]
  post: { beats: number[]; downbeats: number[] }
}

describe('the Beat This! steps (preprocessing.py, inference.py, postprocessor.py)', () => {
  it('makes the log-mel spectrogram LogMelSpect makes', () => {
    // two tones and a click every 0.1 s, half a second at 22,050 Hz
    const x = Float32Array.from({ length: 11025 }, (_, n) =>
      0.3 * Math.sin((2 * Math.PI * 440 * n) / 22050) + 0.2 * Math.sin((2 * Math.PI * 5000 * n) / 22050) + (n % 2205 === 0 ? 0.9 : 0))
    expect(frameCount(x.length)).toBe(26)
    const s = logMelSpect(x)
    expect(s.length).toBe(26 * N_MELS)
    for (const [f, b, v] of REF.spect) expect(Math.abs(s[f * N_MELS + b] - v)).toBeLessThan(2e-3)
  })

  it('cuts 30 s chunks where split_piece cuts them', () => {
    for (const [frames, starts] of Object.entries(REF.starts)) expect(chunkStarts(Number(frames))).toEqual(starts)
    for (const [frames, lengths] of Object.entries(REF.lengths)) {
      const n = Number(frames)
      expect(chunkStarts(n).map(st => chunk(new Float32Array(n * N_MELS), n, st).length)).toEqual(lengths)
    }
  })

  it('pads a chunk with zeros and keeps the spectrogram in place', () => {
    const n = 40
    const spect = Float32Array.from({ length: n * N_MELS }, (_, i) => 1 + Math.floor(i / N_MELS))
    const { data, length } = chunk(spect, n, -6)
    expect(length).toBe(52)
    expect(data[5 * N_MELS]).toBe(0)
    expect(data[6 * N_MELS]).toBe(1) // frame 0
    expect(data[45 * N_MELS]).toBe(40) // frame 39
    expect(data[46 * N_MELS]).toBe(0)
  })

  it('joins the chunks keeping the earlier one where they overlap, without their borders', () => {
    const starts = chunkStarts(2001) // [-6, 507]
    const piece = aggregate([new Float32Array(1500).fill(1), new Float32Array(1500).fill(2)], starts, 2001)
    expect(piece[0]).toBe(1)
    expect(piece[1487]).toBe(1) // the first chunk's last frame inside its border
    expect(piece[1488]).toBe(2)
    expect(piece[2000]).toBe(2)
  })

  it('merges neighbouring peaks as deduplicate_peaks does', () => {
    expect(dedupe([1, 2, 3, 10, 11, 20, 21, 22, 23])).toEqual(REF.dedupe)
    expect(dedupe([])).toEqual([])
  })

  it('picks beats and moves each downbeat to the nearest beat', () => {
    const beat = new Float32Array(60).fill(-5)
    const down = new Float32Array(60).fill(-5)
    for (const f of [5, 6, 20, 35, 50]) beat[f] = 2
    for (const f of [4, 34]) down[f] = 1
    const r = beatTimes(beat, down)
    expect(r.beats.length).toBe(REF.post.beats.length)
    r.beats.forEach((b, i) => expect(b).toBeCloseTo(REF.post.beats[i], 9))
    r.downbeats.forEach((d, i) => expect(d).toBeCloseTo(REF.post.downbeats[i], 9))
    expect(beatTimes(new Float32Array(60).fill(-5), down)).toEqual({ beats: [], downbeats: [0.08, 0.68] })
  })
})

describe('the Beat This! model in the ONNX runtime', () => {
  async function beatsOf(x: Float32Array): Promise<{ beats: number[]; downbeats: number[] }> {
    ort.env.wasm.numThreads = 1
    const model = await ort.InferenceSession.create(new Uint8Array(readFileSync('src/vendor/beat-this/beat_this_small0.onnx')))
    const spect = logMelSpect(x)
    const frames = spect.length / N_MELS
    const starts = chunkStarts(frames)
    const beat: Float32Array[] = []
    const downbeat: Float32Array[] = []
    for (const st of starts) {
      const { data, length } = chunk(spect, frames, st)
      const out = await model.run({ spect: new ort.Tensor('float32', data, [1, length, N_MELS]) })
      beat.push(out.beat.data as Float32Array)
      downbeat.push(out.downbeat.data as Float32Array)
    }
    return beatTimes(aggregate(beat, starts, frames), aggregate(downbeat, starts, frames))
  }
  const near = (got: number[], want: number[]): void => {
    expect(got.length).toBe(want.length)
    got.forEach((g, i) => expect(Math.abs(g - want[i])).toBeLessThanOrEqual(0.02 + 1e-9))
  }

  it.each([
    ['g120-4-16', 120, 4, 16],
    ['g96-3-16', 96, 3, 16],
    ['g150-4-60', 150, 4, 60], // three chunks
  ])('%s: the beats and downbeats Python finds, and bars of the right length', async (name, bpm, perBar, seconds) => {
    const r = await beatsOf(groove(bpm, seconds, perBar))
    near(r.beats, REF.groove[name].beats)
    near(r.downbeats, REF.groove[name].downbeats)
    expect(barsAt(r.downbeats, bpm)).toEqual({ perBar, first: REF.groove[name].downbeats[0] })
  }, 120_000)
})

describe('bars at the song tempo', () => {
  const every = (gap: number, n = 8, first = 0.3): number[] => Array.from({ length: n }, (_, i) => first + i * gap)
  it('counts the beats in a bar', () => {
    expect(barsAt(every(2), 120)).toEqual({ perBar: 4, first: 0.3 })
    expect(barsAt(every(1.875), 96)).toEqual({ perBar: 3, first: 0.3 })
    expect(barsAt(every(2.5), 120)).toEqual({ perBar: 5, first: 0.3 })
    expect(barsAt(every(1), 120)).toEqual({ perBar: 2, first: 0.3 })
  })
  it('takes bars of 8 beats as bars of 4 when the song is at double the clip’s tempo', () => {
    expect(barsAt(every(4), 120)).toEqual({ perBar: 4, first: 0.3 })
  })
  it('keeps to the bars past stray downbeats, before the first one too', () => {
    expect(barsAt([0.3, 2.3, 4.3, 5.1, 6.3, 8.3, 10.3], 120)).toEqual({ perBar: 4, first: 0.3 })
    expect(barsAt([0.9, 2.3, 4.3, 6.3, 8.3, 10.3], 120)).toEqual({ perBar: 4, first: 2.3 })
  })
  it('says so when there are no bars, or they do not fit the song’s tempo', () => {
    expect(barsAt([], 120)).toBe('none')
    expect(barsAt([1.2], 120)).toBe('none')
    expect(barsAt(every(0.5), 120)).toBe('none') // a downbeat on every beat
    expect(barsAt([0.26, 1.26, 1.76, 3.26, 3.76, 5.26, 5.76, 6.26, 7.26, 8.76, 9.26, 9.76], 120)).toBe('none') // scattered
    expect(barsAt(every(1.5), 100)).toBe('off_tempo') // 2.5 beats
    expect(barsAt(every(1.1), 120)).toBe('off_tempo') // 2.2 beats
  })
})

describe('the soxr-HQ-like resampling filter', () => {
  const gain = (hz: number): number => {
    const x = Float32Array.from({ length: 44100 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 44100))
    const y = resample(x, 44100, 22050, SOXR_HQ).subarray(2000, 20000)
    return Math.sqrt(y.reduce((s, v) => s + v * v, 0) / y.length) * Math.SQRT2
  }
  it('passes the top of the spectrogram and stops what would fold back into it', () => {
    expect(GROOVE_RATE).toBe(22050)
    expect(Math.abs(gain(9000) - 1)).toBeLessThan(0.01)
    expect(gain(12500)).toBeLessThan(1e-4)
  })
})
