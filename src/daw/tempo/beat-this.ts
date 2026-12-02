// The steps around the Beat This! model (CPJKU, MIT; see src/vendor/beat-this/README.md), ported from
// its Python package at the pinned commit so the browser gives the beats the reference gives:
// - the log-mel spectrogram of beat_this/preprocessing.py (torchaudio's MelSpectrogram with its
//   arguments: 22,050 Hz, 1024-point periodic Hann window, hop 441 = 50 frames a second, centred with
//   reflect padding, "frame_length" scaling, magnitude, 128 Slaney-scale bands from 30 to 11,000 Hz
//   without band scaling, then log(1 + 1000 x));
// - split_piece / aggregate_prediction of beat_this/inference.py (1500-frame chunks, 6-frame borders,
//   the earlier chunk wins an overlap);
// - the "minimal" post-processing of beat_this/model/postprocessor.py (peaks over ±3 frames with
//   logit > 0, adjacent peaks merged into their mean, each downbeat moved to the nearest beat).
// What Tracks does with the downbeats (the bars and the first downbeat) is in `barsAt`, below the port.

export const SAMPLE_RATE = 22050
export const FPS = 50
export const N_MELS = 128
const N_FFT = 1024
const HOP = 441
const F_MIN = 30
const F_MAX = 11000
export const CHUNK = 1500
export const BORDER = 6

// --- spectrogram ---------------------------------------------------------------------------------

const F_SP = 200 / 3
const MIN_LOG_MEL = 1000 / F_SP
const LOG_STEP = Math.log(6.4) / 27
const hzToMel = (f: number): number => (f >= 1000 ? MIN_LOG_MEL + Math.log(f / 1000) / LOG_STEP : f / F_SP)
const melToHz = (m: number): number => (m >= MIN_LOG_MEL ? 1000 * Math.exp(LOG_STEP * (m - MIN_LOG_MEL)) : F_SP * m)

interface Band { lo: number; w: Float64Array }
let bands: Band[] | null = null
/** torchaudio.functional.melscale_fbanks(513, 30, 11000, 128, 22050, norm=None, mel_scale="slaney"),
 *  stored as each band's first bin and its weights. */
function melBands(): Band[] {
  if (bands) return bands
  const nFreqs = N_FFT / 2 + 1
  const freq = (k: number): number => (k * Math.floor(SAMPLE_RATE / 2)) / (nFreqs - 1)
  const m0 = hzToMel(F_MIN)
  const m1 = hzToMel(F_MAX)
  const pts = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(m0 + ((m1 - m0) * i) / (N_MELS + 1)))
  bands = []
  for (let m = 0; m < N_MELS; m++) {
    const w: number[] = []
    let lo = -1
    for (let k = 0; k < nFreqs; k++) {
      const down = (freq(k) - pts[m]) / (pts[m + 1] - pts[m])
      const up = (pts[m + 2] - freq(k)) / (pts[m + 2] - pts[m + 1])
      const v = Math.max(0, Math.min(down, up))
      if (v > 0 && lo < 0) lo = k
      if (lo >= 0) w.push(v)
    }
    while (w.length && w[w.length - 1] === 0) w.pop()
    bands.push({ lo: Math.max(0, lo), w: Float64Array.from(w) })
  }
  return bands
}

let fftTables: { cos: Float64Array; sin: Float64Array; rev: Uint16Array; win: Float64Array } | null = null
function tables(): NonNullable<typeof fftTables> {
  if (fftTables) return fftTables
  const n = N_FFT
  const cos = new Float64Array(n / 2)
  const sin = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n)
    sin[i] = -Math.sin((2 * Math.PI * i) / n)
  }
  const bits = Math.log2(n)
  const rev = new Uint16Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    rev[i] = r
  }
  // torch.hann_window(1024), periodic
  const win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))
  fftTables = { cos, sin, rev, win }
  return fftTables
}

