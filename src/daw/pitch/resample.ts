// Band-limited sample-rate conversion for the note finder: a Kaiser-windowed sinc low-pass,
// read from a finely sampled table. It runs in the note finder's worker, so every browser feeds
// the model the same 22,050 Hz audio (a browser's own playback resampler may not filter at all).
// The output length matches librosa's: ceil(length × to / from).

const ZEROS = 16 // sinc zero crossings on each side of the centre
const BETA = 8.6 // Kaiser window shape: about 80 dB of stop-band rejection
const PASS = 0.95 // pass band, as a share of the lower Nyquist frequency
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

let table: Float64Array | null = null
function kernel(): Float64Array {
  if (table) return table
  const n = ZEROS * STEPS
  table = new Float64Array(n + 2)
  const norm = besselI0(BETA)
  for (let i = 0; i <= n; i++) {
    const x = i / STEPS // in sinc periods
    const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
    const r = i / n
    table[i] = (sinc * besselI0(BETA * Math.sqrt(Math.max(0, 1 - r * r)))) / norm
  }
  return table
}

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x.slice()
  const k = kernel()
  const ratio = to / from
  const cutoff = Math.min(1, ratio) * PASS // in units of the input's Nyquist frequency
  const half = ZEROS / cutoff // filter half-width in input samples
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
