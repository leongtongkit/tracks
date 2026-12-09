// Looper timing: the sample-exact math a seamless loop stands on. Pure
// functions only — the record flow, the seam test and the drift proof all
// measure through these, so the arithmetic is unit-tested to the frame.

// A record pass begins on a bar line: press while idle → the next bar at/after
// `beat`; the second press (or a fixed length) ends it on a bar line too.
// `fixedBars` set → the window is exactly that many bars from the start bar.
export function recordWindow(beat: number, barBeats: number, fixedBars?: number): { start: number; length: number } {
  const start = quantizeUp(beat, barBeats)
  if (fixedBars && fixedBars > 0) return { start, length: fixedBars * barBeats }
  return { start, length: barBeats } // open-ended: at least one bar, second press rounds up
}

// stop length for an open-ended pass: the second press at `beat` rounds UP to
// whole bars (a DJ finishing a gesture keeps the grid; the tail still belongs
// to the loop), minimum one bar
export function stopLength(beat: number, start: number, barBeats: number): number {
  const bars = Math.ceil((beat - start) / barBeats - 1e-9)
  return Math.max(1, bars) * barBeats
}

export function quantizeUp(beat: number, barBeats: number): number {
  if (barBeats <= 0) return beat
  return Math.ceil(beat / barBeats - 1e-9) * barBeats || 0 // normalise -0 → 0
}

// the loop's length in audio frames: bars × barBeats × seconds-per-beat ×
// sampleRate, rounded to the NEAREST whole frame (sub-frame residue is under
// one frame per loop; the seam fade absorbs it — see seamFade)
export function loopFrames(bars: number, barBeats: number, bpm: number, sampleRate: number): number {
  if (!(bars > 0) || !(barBeats > 0) || !(bpm > 0) || !(sampleRate > 0)) return 0
  return Math.round(bars * barBeats * (60 / bpm) * sampleRate)
}

export type StereoLayer = [Float32Array, Float32Array]

// overdub sums: every layer, elementwise, per channel. Layers are kept raw
// (unclamped, unfaded); summing the same stack twice is bit-identical, which is
// what bit-for-bit undo rebuilds from. Returns null when the stack is empty.
export function mixLayers(layers: readonly StereoLayer[]): StereoLayer | null {
  if (layers.length === 0) return null
  let frames = -1
  for (const [l] of layers) frames = Math.max(frames, l.length)
  const out: StereoLayer = [new Float32Array(frames), new Float32Array(frames)]
  for (const [l, r] of layers) {
    for (let i = 0; i < frames; i++) {
      out[0][i] += l[i] ?? 0
      out[1][i] += r[i] ?? 0
    }
  }
  return out
}

// clamp a mix into writable sample range (applied on the way into an
// AudioBuffer, never to the stored layers)
export function clampInto(target: Float32Array, src: Float32Array): void {
  for (let i = 0; i < target.length; i++) {
    const v = src[i] ?? 0
    target[i] = v > 1 ? 1 : v < -1 ? -1 : v
  }
}

// micro-fade across the loop seam: the envelope passes through zero exactly at
// the wrap point (equal-power curves, a few ms), so the loop never clicks no
// matter what the recorded material does at its edges. The dip is inaudible at
// the default few-ms fade. Applied to a MIX copy only — stored layers stay raw
// so undo rebuilds bit for bit.
export function seamFade(buf: StereoLayer, fade: number): void {
  const [l, r] = buf
  const n = l.length
  const f = Math.min(Math.floor(fade), Math.floor(n / 2))
  if (f <= 0) return
  for (let i = 0; i < f; i++) {
    const a = (i + 0.5) / f
    const out = Math.cos((a * Math.PI) / 2)
    const inc = Math.sin((a * Math.PI) / 2)
    l[n - f + i] *= out
    r[n - f + i] *= out
    l[i] *= inc
    r[i] *= inc
  }
}

// fold a longer capture into a loop's frame count: everything played across
// the loop's repeats sums into one lap (the audio face of note wrapping).
// `offsetFrames` is the loop's playing phase where the pass began — a lap
// played over the loop's second bar lands in the loop's second bar
export function foldLayer(layer: StereoLayer, frames: number, offsetFrames = 0): StereoLayer {
  const out: StereoLayer = [new Float32Array(frames), new Float32Array(frames)]
  const off = ((Math.round(offsetFrames) % frames) + frames) % frames
  for (let ch = 0; ch < 2; ch++) {
    const src = layer[ch]
    for (let i = 0; i < src.length; i++) out[ch][(off + i) % frames] += src[i]
  }
  return out
}

// drift check: given the frame positions where consecutive repeats of a loop
// begin in a rendered output, every gap must equal `loopF` frames exactly (a
// sample-accurate loop never moves; return the largest deviation in frames)
export function seamDrift(seamFrames: readonly number[], loopF: number): number {
  let worst = 0
  for (let i = 1; i < seamFrames.length; i++) {
    const gap = seamFrames[i] - seamFrames[i - 1]
    worst = Math.max(worst, Math.abs(gap - loopF))
  }
  return worst
}