/** In-place radix-2 FFT of (re, im), length N_FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const { cos, sin, rev } = tables()
  const n = re.length
  for (let i = 0; i < n; i++) {
    const j = rev[i]
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t
      t = im[i]; im[i] = im[j]; im[j] = t
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const c = cos[k * step]
        const s = sin[k * step]
        const a = start + k
        const b = a + half
        const tr = re[b] * c - im[b] * s
        const ti = re[b] * s + im[b] * c
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
}

/** The number of spectrogram frames for `samples` samples at 22,050 Hz. */
export const frameCount = (samples: number): number => 1 + Math.floor(samples / HOP)

/** LogMelSpect of 22,050 Hz mono audio: frames × 128, row-major (the model's input). */
export function logMelSpect(x: Float32Array): Float32Array {
  const n = x.length
  const frames = frameCount(n)
  const out = new Float32Array(frames * N_MELS)
  if (n < 2) return out
  const { win } = tables()
  const mel = melBands()
  const re = new Float64Array(N_FFT)
  const im = new Float64Array(N_FFT)
  const mag = new Float64Array(N_FFT / 2 + 1)
  const pad = N_FFT / 2
  const scale = 1 / Math.sqrt(N_FFT) // torch.stft(normalized=True): times frame_length ** -0.5
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N_FFT; i++) {
      let j = f * HOP + i - pad // reflect padding, as torch.stft(center=True, pad_mode="reflect")
      if (j < 0) j = -j
      if (j >= n) j = 2 * n - 2 - j
      re[i] = x[Math.min(n - 1, Math.max(0, j))] * win[i]
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k <= N_FFT / 2; k++) mag[k] = Math.hypot(re[k], im[k]) * scale
    for (let m = 0; m < N_MELS; m++) {
      const { lo, w } = mel[m]
      let s = 0
      for (let i = 0; i < w.length; i++) s += w[i] * mag[lo + i]
      out[f * N_MELS + m] = Math.log1p(1000 * s)
    }
  }
  return out
}

// --- chunks ---------------------------------------------------------------------------------------

/** split_piece(spect, 1500, border_size=6, avoid_short_end=True): each chunk's start frame. */
export function chunkStarts(frames: number): number[] {
  const step = CHUNK - 2 * BORDER
  const starts: number[] = []
  for (let s = -BORDER; s < frames - BORDER; s += step) starts.push(s)
  if (frames > step) starts[starts.length - 1] = frames - (CHUNK - BORDER)
  return starts
}

/** The chunk starting at `start`, zero-padded the way split_piece pads it, and its length in frames. */
export function chunk(spect: Float32Array, frames: number, start: number): { data: Float32Array; length: number } {
  const from = Math.max(start, 0)
  const to = Math.min(start + CHUNK, frames)
  const left = Math.max(0, -start)
  const right = Math.max(0, Math.min(BORDER, start + CHUNK - frames))
  const length = left + (to - from) + right
  const data = new Float32Array(length * N_MELS)
  data.set(spect.subarray(from * N_MELS, to * N_MELS), left * N_MELS)
  return { data, length }
}

/** aggregate_prediction(..., overlap_mode="keep_first"): the chunks' logits joined into one row per
 *  output, frames long; frames no chunk covers stay at -1000. */
export function aggregate(outputs: Float32Array[], starts: number[], frames: number): Float32Array {
  const piece = new Float32Array(frames).fill(-1000)
  for (let c = outputs.length - 1; c >= 0; c--) {
    const out = outputs[c]
    for (let i = BORDER; i < out.length - BORDER; i++) {
      const at = starts[c] + i
      if (at >= 0 && at < frames) piece[at] = out[i]
    }
  }
  return piece
}

// --- peaks ----------------------------------------------------------------------------------------

/** The frames that are the largest within ±3 frames (max_pool1d(7, 1, 3)) and above logit 0. */
export function peakFrames(logits: Float32Array): number[] {
  const out: number[] = []
  for (let i = 0; i < logits.length; i++) {
    const v = logits[i]
    if (!(v > 0)) continue
    let max = v
    for (let j = Math.max(0, i - 3); j <= Math.min(logits.length - 1, i + 3); j++) if (logits[j] > max) max = logits[j]
    if (v === max) out.push(i)
  }
  return out
}

