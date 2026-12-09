import { beforeEach, describe, expect, test, vi } from 'vitest'
import { track } from './analytics'
import { KeepAwake, type WakeLockSentinelLike } from './keep-awake'

vi.mock('./analytics', () => ({ track: vi.fn() }))
beforeEach(() => { vi.clearAllMocks() })

function fakeSentinel(): WakeLockSentinelLike & { releaseCalls: number } {
  let released = false
  const listeners: (() => void)[] = []
  const s = {
    releaseCalls: 0,
    get released() { return released },
    release() {
      s.releaseCalls++
      released = true
      for (const fn of listeners) fn()
      return Promise.resolve()
    },
    addEventListener(_type: 'release', listener: () => void) { listeners.push(listener) },
  }
  return s
}

function harness(quirks: { fail?: boolean; noLock?: boolean; visible?: boolean } = {}) {
  const sentinels: ReturnType<typeof fakeSentinel>[] = []
  const lock = quirks.noLock ? undefined : {
    request: () => quirks.fail
      ? Promise.reject(new Error('not allowed'))
      : Promise.resolve((sentinels.push(fakeSentinel()), sentinels[sentinels.length - 1])),
  }
  const ka = new KeepAwake({ lock: () => lock, visible: () => quirks.visible ?? true })
  return { ka, sentinels }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve() }

describe('keep awake (screen wake lock)', () => {
  test('held while a song plays, released on stop', async () => {
    const { ka, sentinels } = harness()
    ka.setActive(true)
    await settle()
    expect(sentinels).toHaveLength(1)
    expect(sentinels[0].released).toBe(false)
    ka.setActive(false)
    await settle()
    expect(sentinels[0].released).toBe(true)
    expect(track).toHaveBeenCalledWith('wake_lock', { ok: 1 })
  })

  test('asking again is a no-op while the lock is held', async () => {
    const { ka, sentinels } = harness()
    ka.setActive(true)
    ka.setActive(true)
    await settle()
    expect(sentinels).toHaveLength(1)
  })

  test('a lock the browser takes back is asked for again while visible', async () => {
    const { ka, sentinels } = harness()
    ka.setActive(true)
    await settle()
    sentinels[0].release() // the browser lets go (tab hidden)
    await settle()
    expect(sentinels).toHaveLength(2)
    expect(sentinels[1].released).toBe(false)
  })

  test('a lock lost while hidden is asked for again when the tab comes back', async () => {
    const h = harness({ visible: false })
    h.ka.setActive(true)
    await settle()
    h.sentinels[0].release() // hidden: no re-request now
    await settle()
    expect(h.sentinels).toHaveLength(1)
    h.ka.visibleAgain()
    await settle()
    expect(h.sentinels).toHaveLength(2)
  })

  test('a refused lock is counted and stays quiet', async () => {
    const { ka, sentinels } = harness({ fail: true })
    ka.setActive(true)
    await settle()
    expect(sentinels).toHaveLength(0)
    expect(track).toHaveBeenCalledWith('wake_lock', { ok: 0 })
  })

  test('no wake lock API at all: quietly absent, nothing counted', async () => {
    const { ka, sentinels } = harness({ noLock: true })
    ka.setActive(true)
    await settle()
    expect(sentinels).toHaveLength(0)
    expect(track).not.toHaveBeenCalled()
  })

  test('a play request that resolves after the song stopped releases its lock at once', async () => {
    let resolveRequest!: (s: WakeLockSentinelLike) => void
    const sentinel = fakeSentinel()
    const ka = new KeepAwake({
      lock: () => ({ request: () => new Promise<WakeLockSentinelLike>(resolve => { resolveRequest = resolve }) }),
      visible: () => true,
    })
    ka.setActive(true)
    ka.setActive(false) // stopped before the browser answered
    resolveRequest(sentinel)
    await settle()
    expect(sentinel.released).toBe(true)
  })
})
