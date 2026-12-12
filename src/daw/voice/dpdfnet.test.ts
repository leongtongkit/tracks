// The voice cleaner's acceptance gate, the spec's exit bar: a known sung
// signal mixed with fan and room noise goes in; noise-only stretches must
// drop by at least 10 dB, and the sung note must stay within 20 cents and
// 3 dB of the clean original (the probe record's measured margins on this
// exact signal: 61/63 dB noise drop, -0.2 cents, -0.4 dB). Then the quiet
// takes: the model carves a near-silent take's voice away, so the guard
// (cleanup-guard.ts) must refuse those, and keep a lightly noisy one.
// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import * as ort from 'onnxruntime-web'
import { beforeAll, describe, expect, it } from 'vitest'
import { createCleaner, SAMPLE_RATE } from './dpdfnet'
import { alreadyClean, frameEnergy, voiceChangeDb, voiceKept } from './cleanup-guard'

const SR = SAMPLE_RATE

// the formant "ah" from the probe: a glottal 1/h^1.4 train through the three
// 'ah' formants, with vibrato — the shape a speech-trained denoiser expects
function sungAh(f0: number, seconds: number): Float32Array {
  const n = Math.floor(SR * seconds)
  const t = new Float64Array(n)
  for (let i = 0; i < n; i++) t[i] = i / SR
  const cents = new Float64Array(n)
  const inst = new Float64Array(n)
  const phase = new Float64Array(n)
  let acc = 0
  for (let i = 0; i < n; i++) {
    cents[i] = 35 * Math.sin(2 * Math.PI * 5.2 * t[i])
    inst[i] = f0 * 2 ** (cents[i] / 1200)
    acc += (2 * Math.PI * inst[i]) / SR
    phase[i] = acc
  }
  const src = new Float64Array(n)
  let peak = 0
  for (let h = 1; h < 60 && f0 * h <= SR / 2 - 100; h++) {
    for (let i = 0; i < n; i++) {
      src[i] += Math.sin(h * phase[i]) / h ** 1.4
      peak = Math.max(peak, Math.abs(src[i]))
    }
  }
  for (let i = 0; i < n; i++) src[i] /= peak || 1
  const out = new Float64Array(n)
  for (const [fc, q, gain] of [[730, 8, 1.0], [1090, 10, 0.55], [2440, 12, 0.25]] as const) {
    const w0 = (2 * Math.PI * fc) / SR
    const r = 1 - w0 / (2 * q)
    const a1 = 2 * r * Math.cos(w0)
    const a2 = -(r * r)
    let y1 = 0, y2 = 0
    for (let i = 0; i < n; i++) {
      const y = src[i] + a1 * y1 + a2 * y2
      y2 = y1
      y1 = y
      out[i] += gain * (1 - r) * y
    }
  }
  let peak2 = 0
  for (let i = 0; i < n; i++) peak2 = Math.max(peak2, Math.abs(out[i]))
  for (let i = 0; i < n; i++) {
    out[i] /= peak2 || 1
    const env = Math.min(1, Math.min(t[i] / 0.15, (seconds - t[i]) / 0.25))
    out[i] *= Math.max(0, env)
  }
  return Float32Array.from(out)
}

// fan + room tone: lowpassed white noise plus a broadband floor (seeded)
function fanNoise(seconds: number): Float32Array {
  const n = Math.floor(SR * seconds)
  let seed = 20261212
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x40000000 - 0.5
  }
  const white = new Float32Array(n)
  const room = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    white[i] = rand()
    room[i] = rand() * 0.15
  }
  const a = Math.exp((-2 * Math.PI * 800) / SR)
  const out = new Float32Array(n)
  let acc = 0
  for (let i = 0; i < n; i++) {
    acc = (1 - a) * white[i] + a * acc
    out[i] = acc + room[i]
  }
  return out
}

const head = Math.floor(SR * 1.5)
const tail = Math.floor(SR * 1.5)
const note = sungAh(220, 3)