/** deduplicate_peaks(width=1): runs of frames at most a frame apart become their running mean. */
export function dedupe(peaks: number[]): number[] {
  const result: number[] = []
  if (!peaks.length) return result
  let p = peaks[0]
  let c = 1
  for (let i = 1; i < peaks.length; i++) {
    const p2 = peaks[i]
    if (p2 - p <= 1) {
      c += 1
      p += (p2 - p) / c
    } else {
      result.push(p)
      p = p2
      c = 1
    }
  }
  result.push(p)
  return result
}

/** The minimal post-processing: beat and downbeat times in seconds. */
export function beatTimes(beatLogits: Float32Array, downbeatLogits: Float32Array): { beats: number[]; downbeats: number[] } {
  const beats = dedupe(peakFrames(beatLogits)).map(f => f / FPS)
  let downbeats = dedupe(peakFrames(downbeatLogits)).map(f => f / FPS)
  if (beats.length) {
    downbeats = downbeats.map(d => {
      let best = 0
      for (let i = 1; i < beats.length; i++) if (Math.abs(beats[i] - d) < Math.abs(beats[best] - d)) best = i
      return beats[best]
    })
  }
  downbeats = [...new Set(downbeats)].sort((a, b) => a - b)
  return { beats, downbeats }
}

// --- what Tracks does with them --------------------------------------------------------------------

export interface Bars {
  /** beats to a bar, at the song's tempo */
  perBar: number
  /** seconds from the start of the audio to its first downbeat */
  first: number
}

/** How strongly the downbeats must keep to a bar length for it to count: 1 when every downbeat is
 *  on a bar line, near 0 when they fall anywhere (the right length scores 0.74 or more on the test
 *  songs, a wrong one 0.26 or less). */
const HOLD = 0.5
/** How far a bar may be from a whole number of the song's beats and still count as one. */
const FIT = 0.15

/** The bars the downbeats (seconds) describe, counted in beats at the song's tempo `bpm`: the longest
 *  bar of 2 to 7 beats the downbeats keep to (bars of 8 at double the clip's tempo read as 4), and
 *  the first downbeat on its bar lines, past any stray one. 'none' when there are fewer than two
 *  downbeats or they keep to no bar length (beats that all sound alike have no bars to find);
 *  'off_tempo' when they come at a steady gap that is not a whole number of the song's beats, so the
 *  song is not at the clip's tempo. */
export function barsAt(downbeats: number[], bpm: number): Bars | 'none' | 'off_tempo' {
  if (downbeats.length < 2) return 'none'
  const pos = downbeats.map(d => (d * bpm) / 60) // in the song's beats
  for (let perBar = 7; perBar >= 2; perBar--) {
    let c = 0
    let s = 0
    for (const p of pos) {
      c += Math.cos((2 * Math.PI * p) / perBar)
      s += Math.sin((2 * Math.PI * p) / perBar)
    }
    if (Math.hypot(c, s) / pos.length < HOLD) continue
    // where the bar lines fall, and how far each downbeat is from one, in beats
    const line = (Math.atan2(s, c) / (2 * Math.PI)) * perBar
    const off = pos.map(p => Math.abs(p - line - perBar * Math.round((p - line) / perBar)))
    const i = off.findIndex(o => o <= 0.5)
    return { perBar, first: downbeats[i >= 0 ? i : off.indexOf(Math.min(...off))] }
  }
  const gaps = downbeats.slice(1).map((d, i) => d - downbeats[i]).sort((a, b) => a - b)
  const n = (gaps[(gaps.length - 1) >> 1] * bpm) / 60
  return n >= 1.5 && Math.abs(n - Math.round(n)) > FIT ? 'off_tempo' : 'none'
}
