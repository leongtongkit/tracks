// Live-room wire protocol shared by the studio performer client, listener page, and room DO.

export type Slot = string | number
export type Move =
  | { type: 'loop'; slot: Slot; clipId: string; lengthBeats: number; origBpm: number; format: 'opus' | 'm4a'; b64: string; seq: number }
  | { type: 'launch' | 'stop'; slot: Slot; atBeat: number; seq: number }
  | { type: 'mute'; slot: Slot; on: boolean; seq: number }
  | { type: 'volume'; slot: Slot; v: number; seq: number }
  | { type: 'echo'; slot: Slot; send: number; seq: number }
  | { type: 'xfade'; pos: number; seq: number }
  | { type: 'filter'; slot: Slot; params: Record<string, unknown>; seq: number }
  | { type: 'tempo'; bpm: number; beat: number; seq: number; doNow?: number }
  | { type: 'meta'; songName: string; scene: number; listenersCap: number; seq: number }
  | { type: 'end'; reason: string; seq: number }
export type ListenerMessage = { type: 'hello' } | { type: 'ping'; t: number }
export type RoomMessage = Move | { type: 'seed'; stateSnapshot: Record<string, unknown>; loops: Move[]; barClock: { doNow: number; beat: number; bpm: number }; roomEndsAt: number } | { type: 'listeners'; n: number } | { type: 'ended'; reason: string } | { type: 'full' } | { type: 'pong'; t: number; doNow: number }
export type Role = 'performer' | 'listener' | 'pending'
export const FIRST_CONNECT_MS = 120_000
export const HARD_CAP_MS = 7_200_000
export const LISTENER_CAP = 100
// The wire unit is QUARTER-NOTE BEATS everywhere (never bars: bar length depends on the
// song's time signature, which only the clients know). anchorBeat is in beats.
export const beatAtTime = (time: number, anchorTime: number, anchorBeat: number, bpm: number) => anchorBeat + (time - anchorTime) * bpm / 60_000
export const timeAtBeat = (beat: number, anchorTime: number, anchorBeat: number, bpm: number) => anchorTime + (beat - anchorBeat) * 60_000 / bpm
export const reanchorTempo = (time: number, anchorTime: number, anchorBeat: number, bpm: number, nextBpm: number) => ({ anchorTime: time, anchorBeat: beatAtTime(time, anchorTime, anchorBeat, bpm), bpm: nextBpm })
/** one ping's reading of the room clock: room time less this page's at the round trip's midpoint, and how long the round trip took */
export type ClockSample = { offset: number; rtt: number }
export const clockSample = (sent: number, received: number, server: number): ClockSample => ({ offset: server - (sent + received) / 2, rtt: received - sent })
/**
 * The room clock from the last few pings: the quickest round trip's reading. A slow reply (a busy
 * or background tab, a queued packet) most likely spent its delay on one leg, which moves the
 * midpoint; an average would let every slow reply move the clock, and the beat grid with it.
 */
export const bestOffset = (samples: readonly ClockSample[]) => samples.reduce((best, sample) => sample.rtt < best.rtt ? sample : best).offset
export const canWrite = (role: Role, type: string) => role === 'performer' ? type !== 'hello' : type === 'hello' || type === 'ping'
export const hashesMatch = (stored: string | undefined, supplied: string) => {
  if (!stored || stored.length !== supplied.length) return false
  let difference = 0
  for (let i = 0; i < stored.length; i++) difference |= stored.charCodeAt(i) ^ supplied.charCodeAt(i)
  return difference === 0
}
export const listenerFull = (count: number) => count >= LISTENER_CAP
export const deadlineReason = (now: number, created: number, goneAt: number | null, joined: boolean): string | null => now >= created + HARD_CAP_MS ? 'room expired' : goneAt !== null && now >= goneAt + FIRST_CONNECT_MS ? (joined ? 'performer disconnected' : 'performer never joined') : null
export const nextDeadline = (created: number, goneAt: number | null) => Math.min(created + HARD_CAP_MS, goneAt === null ? Infinity : goneAt + FIRST_CONNECT_MS)
export const gateWindow = (timestamps: number[], now: number) => timestamps.filter(t => t > now - 3_600_000 && t <= now)
export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}