function buildMix(): { mix: Float32Array, clean: Float32Array } {
  const clean = new Float32Array(head + note.length + tail)
  clean.set(note, head)
  const noise = fanNoise(clean.length / SR)
  let noisePeak = 0
  for (let i = 0; i < noise.length; i++) noisePeak = Math.max(noisePeak, Math.abs(noise[i]))
  let notePeak = 0
  for (let i = 0; i < note.length; i++) notePeak = Math.max(notePeak, Math.abs(note[i]))
  const gain = notePeak / (noisePeak || 1)
  const mix = new Float32Array(clean.length)
  let peak = 0
  for (let i = 0; i < clean.length; i++) {
    mix[i] = clean[i] + noise[i] * gain
    peak = Math.max(peak, Math.abs(mix[i]))
  }
  const scale = peak * 1.05
  for (let i = 0; i < clean.length; i++) {
    mix[i] /= scale
    clean[i] /= scale
  }
  return { mix, clean }
}

const realFetch = globalThis.fetch
beforeAll(() => {
  // @ts-ignore test-local asset serving
  globalThis.fetch = async (url: RequestInfo | URL): Promise<Response> => {
    if (String(url) === 'https://dpdf.local/model.onnx') {
      const b = readFileSync('src/vendor/dpdfnet/dpdfnet2_48khz_hr.onnx')
      return new Response(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
    }
    return realFetch(url)
  }
})

const rmsDb = (x: Float32Array, from: number, to: number): number => {
  let sum = 0
  for (let i = from; i < to; i++) sum += x[i]! * x[i]!
  return 20 * Math.log10(Math.sqrt(sum / (to - from)) + 1e-12)
}

/** FFT-peak f0 with parabolic refinement, over one 4096-sample window. */
function f0(x: Float32Array, off: number): number {
  const n = 4096
  const seg = new Float64Array(n)
  for (let i = 0; i < n; i++) seg[i] = x[off + i]!
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
    re[i] = seg[i] * w
  }
  let size = 1
  while (size < n) size <<= 1 // n is a power of two
  const rev = new Uint32Array(size)
  const bits = Math.log2(size)
  for (let i = 0; i < size; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
    rev[i] = r
  }
  for (let i = 0; i < size; i++) {
    const j = rev[i]!
    if (j > i) {
      let t = re[i]!
      re[i] = re[j]!
      re[j] = t
      t = im[i]!
      im[i] = im[j]!
      im[j] = t
    }
  }
  for (let s = 2; s <= size; s <<= 1) {
    const half = s >> 1
    const step = size / s
    for (let start = 0; start < size; start += s) {
      for (let k = 0; k < half; k++) {
        const i0 = start + k
        const i1 = i0 + half
        const c = Math.cos((2 * Math.PI * k * step) / size)
        const d = -Math.sin((2 * Math.PI * k * step) / size)
        const tr = re[i1]! * c - im[i1]! * d
        const ti = re[i1]! * d + im[i1]! * c
        re[i1] = re[i0]! - tr
        im[i1] = im[i0]! - ti
        re[i0] = re[i0]! + tr
        im[i0] = im[i0]! + ti
      }
    }
  }
  const bins = size / 2 + 1
  let best = 1
  for (let k = 1; k < bins; k++) {
    if (Math.hypot(re[k]!, im[k]!) > Math.hypot(re[best]!, im[best]!)) best = k
  }
  const a = Math.hypot(re[best - 1]!, im[best - 1]!)
  const b = Math.hypot(re[best]!, im[best]!)
  const c = Math.hypot(re[best + 1]!, im[best + 1]!)
  const d = (0.5 * (a - c)) / (a - 2 * b + c + 1e-12)
  return ((best + d) * SR) / size
}

describe('the DPDFNet voice cleaner', () => {
  it('keeps a sung note while dropping the noise (the spec bar)', { timeout: 120000 }, async () => {
    const { mix, clean } = buildMix()
    const cleaner = createCleaner(ort, { url: 'https://dpdf.local/model.onnx', sha256: '7f0575a5cec0ba4ffd8f8bd657e06d007e4ccdd955d76faab922b9d3291dc14b' })
    const { channels } = await cleaner.clean([mix], SR)
    const y = channels[0]!
    const noteStart = head
    const noteEnd = head + note.length
    const dropHead = rmsDb(mix, 0, head) - rmsDb(y, 0, head)
    const dropTail = rmsDb(mix, mix.length - tail, mix.length) - rmsDb(y, y.length - tail, y.length)
    expect(dropHead).toBeGreaterThanOrEqual(10)
    expect(dropTail).toBeGreaterThanOrEqual(10)
    const off = head + Math.floor(SR * 0.3)
    const cents = 1200 * Math.log2(f0(y, off) / f0(clean, off))
    expect(Math.abs(cents)).toBeLessThanOrEqual(20)
    const level = rmsDb(y, noteStart, noteEnd) - rmsDb(clean, noteStart, noteEnd)
    expect(Math.abs(level)).toBeLessThanOrEqual(3)
    await cleaner.dispose()
  })
})

