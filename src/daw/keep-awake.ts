// Keep the screen on while a song plays or records (Screen Wake Lock). The
// browser takes the lock back when the tab goes to the background, so it is
// asked for again when the tab comes back. Quietly absent where the API is
// missing; it never breaks playback.

import { track } from './analytics'

// the narrow slice of the API this file touches, so tests can supply a plain object
export interface WakeLockSentinelLike {
  readonly released: boolean
  release(): Promise<void>
  addEventListener(type: 'release', listener: () => void): void
}

export interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>
}

export interface KeepAwakeDeps {
  lock(): WakeLockLike | undefined
  visible(): boolean
}

export class KeepAwake {
  private sentinel: WakeLockSentinelLike | null = null
  private wanted = false
  private asking = false

  constructor(private readonly deps: KeepAwakeDeps) {}

  /** call whenever play/record state changes: true = a song is playing or recording */
  setActive(active: boolean): void {
    this.wanted = active
    if (active) this.hold()
    else this.drop()
  }

  /** the tab came back to the front: a lock the browser took back while hidden is asked for again */
  visibleAgain(): void {
    if (this.wanted) this.hold()
  }

  private hold(): void {
    if (this.asking || this.sentinel !== null) return
    const lock = this.deps.lock()
    if (!lock) return
    this.asking = true
    void lock.request('screen')
      .then(sentinel => {
        this.asking = false
        if (!this.wanted) {
          void sentinel.release().catch(() => {})
          return
        }
        this.sentinel = sentinel
        sentinel.addEventListener('release', () => this.lost(sentinel))
        track('wake_lock', { ok: 1 })
      })
      .catch(() => {
        this.asking = false
        track('wake_lock', { ok: 0 })
      })
  }

  // the browser let go of the lock (tab hidden, or the system took it)
  private lost(sentinel: WakeLockSentinelLike): void {
    if (this.sentinel === sentinel) this.sentinel = null
    if (this.wanted && this.deps.visible()) this.hold()
  }

  private drop(): void {
    const sentinel = this.sentinel
    this.sentinel = null
    if (sentinel !== null && !sentinel.released) void sentinel.release().catch(() => {})
  }
}
