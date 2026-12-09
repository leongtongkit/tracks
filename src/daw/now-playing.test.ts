import { beforeEach, describe, expect, test, vi } from 'vitest'
import { track } from './analytics'
import { NowPlaying, type MediaAction, type MediaMetadataLike, type MediaSessionLike } from './now-playing'

vi.mock('./analytics', () => ({ track: vi.fn() }))
beforeEach(() => { vi.clearAllMocks() })

// a plain object standing in for navigator.mediaSession
function fakeSession(quirks: { throwOnAction?: string[]; refusePosition?: boolean } = {}): MediaSessionLike & { handlers: Map<MediaAction, () => void>; positions: { duration: number; playbackRate: number; position: number }[] } {
  const handlers = new Map<MediaAction, () => void>()
  const positions: { duration: number; playbackRate: number; position: number }[] = []
  return {
    handlers,
    positions,
    metadata: null,
    playbackState: 'none',
    setActionHandler(action, handler) {
      if (quirks.throwOnAction?.includes(action)) throw new Error('unsupported action')
      if (handler) handlers.set(action, handler)
      else handlers.delete(action)
    },
    setPositionState(state: { duration: number; playbackRate: number; position: number }) {
      if (quirks.refusePosition) throw new Error('bad state')
      positions.push({ ...state })
    },
  }
}

function harness(quirks: { throwOnAction?: string[]; noSession?: boolean } = {}) {
  const session = quirks.noSession ? undefined : fakeSession(quirks)
  const acts: MediaAction[] = []
  const np = new NowPlaying({
    session: () => session,
    makeMetadata: title => ({ title, artist: 'Tracks' }) as MediaMetadataLike,
    act: action => acts.push(action),
  })
  return { np, session, acts }
}

describe('now playing (lock-screen controls)', () => {
  test('metadata carries the song name once it plays, and the state follows the transport', () => {
    const { np, session } = harness()
    np.update('Beach song', true)
    expect(session?.metadata).toEqual({ title: 'Beach song', artist: 'Tracks' })
    expect(session?.playbackState).toBe('playing')
    np.update('Beach song', false)
    expect(session?.playbackState).toBe('paused')
  })

  test('a rename while playing reaches the lock screen; the same name does not rebuild metadata', () => {
    const { session } = harness()
    const made: string[] = []
    const acts: MediaAction[] = []
    const np2 = new NowPlaying({
      session: () => session!,
      makeMetadata: title => { made.push(title); return { title, artist: 'Tracks' } },
      act: action => acts.push(action),
    })
    np2.update('First', true)
    np2.update('First', true)
    expect(made).toEqual(['First'])
    np2.update('Renamed', true)
    expect(made).toEqual(['First', 'Renamed'])
    expect(session?.metadata?.title).toBe('Renamed')
  })

  test('a media key reaches the surface, once the handlers are bound', () => {
    const { np, session, acts } = harness()
    np.update('Song', false)
    session?.handlers.get('play')!()
    session?.handlers.get('pause')!()
    session?.handlers.get('stop')!()
    expect(acts).toEqual(['play', 'pause', 'stop'])
  })

  test('a browser without one action still gets the others', () => {
    const { np, session, acts } = harness({ throwOnAction: ['stop'] })
    np.update('Song', true)
    session?.handlers.get('play')!()
    session?.handlers.get('pause')!()
    expect(acts).toEqual(['play', 'pause'])
    expect(session?.handlers.has('stop')).toBe(false)
  })

  test('no media session at all: quietly absent', () => {
    const { np, acts } = harness({ noSession: true })
    expect(() => np.update('Song', true)).not.to.throw()
    expect(acts).toEqual([])
  })

  test('a surface that throws on a key press does not break the handler', () => {
    const session = fakeSession()
    const np = new NowPlaying({
      session: () => session,
      makeMetadata: title => ({ title, artist: '' }),
      act: () => { throw new Error('surface broke') },
    })
    np.update('Song', true)
    expect(() => session.handlers.get('play')!()).not.to.throw()
  })

  test('a browser without MediaMetadata stays quiet', () => {
    const session = fakeSession()
    const np = new NowPlaying({
      session: () => session,
      makeMetadata: () => { throw new ReferenceError('MediaMetadata is not defined') },
      act: () => {},
    })
    expect(() => np.update('Song', true)).not.to.throw()
  })

  test('a media key is counted (media_key {action})', () => {
    const session = fakeSession()
    const np = new NowPlaying({ session: () => session, makeMetadata: t => ({ title: t, artist: '' }), act: () => {} })
    np.update('Song', true)
    session.handlers.get('pause')!()
    expect(track).toHaveBeenCalledWith('media_key', { action: 'pause' })
  })

  test('the song length and position reach the lock screen when known', () => {
    const { np, session } = harness()
    np.update('Song', true, { duration: 38, playbackRate: 1, position: 4 })
    expect(session?.positions).toEqual([{ duration: 38, playbackRate: 1, position: 4 }])
    np.update('Song', false) // unknown again: nothing new is written
    expect(session?.positions).toHaveLength(1)
  })

  test('a browser that refuses the numbers keeps the name and the state', () => {
    const session = fakeSession({ refusePosition: true })
    const np = new NowPlaying({ session: () => session, makeMetadata: t => ({ title: t, artist: '' }), act: () => {} })
    expect(() => np.update('Song', true, { duration: 38, playbackRate: 1, position: 0 })).not.to.throw()
    expect(session.playbackState).toBe('playing')
  })
})