/** The sung note between 1.5 s stretches, with the fan `underDb` below the
 *  note's own level (RMS), or no noise at all. */
function takeWith(underDb: number | null): { mix: Float32Array, clean: Float32Array } {
  const clean = new Float32Array(head + note.length + tail)
  for (let i = 0; i < note.length; i++) clean[head + i] = note[i]! * 0.5
  const mix = Float32Array.from(clean)
  if (underDb !== null) {
    const noise = fanNoise(clean.length / SR)
    const rms = (x: Float32Array, a: number, b: number): number => {
      let s = 0
      for (let i = a; i < b; i++) s += x[i]! * x[i]!
      return Math.sqrt(s / (b - a))
    }
    const g = (rms(clean, head, head + note.length) * 10 ** (-underDb / 20)) / rms(noise, 0, noise.length)
    for (let i = 0; i < mix.length; i++) mix[i]! += noise[i]! * g
  }
  return { mix, clean }
}

describe('quiet takes and the guard', () => {
  const run = async (mix: Float32Array): Promise<Float32Array> => {
    const cleaner = createCleaner(ort, { url: 'https://dpdf.local/model.onnx', sha256: '7f0575a5cec0ba4ffd8f8bd657e06d007e4ccdd955d76faab922b9d3291dc14b' })
    const { channels } = await cleaner.clean([mix], SR)
    await cleaner.dispose()
    return channels[0]!
  }
  const sungLevel = (y: Float32Array, clean: Float32Array): number =>
    rmsDb(y, head, head + note.length) - rmsDb(clean, head, head + note.length)

  it('keeps the sung note within the bar with the fan 20 dB under the voice, and the guard keeps the result', { timeout: 120000 }, async () => {
    const { mix, clean } = takeWith(20)
    const y = await run(mix)
    expect(Math.abs(sungLevel(y, clean))).toBeLessThanOrEqual(3)
    const off = head + Math.floor(SR * 0.3)
    expect(Math.abs(1200 * Math.log2(f0(y, off) / f0(clean, off)))).toBeLessThanOrEqual(20)
    expect(rmsDb(mix, 0, head) - rmsDb(y, 0, head)).toBeGreaterThanOrEqual(10)
    const before = frameEnergy([mix], SR)
    expect(alreadyClean(before)).toBe(false)
    expect(voiceKept(before, frameEnergy([y], SR))).toBe(true)
  })

  it('a take with no noise at all: the model would carve the voice away, so the guard leaves it as recorded before any run', { timeout: 120000 }, async () => {
    const { mix, clean } = takeWith(null)
    const before = frameEnergy([mix], SR)
    expect(alreadyClean(before), 'no measurable noise floor: refused up front').toBe(true)
    // why: the model's own output fails the 3 dB bar on this take (measured -104 dB)
    const y = await run(mix)
    expect(sungLevel(y, clean)).toBeLessThan(-3)
    expect(voiceKept(before, frameEnergy([y], SR)), 'the after-run check refuses it too').toBe(false)
  })

  it('a take with the fan 40 dB under: the voice stands clear of a real floor, the model cuts it past the bar, and the after-run check catches it', { timeout: 120000 }, async () => {
    const { mix, clean } = takeWith(40)
    const before = frameEnergy([mix], SR)
    expect(alreadyClean(before)).toBe(false)
    const y = await run(mix)
    const lost = sungLevel(y, clean)
    expect(lost).toBeLessThan(-3) // measured -16 dB
    const change = voiceChangeDb(before, frameEnergy([y], SR))!
    expect(Math.abs(change - lost), 'the guard reads the loss from the audio alone').toBeLessThan(0.5)
    expect(voiceKept(before, frameEnergy([y], SR))).toBe(false)
  })
})
