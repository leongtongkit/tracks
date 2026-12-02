// Basic Pitch note decoding: Spotify's audio-to-notes model (Apache-2.0), ported from
// basic_pitch/inference.py and basic_pitch/note_creation.py at commit
// fa5997af0a8210982619003269994a1be25eddf3, with the defaults of its predict().
//
// The model (src/vendor/basic-pitch/nmp.onnx) runs in pitch-worker.ts. This file only cuts the
// 22,050 Hz mono audio into the model's 2-second windows and turns the model's per-frame note and
// onset grids back into notes, step for step as the Python does, so the same grids give the same
// notes. Pitch bends are not made: Tracks notes have none.

export const SAMPLE_RATE = 22050
const FFT_HOP = 256
const ANNOTATIONS_FPS = Math.floor(SAMPLE_RATE / FFT_HOP) // 86
const ANNOT_N_FRAMES = ANNOTATIONS_FPS * 2 // 172 frames per 2 s window
export const AUDIO_N_SAMPLES = SAMPLE_RATE * 2 - FFT_HOP // 43,844 samples per window
export const N_FREQ_BINS = 88 // one per piano key, from MIDI 21 (A0)
const MIDI_OFFSET = 21
const MAX_FREQ_IDX = 87
const MAGIC_ALIGNMENT_OFFSET = 0.0018
const OVERLAP_FRAMES = 30
const OVERLAP_LEN = OVERLAP_FRAMES * FFT_HOP // 7,680
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LEN // 36,164
const N_OLAP = OVERLAP_FRAMES / 2 // frames trimmed from each end of each window

// predict() defaults: onset 0.5, frame 0.3, shortest note 127.7 ms, melodia trick on
const ONSET_THRESH = 0.5
const FRAME_THRESH = 0.3
const MIN_NOTE_LEN = Math.round((127.7 / 1000) * (SAMPLE_RATE / FFT_HOP)) // 11 frames
const ENERGY_TOL = 11

/** A found note: start and end in seconds from the start of the audio, MIDI pitch, mean
 *  activation 0..1 (Basic Pitch makes velocity = round(127 × amplitude)). */
export interface PitchNote {
  start: number
  end: number
  pitch: number
  amplitude: number
}

/** The model's input: the audio with half an overlap of silence in front, cut every HOP_SIZE
 *  samples into AUDIO_N_SAMPLES-long windows, the last one padded with silence. */
export function windowAudio(audio: Float32Array): Float32Array[] {
  const padded = new Float32Array(OVERLAP_LEN / 2 + audio.length)
  padded.set(audio, OVERLAP_LEN / 2)
  const windows: Float32Array[] = []
  for (let i = 0; i < padded.length; i += HOP_SIZE) {
    const w = new Float32Array(AUDIO_N_SAMPLES)
    w.set(padded.subarray(i, i + AUDIO_N_SAMPLES))
    windows.push(w)
  }
  return windows
}

/** Joins the per-window outputs (each ANNOT_N_FRAMES × bins) into one grid: the overlapping
 *  frames are trimmed from both ends of every window, and the result is cut to the audio's length. */
export function unwrap(parts: Float32Array[], bins: number, audioLength: number): { grid: Float32Array; frames: number } {
  const keep = ANNOT_N_FRAMES - 2 * N_OLAP
  const expected = Math.trunc((audioLength / HOP_SIZE) * (ANNOT_N_FRAMES - OVERLAP_FRAMES))
  const frames = Math.max(0, Math.min(parts.length * keep, expected))
  const grid = new Float32Array(frames * bins)
  for (let w = 0, row = 0; w < parts.length && row < frames; w++) {
    const take = Math.min(keep, frames - row)
    grid.set(parts[w].subarray(N_OLAP * bins, (N_OLAP + take) * bins), row * bins)
    row += take
  }
  return { grid, frames }
}

/** Seconds for each output frame (model_frames_to_time), including upstream's per-window shift. */
export function frameTimes(n: number): Float64Array {
  const windowOffset = (FFT_HOP / SAMPLE_RATE) * (ANNOT_N_FRAMES - AUDIO_N_SAMPLES / FFT_HOP) + MAGIC_ALIGNMENT_OFFSET
  const times = new Float64Array(n)
  for (let j = 0; j < n; j++) times[j] = (j * FFT_HOP) / SAMPLE_RATE - windowOffset * Math.floor(j / ANNOT_N_FRAMES)
  return times
}

/** get_infered_onsets: onsets raised where the note grid jumps up over 1 and 2 frames,
 *  rescaled to the onsets' own peak. Kept in double precision, as numpy does. */
