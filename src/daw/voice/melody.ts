import type { KeySig, Note } from '../project'

/** A short, stepwise line in the project's scale, returning to its tonic. */
export function voiceMelody(key: KeySig, count: number, duration: number): Note[] {
  const scale = key.scale === 'minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]
  const tonic = 60 + key.root
  const degrees = [0, 1, 2, 1, 0, 1]
  return Array.from({ length: count }, (_, i) => ({
    start: i * duration, dur: duration, pitch: tonic + scale[i === count - 1 ? 0 : i === count - 2 ? 1 : degrees[i % degrees.length]], vel: 0.8,
  }))
}
