// iOS Safari shows lock-screen controls only to a page that plays a real
// media element; a page that sings through Web Audio alone gets nothing there
// (measured on iOS 26 Safari: metadata alone, no controls). The smallest way
// to also be such a page is a looped element of pure silence, built in memory
// (16 KB, no request), kept out of the DOM, in step with the transport.

export class SilentTrack {
  private el: HTMLAudioElement | null = null
  private started = false

  /** called when the element itself settles (async play/pause events) —
   *  engines derive the media session's state from the element on those
   *  events, so the session is written again then; the handler must re-assert
   *  the surface's own state, not the element's */
  constructor(private readonly onSettle?: () => void) {}

  /** call when the song starts; safe to call again while it plays */
  start(): void {
    try {
      this.el ??= this.make()
      if (!this.started) {
        this.started = true
        void this.el.play()
          .then(() => {
            // a stop that landed while the element was still loading cancels
            // the play intent — the engine would start it (and the session)
            // after the song is already over
            if (!this.started) this.pauseNow()
          })
          .catch(() => { this.started = false })
      }
    } catch {
      // a missing workaround must never break playback
    }
  }

  private pauseNow(): void {
    try { this.el?.pause() } catch { /* never break playback */ }
  }

  /** call when the song stops */
  stop(): void {
    this.started = false
    this.pauseNow()
  }

  private make(): HTMLAudioElement {
    const el = new Audio(URL.createObjectURL(new Blob([silentWavBytes()], { type: 'audio/wav' })))
    el.loop = true
    el.setAttribute('playsinline', '') // iOS plays it without going fullscreen
    el.addEventListener('play', () => this.onSettle?.())
    el.addEventListener('pause', () => this.onSettle?.())
    // an engine can start the element after a stop that landed while it was
    // still loading (the play intent outlives the pause): kill any late start
    // the moment it happens, so the session is not held at playing forever
    for (const late of ['canplay', 'playing']) {
      el.addEventListener(late, () => {
        if (!this.started) this.pauseNow()
      })
    }
    return el
  }
}

// one second of 8 kHz 16-bit mono silence, wrapped in the smallest valid WAV
export function silentWavBytes(): ArrayBuffer {
  const rate = 8000
  const samples = rate
  const bytes = new ArrayBuffer(44 + samples * 2)
  const view = new DataView(bytes)
  const write = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  write(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, samples * 2, true)
  return bytes
}
