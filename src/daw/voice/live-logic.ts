import type { Gesture, Syllable } from '../../vendor/chimera/types'

export class SyllableCursor {
  private index = 0
  private key = ''
  seek(key: string, index: number): void {
    this.key = key
    this.index = Math.max(0, Math.trunc(index))
  }
  next(key: string, syllables: Syllable[], la: Syllable): Syllable {
    if (key !== this.key) { this.key = key; this.index = 0 }
    if (!syllables.length) return la
    return syllables[this.index++ % syllables.length]
  }
}

export function shiftGestures(gestures: Gesture[], pressTime: number): Gesture[] {
  if (!gestures.length) return []
  const delta = pressTime - Math.min(...gestures.map(g => g.t0))
  return gestures.map(g => ({ ...g, t0: g.t0 + delta, t1: g.t1 + delta }))
}

/** Schedule a new syllable at the engine clock and give it a release tag. */
export function scheduleSyllable(clock: number, gestures: Gesture[], tag: number, previousTag: number | null): { gestures: Gesture[]; release: number | null } {
  return { gestures: shiftGestures(gestures, clock).map(g => ({ ...g, tag })), release: previousTag }
}

export const fastEnough = (elapsed: number): boolean => elapsed < 500

/** Scale the fastest one-third-second render to one second. */
export const bestLiveBenchmark = (elapsed: readonly number[]): number => Math.min(...elapsed) * 3
