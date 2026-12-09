// Lock-screen and headphone controls (Media Session): the song's name reaches
// the phone's lock screen, and play/pause/stop from there (or from a headphone
// button) drive the same transport the on-screen Play button drives. Quietly
// absent in a browser without the API; it never breaks playback.

import { track } from './analytics'

export type MediaAction = 'play' | 'pause' | 'stop'

// the narrow slice of the API this file touches, so tests can supply a plain
// object; the real navigator.mediaSession satisfies it as-is
export interface MediaMetadataLike {
  title: string
  artist: string
}

export interface MediaSessionLike {
  metadata: MediaMetadataLike | null
  playbackState: MediaSessionPlaybackState
  setActionHandler(action: MediaAction, handler: (() => void) | null): void
  // Safari renders the lock-screen transport only when it knows how long the
  // song is and where it stands (iOS 26 measured: without it, a card with the
  // name but no buttons)
  setPositionState?(state: MediaPositionState): void
}

export type MediaPosition = MediaPositionState

export interface NowPlayingDeps {
  session(): MediaSessionLike | undefined
  makeMetadata(title: string): MediaMetadataLike
  // drive the surface the way its own Play button would
  act(action: MediaAction): void
}

const ACTIONS: readonly MediaAction[] = ['play', 'pause', 'stop']

export class NowPlaying {
  private bound = false
  private title = ''

  constructor(private readonly deps: NowPlayingDeps) {}

  /** keep the lock screen in step with what's playing: the song's name, whether
   *  it is, and (when known) how far through it is */
  update(title: string, playing: boolean, position?: MediaPosition): void {
    const session = this.deps.session()
    if (!session) return
    try {
      session.playbackState = playing ? 'playing' : 'paused'
      this.bind(session)
      if (title !== this.title || session.metadata === null) {
        const metadata = this.deps.makeMetadata(title)
        this.title = title
        session.metadata = metadata
      }
      if (position && session.setPositionState) {
        try {
          session.setPositionState(position)
        } catch {
          // a browser that refuses the numbers still gets the name and the state
        }
      }
    } catch {
      // the lock screen must never break playback
    }
  }

  private bind(session: MediaSessionLike): void {
    if (this.bound) return
    this.bound = true
    for (const action of ACTIONS) {
      try {
        session.setActionHandler(action, () => {
          try {
            track('media_key', { action })
            this.deps.act(action)
          } catch {
            // acting on a key press must never break playback either
          }
        })
      } catch {
        // a browser without this one action simply doesn't get it
      }
    }
  }
}
