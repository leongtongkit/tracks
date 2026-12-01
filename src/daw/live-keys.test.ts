import { describe, expect, it, vi } from 'vitest'
import { LiveKeysCounter } from './live-keys'

describe('live key counts', () => {
  it('waits for inactivity and flushes each input method once', () => {
    vi.useFakeTimers()
    let now = 0
    const send = vi.fn()
    const counter = new LiveKeysCounter(() => now, setTimeout, clearTimeout, send)
    counter.note('key')
    now = 10_000
    vi.advanceTimersByTime(10_000)
    counter.note('midi')
    counter.note('key')
    now = 29_999
    vi.advanceTimersByTime(19_999)
    expect(send).not.toHaveBeenCalled()
    now = 30_000
    vi.advanceTimersByTime(1)
    expect(send.mock.calls).toEqual([['key', 2], ['midi', 1]])
    counter.flush()
    expect(send).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('flushes pending notes immediately and resets the timer', () => {
    vi.useFakeTimers()
    const send = vi.fn()
    const counter = new LiveKeysCounter(() => Date.now(), setTimeout, clearTimeout, send)
    counter.note('midi')
    counter.flush()
    vi.advanceTimersByTime(20_000)
    expect(send.mock.calls).toEqual([['midi', 1]])
    vi.useRealTimers()
  })
})