function inferOnsets(onsets: Float32Array, frames: Float32Array, T: number): Float64Array {
  const F = N_FREQ_BINS
  const diff = new Float64Array(T * F)
  let maxDiff = -Infinity
  let maxOnset = -Infinity
  for (let t = 0; t < T; t++) {
    for (let f = 0; f < F; f++) {
      const x = frames[t * F + f]
      let d = x - (t >= 1 ? frames[(t - 1) * F + f] : 0)
      const d2 = x - (t >= 2 ? frames[(t - 2) * F + f] : 0)
      if (d2 < d) d = d2
      if (d < 0 || t < 2) d = 0
      diff[t * F + f] = d
      if (d > maxDiff) maxDiff = d
      const o = onsets[t * F + f]
      if (o > maxOnset) maxOnset = o
    }
  }
  const out = new Float64Array(T * F)
  for (let i = 0; i < T * F; i++) out[i] = Math.max(onsets[i], (maxOnset * diff[i]) / maxDiff)
  return out
}

/** Row-wise maxima of the energy grid, recomputed only for rows that changed, so the melodia
 *  pass can find the grid's first highest cell (numpy argmax order) without a full scan. */
class RowMax {
  private max: Float64Array
  private dirty: Uint8Array
  constructor(private grid: Float32Array, private T: number) {
    this.max = new Float64Array(T)
    this.dirty = new Uint8Array(T).fill(1)
  }
  zero(t: number, f: number): void {
    this.grid[t * N_FREQ_BINS + f] = 0
    this.dirty[t] = 1
  }
  /** [value, t, f] of the first maximum in row-major order */
  argmax(): [number, number, number] {
    let best = -Infinity
    let bt = 0
    for (let t = 0; t < this.T; t++) {
      if (this.dirty[t]) {
        let m = -Infinity
        for (let f = 0; f < N_FREQ_BINS; f++) m = Math.max(m, this.grid[t * N_FREQ_BINS + f])
        this.max[t] = m
        this.dirty[t] = 0
      }
      if (this.max[t] > best) {
        best = this.max[t]
        bt = t
      }
    }
    let bf = 0
    while (bf < N_FREQ_BINS - 1 && this.grid[bt * N_FREQ_BINS + bf] !== best) bf++
    return [best, bt, bf]
  }
}

function mean(frames: Float32Array, t0: number, t1: number, f: number): number {
  let s = 0
  for (let t = t0; t < t1; t++) s += frames[t * N_FREQ_BINS + f]
  return s / (t1 - t0)
}

/** output_to_notes_polyphonic + the seconds conversion of model_output_to_notes.
 *  `frames` and `onsets` are T × 88 grids from unwrap(). */
export function decodeNotes(frames: Float32Array, onsets: Float32Array, T: number): PitchNote[] {
  const F = N_FREQ_BINS
  const inferred = inferOnsets(onsets, frames, T)

  // onset peaks: strict local maxima over time (scipy argrelmax, edges excluded) at or above
  // the threshold, walked backwards in time (and from the highest pitch down within a frame)
  const starts: [number, number][] = []
  for (let t = 1; t < T - 1; t++) {
    for (let f = 0; f < F; f++) {
      const o = inferred[t * F + f]
      if (o > inferred[(t - 1) * F + f] && o > inferred[(t + 1) * F + f] && o >= ONSET_THRESH) starts.push([t, f])
    }
  }
  starts.reverse()

  const remaining = frames.slice()
  const energy = new RowMax(remaining, T)
  const events: [number, number, number, number][] = []
  for (const [start, f] of starts) {
    if (start >= T - 1) continue
    let i = start + 1
    let k = 0
    while (i < T - 1 && k < ENERGY_TOL) {
      if (remaining[i * F + f] < FRAME_THRESH) k++
      else k = 0
      i++
    }
    i -= k
    if (i - start <= MIN_NOTE_LEN) continue
    for (let t = start; t < i; t++) {
      energy.zero(t, f)
      if (f < MAX_FREQ_IDX) energy.zero(t, f + 1)
      if (f > 0) energy.zero(t, f - 1)
    }
    events.push([start, i, f + MIDI_OFFSET, mean(frames, start, i, f)])
  }

  // melodia trick: follow the strongest leftover energy forwards and backwards into notes
  for (;;) {
    const [peak, mid, f] = energy.argmax()
    if (!(peak > FRAME_THRESH)) break
    energy.zero(mid, f)
    const clear = (t: number) => {
      energy.zero(t, f)
      if (f < MAX_FREQ_IDX) energy.zero(t, f + 1)
      if (f > 0) energy.zero(t, f - 1)
    }
    let i = mid + 1
    let k = 0
    while (i < T - 1 && k < ENERGY_TOL) {
      if (remaining[i * F + f] < FRAME_THRESH) k++
      else k = 0
      clear(i)
      i++
    }
    const end = i - 1 - k
    i = mid - 1
    k = 0
    while (i > 0 && k < ENERGY_TOL) {
      if (remaining[i * F + f] < FRAME_THRESH) k++
      else k = 0
      clear(i)
      i--
    }
    const begin = i + 1 + k
    if (end - begin <= MIN_NOTE_LEN) continue
    events.push([begin, end, f + MIDI_OFFSET, mean(frames, begin, end, f)])
  }

  const times = frameTimes(T)
  return events.map(([a, b, pitch, amplitude]) => ({ start: times[a], end: times[b], pitch, amplitude }))
}
