import { describe, expect, it, vi } from 'vitest'
import { beatAtTime, canWrite, deadlineReason, gateWindow, hashesMatch, listenerFull, nextDeadline, reanchorTempo, sha256, smoothOffset, timeAtBeat, type Move, type RoomMessage } from './room-protocol'
import { LiveRoom } from './live-room'

const moves: Move[] = [
  { type: 'loop', slot: 1, clipId: 'x', kind: 'keys', lengthBeats: 4, notes: [], seq: 1 },
  { type: 'loop', slot: 2, clipId: 'y', kind: 'audio', lengthBeats: 4, origBpm: 120, opusB64: 'AA==', seq: 2 },
  { type: 'launch', slot: 1, atBeat: 2, seq: 3 }, { type: 'stop', slot: 1, atBeat: 3, seq: 4 },
  { type: 'mute', slot: 1, on: true, seq: 5 }, { type: 'volume', slot: 1, v: 0.5, seq: 6 },
  { type: 'xfade', pos: 0.5, seq: 7 }, { type: 'filter', slot: 1, params: {}, seq: 8 },
  { type: 'tempo', bpm: 100, beat: 16, seq: 9 }, { type: 'meta', songName: 'song', scene: 1, listenersCap: 100, seq: 10 },
  { type: 'end', reason: 'done', seq: 11 },
]
const messages: (RoomMessage | { type: 'hello' } | { type: 'ping'; t: number })[] = [
  ...moves, { type: 'hello' }, { type: 'ping', t: 42 }, { type: 'pong', t: 42, doNow: 43 },
  { type: 'seed', stateSnapshot: {}, loops: moves.slice(0, 2), barClock: { doNow: 1, beat: 2, bpm: 120 }, roomEndsAt: 3 },
  { type: 'listeners', n: 2 }, { type: 'ended', reason: 'done' }, { type: 'full' },
]
describe('room protocol', () => {
  it('round trips every message type', () => { for (const message of messages) expect(JSON.parse(JSON.stringify(message))).toEqual(message) })
  it('maps beats to time and reanchors tempo', () => {
    expect(beatAtTime(5000, 1000, 0, 120)).toBe(8)
    expect(timeAtBeat(8, 1000, 0, 120)).toBe(5000)
    const anchor = reanchorTempo(5000, 1000, 0, 120, 60)
    expect(beatAtTime(9000, anchor.anchorTime, anchor.anchorBeat, anchor.bpm)).toBe(12)
    expect(smoothOffset(null, 1000, 1100, 1070)).toBe(20)
    expect(smoothOffset(20, 1000, 1100, 1080)).toBe(22)
  })
  it('enforces caps, deadlines, roles, and the sliding window', async () => {
    expect(listenerFull(99)).toBe(false); expect(listenerFull(100)).toBe(true)
    expect(deadlineReason(119999, 0, 0, false)).toBeNull()
    expect(deadlineReason(120000, 0, 0, false)).toBe('performer never joined')
    expect(deadlineReason(120000, 0, 0, true)).toBe('performer disconnected')
    expect(deadlineReason(7200000, 0, null, true)).toBe('room expired')
    expect(nextDeadline(0, 1000)).toBe(121000)
    expect(gateWindow([0, 1, 3599999, 3600001], 3600000)).toEqual([1, 3599999])
    expect(canWrite('listener', 'launch')).toBe(false); expect(canWrite('performer', 'launch')).toBe(true)
    expect(canWrite('pending', 'hello')).toBe(true); expect(canWrite('listener', 'ping')).toBe(true)
    expect(canWrite('performer', 'ping')).toBe(true); expect(canWrite('performer', 'hello')).toBe(false)
    const hash = await sha256('secret'); expect(hashesMatch(hash, await sha256('secret'))).toBe(true)
    expect(hashesMatch(hash, await sha256('wrong'))).toBe(false); expect(hashesMatch(undefined, hash)).toBe(false)
  })
  it('deletes all persisted state when the first-connect alarm expires', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0)
    try {
      const data = new Map<string, unknown>()
      const storage = {
        get: async <T>(key: string) => data.get(key) as T | undefined,
        put: async (key: string, value: unknown) => { data.set(key, value) },
        list: async <T>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
        deleteAll: async () => { data.clear() }, setAlarm: async (_time: number) => {},
      }
      const room = new LiveRoom({ storage, getWebSockets: () => [], acceptWebSocket: () => {}, blockConcurrencyWhile: async fn => fn() })
      const response = await room.fetch(new Request('https://room/init', { method: 'POST', body: JSON.stringify({ tokenHash: await sha256('secret') }) }))
      expect(response.status).toBe(201); await storage.put('loop:1', { payload: 'data' })
      vi.setSystemTime(120000); await room.alarm(); expect(data.size).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
