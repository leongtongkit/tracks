// Band-limited sample-rate conversion for the note and beat finders: a Kaiser-windowed sinc
// low-pass, read from a finely sampled table. It runs in the finders' workers, so every browser feeds
// the models the same 22,050 Hz audio (a browser's own playback resampler may not filter at all).
// The output length matches librosa's: ceil(length × to / from).

export interface LowPass {
  zeros: number // sinc zero crossings on each side of the centre
  beta: number // Kaiser window shape
  cutoff: number // the filter's half-gain point, as a share of the lower Nyquist frequency
}
/** The note finder's: about 80 dB of stop-band rejection, centred at 95 %. */
export const NOTE_FINDER: LowPass = { zeros: 16, beta: 8.6, cutoff: 0.95 }
/** soxr's "HQ" filter, which upstream Beat This! resamples with: flat to 91.3 % of the lower Nyquist
 *  frequency and 120 dB down from 100 % (so nothing above it folds back), linear phase. */
export const SOXR_HQ: LowPass = { zeros: 86, beta: 12.27, cutoff: 0.9568 }
const STEPS = 512 // table points per sinc zero crossing

function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
    if (term < sum * 1e-12) break
  }
  return sum
}

const tables = new Map<LowPass, Float64Array>()
function kernel(f: LowPass): Float64Array {
  let table = tables.get(f)
  if (table) return table
  const n = f.zeros * STEPS
  table = new Float64Array(n + 2)
  const norm = besselI0(f.beta)
  for (let i = 0; i <= n; i++) {
    const x = i / STEPS // in sinc periods
    const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
    const r = i / n
    table[i] = (sinc * besselI0(f.beta * Math.sqrt(Math.max(0, 1 - r * r)))) / norm
  }
  tables.set(f, table)
  return table
}

export function resample(x: Float32Array, from: number, to: number, filter: LowPass = NOTE_FINDER): Float32Array {
  if (from === to) return x.slice()
  const k = kernel(filter)
  const ratio = to / from
  const cutoff = Math.min(1, ratio) * filter.cutoff // in units of the input's Nyquist frequency
  const half = filter.zeros / cutoff // filter half-width in input samples
  const out = new Float32Array(Math.ceil(x.length * ratio))
  const scale = STEPS * cutoff
  for (let j = 0; j < out.length; j++) {
    const centre = j / ratio
    const lo = Math.max(0, Math.ceil(centre - half))
    const hi = Math.min(x.length - 1, Math.floor(centre + half))
    let sum = 0
    for (let i = lo; i <= hi; i++) {
      const pos = Math.abs(i - centre) * scale
      const p = Math.floor(pos)
      const frac = pos - p
      sum += x[i] * (k[p] + (k[p + 1] - k[p]) * frac)
    }
    out[j] = sum * cutoff
  }
  return out
}

/** librosa.load(mono=True): the mean of the channels */
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0].slice()
  const out = new Float32Array(channels[0].length)
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i]
  for (let i = 0; i < out.length; i++) out[i] /= channels.length
  return out
}
