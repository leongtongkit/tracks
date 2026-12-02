// The live creature's pure parts: what a key does, the telemetry block's layout and the call lookup.
// Shared by LiveSinging (main thread) and the audio worklet, so it uses only APIs available in both.
import type { CreatureTelemetry } from '../../vendor/chimera/types'
import { creatureKeyHz } from './creature-format'

/** What `engine_set_creature` returns (CHIMERA's crates/chimera-wasm/src/lib.rs): names in the engine's own order. */
export interface CreatureInfo {
  id: string
  params: string[]
  calls: string[]
  tubes: { name: string; n: number }[]
  sources: string[]
}

/** The call's index in the engine's order, or -1 for an id this creature does not have. */
export function callIndex(info: CreatureInfo | null, id: string): number {
  return info ? info.calls.indexOf(id) : -1
}

/** Length of one telemetry block: gate, outRms, clock, call, the params, each tube's areas then rms, the sources. */
export function creatureTelemetryLength(c: CreatureInfo): number {
  return 4 + c.params.length + c.tubes.reduce((s, t) => s + 2 * t.n, 0) + c.sources.length
}

/** The site's decode (src/worklet/processor.ts): block = [gate, outRms, clock, callIndex (-1 none), params..., per tube n areas then n rms, sources...]. */
export function decodeCreatureTelemetry(b: ArrayLike<number>, c: CreatureInfo): CreatureTelemetry {
  const [gate, outRms, clock, call] = [b[0], b[1], b[2], b[3]]
  let o = 4
  const params: Record<string, number> = {}
  for (const k of c.params) params[k] = b[o++]
  const tubes: CreatureTelemetry['tubes'] = {}
  for (const t of c.tubes) {
    const areas = Float32Array.from({ length: t.n }, (_, i) => b[o + i]); o += t.n
    const rms = Float32Array.from({ length: t.n }, (_, i) => b[o + i]); o += t.n
    tubes[t.name] = { areas, rms }
  }
  const source: Record<string, number> = {}
  for (const k of c.sources) source[k] = b[o++]
  return { kind: 'creature', id: c.id, params, gate, outRms, clock, tubes, source, call: call >= 0 ? (c.calls[call] ?? null) : null }
}

/** What the keys know about the creature they play. */
export interface KeyContext {
  /** The call the keys play (absent = the held voice). */
  call?: string
  /** The creature's pitch control (role "pitch"), for mapping a key to Hz. */
  pitch?: { key: string; min: number; max: number }
  /** Breathe: the breath stays on with no key down. */
  hold: boolean
}

export interface KeyResult {
  /** The keys still down, oldest first. */
  held: number[]
  /** Set the pitch control to this Hz (the held voice). */
  pitchHz?: number
  /** Play this call, at this Hz when the creature has a pitch control. */
  playCall?: { id: string; hz?: number }
  /** The gate level to send. */
  gate: 0 | 1
}

/** The site's updateGate (store.ts): the breath is Breathe, or any held key unless the keys play a call (the call carries its own gate). */
export function creatureGate(held: readonly number[], ctx: Pick<KeyContext, 'call' | 'hold'>): 0 | 1 {
  const keysBreathe = !ctx.call
  return ctx.hold || (keysBreathe && held.length > 0) ? 1 : 0
}

const hzOf = (midi: number, ctx: KeyContext): number | undefined => (ctx.pitch ? creatureKeyHz(midi, ctx.pitch.min, ctx.pitch.max) : undefined)

/** The site's noteOn bestiary branch. */
export function creatureKeyDown(held: readonly number[], midi: number, ctx: KeyContext): KeyResult {
  const next = held.filter(m => m !== midi).concat(midi)
  const hz = hzOf(midi, ctx)
  return {
    held: next,
    ...(ctx.call ? { playCall: { id: ctx.call, ...(hz ? { hz } : {}) } } : hz ? { pitchHz: hz } : {}),
    gate: creatureGate(next, ctx),
  }
}

/** The site's noteOff: with the held voice, the pitch falls back to the last key still down (legato). */
export function creatureKeyUp(held: readonly number[], midi: number, ctx: KeyContext): KeyResult {
  const next = held.filter(m => m !== midi)
  const last = next[next.length - 1]
  const hz = last !== undefined && !ctx.call ? hzOf(last, ctx) : undefined
  return { held: next, ...(hz ? { pitchHz: hz } : {}), gate: creatureGate(next, ctx) }
}
