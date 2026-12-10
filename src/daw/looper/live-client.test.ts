import { describe, expect, it, vi } from 'vitest'
import { LiveOutbox } from './live-client'

describe('LiveOutbox', () => {
  it('drops the oldest regular move on overflow and logs it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const outbox = new LiveOutbox()
      for (let i = 0; i < 201; i++) outbox.add({ type: 'volume', value: i })
      const sent: Record<string, unknown>[] = []
      outbox.flush(message => sent.push(message))
      expect(sent).toHaveLength(200)
      expect(sent.map(message => message.value)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1))
      expect(error).toHaveBeenCalledTimes(1)
    } finally { error.mockRestore() }
  })

  it('retains the newest loop per slot and flushes moves before loops', () => {
    const outbox = new LiveOutbox()
    outbox.add({ type: 'loop', slot: 'a:0', version: 1 })
    outbox.add({ type: 'loop', slot: 'b:0', version: 1 })
    outbox.add({ type: 'volume', value: 2 })
    outbox.add({ type: 'loop', slot: 'a:0', version: 2 })
    const sent: Record<string, unknown>[] = []
    outbox.flush(message => sent.push(message))
    expect(sent).toEqual([
      { type: 'volume', value: 2 },
      { type: 'loop', slot: 'a:0', version: 2 },
      { type: 'loop', slot: 'b:0', version: 1 },
    ])
    outbox.flush(message => sent.push(message))
    expect(sent).toHaveLength(3)
  })
})
