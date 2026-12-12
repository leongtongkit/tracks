// The voice cleaner's guard. The model is trained on noisy speech: on a take
// whose background is already near silent it can carve the voice itself away
// (measured: a clean sung note lost 8 to 104 dB, a quiet real take 10 to 27 dB),
// while on a genuinely noisy take it keeps the singing within about 2 dB. So
// the switch judges each take twice, from the audio alone:
//  - before the run: a take whose quietest stretches sit 60 dB or more under
//    its voice has no measurable noise to remove, and is left as recorded;
//  - after the run: on the frames where the voice stands clear of the noise
//    floor, the cleaned take must keep the voice's energy (the input's, less
//    the floor's) within MAX_VOICE_LOSS_DB, the spec's sung-level bar, or the
//    original is kept.
// Pure, so the tests check it directly.

const FRAME_SEC = 0.05
/** A take this far above its own floor has no noise worth removing. */
export const CLEAN_GAP_DB = 60
/** The spec's sung-level bar, enforced on every take. */
export const MAX_VOICE_LOSS_DB = 3
/** Frames this far above the floor carry the voice. */
const VOICED_DB = 6

/** Mean square of the channels' mono mix over 50 ms frames. */
export function frameEnergy(channels: Float32Array[], rate: number): Float64Array {
  const size = Math.max(1, Math.round(FRAME_SEC * rate))
  const n = Math.floor(channels[0]!.length / size)
  const out = new Float64Array(n)
  const k = 1 / channels.length
  for (let f = 0; f < n; f++) {
    let sum = 0
    for (let i = f * size; i < (f + 1) * size; i++) {
      let v = 0
      for (const ch of channels) v += ch[i]!
      v *= k
      sum += v * v
    }
    out[f] = sum / size
  }
  return out
}

const toDb = (e: number): number => 10 * Math.log10(e + 1e-20)

function percentile(sorted: Float64Array, p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))]!
}

/** The take's noise floor (its quietest tenth) and voice (its loudest
 *  twentieth), in dB of frame energy. */
export function takeLevels(energy: Float64Array): { floor: number, voice: number } {
  const levels = Float64Array.from(energy, toDb).sort()
  return { floor: percentile(levels, 0.1), voice: percentile(levels, 0.95) }
}

/** No measurable noise under the voice: nothing for the cleaner to do. */
export function alreadyClean(energy: Float64Array): boolean {
  if (energy.length === 0) return false
  const { floor, voice } = takeLevels(energy)
  return voice - floor >= CLEAN_GAP_DB
}

/** How much of the voice's energy the cleaned take kept, in dB (negative =
 *  lost), over the frames where the original's voice stands clear of its
 *  floor; null when no frame does (a take that is all noise). The two frame
 *  series cover the same time span (each at its own sample rate). */
export function voiceChangeDb(before: Float64Array, after: Float64Array): number | null {
  if (before.length === 0) return null
  const { floor } = takeLevels(before)
  const floorEnergy = 10 ** (floor / 10)
  let kept = 0
  let voice = 0
  const n = Math.min(before.length, after.length)
  for (let f = 0; f < n; f++) {
    if (toDb(before[f]!) < floor + VOICED_DB) continue
    voice += Math.max(0, before[f]! - floorEnergy)
    kept += after[f]!
  }
  if (voice <= 0) return null
  return toDb(kept) - toDb(voice)
}

/** Did the cleanup keep the voice, by the spec's bar? */
export function voiceKept(before: Float64Array, after: Float64Array): boolean {
  const change = voiceChangeDb(before, after)
  return change === null || change >= -MAX_VOICE_LOSS_DB
}
