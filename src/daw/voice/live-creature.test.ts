import { describe, expect, it, vi } from 'vitest'
import { callIndex, creatureGate, creatureKeyDown, creatureKeyUp, creatureTelemetryLength, decodeCreatureTelemetry, type CreatureInfo, type KeyContext } from './creature-keys'
import { creatureKeyHz } from './creature-format'

vi.mock('../../vendor/chimera/chimera', () => ({
  call: vi.fn(() => ({ creatures: [{ id: 'seal', params: [{ key: 'pitch', label: 'Pitch', min: 40, max: 6000, default: 900, role: 'pitch' }], calls: [] }] })),
  chimeraModule: vi.fn(), initChimera: vi.fn(),
}))
vi.mock('./renderer', () => ({ liveBenchmark: vi.fn().mockResolvedValue(1), syllablesForWords: vi.fn() }))

import { LiveSinging } from './live'

const info: CreatureInfo = { id: 'seal', params: ['pitch', 'pulse'], calls: ['trill', 'zap'], tubes: [{ name: 'trachea', n: 3 }, { name: 'oral', n: 2 }], sources: ['glottis'] }

describe('creature telemetry decode', () => {
  it('reads the site layout: gate, outRms, clock, call, params, per tube areas then rms, sources', () => {
    const block = new Float32Array([1, 0.25, 3.5, 1, 900, 0.6, /* trachea */ 1, 2, 3, 10, 20, 30, /* oral */ 4, 5, 40, 50, /* sources */ 0.7])
    expect(block.length).toBe(creatureTelemetryLength(info))
    const t = decodeCreatureTelemetry(block, info)
    expect(t).toMatchObject({ kind: 'creature', id: 'seal', gate: 1, outRms: 0.25, clock: 3.5, call: 'zap', params: { pitch: 900, pulse: expect.closeTo(0.6, 5) } })
    expect([...t.tubes.trachea.areas]).toEqual([1, 2, 3])
    expect([...t.tubes.trachea.rms]).toEqual([10, 20, 30])
    expect([...t.tubes.oral.areas]).toEqual([4, 5])
    expect([...t.tubes.oral.rms]).toEqual([40, 50])
    expect(t.source.glottis).toBeCloseTo(0.7, 5)
  })
  it('call index -1 is no call', () => {
    const block = new Float64Array(creatureTelemetryLength(info)).fill(0)
    block[3] = -1
    expect(decodeCreatureTelemetry(block, info).call).toBeNull()
  })
})

describe('call lookup', () => {
  it('maps ids to the engine order and an unknown id to -1', () => {
    expect(callIndex(info, 'zap')).toBe(1)
    expect(callIndex(info, 'nope')).toBe(-1)
    expect(callIndex(null, 'zap')).toBe(-1)
  })
})

describe('key and gate rules (the site table)', () => {
  const pitch = { key: 'pitch', min: 40, max: 6000 }
  const hz = (m: number) => creatureKeyHz(m, 40, 6000)
  const held: KeyContext = { pitch, hold: false }

  it('no call: first key sets the pitch and opens the gate', () => {
    const r = creatureKeyDown([], 60, held)
    expect(r).toEqual({ held: [60], pitchHz: hz(60), gate: 1 })
  })
  it('no call: a second key moves the pitch, the gate stays 1', () => {
    const r = creatureKeyDown([60], 64, held)
    expect(r).toEqual({ held: [60, 64], pitchHz: hz(64), gate: 1 })
  })
  it('no call: releasing one of two puts the pitch back on the other', () => {
    const r = creatureKeyUp([60, 64], 64, held)
    expect(r).toEqual({ held: [60], pitchHz: hz(60), gate: 1 })
  })
  it('release of the last key closes the gate unless Breathe', () => {
    expect(creatureKeyUp([60], 60, held)).toEqual({ held: [], gate: 0 })
    expect(creatureKeyUp([60], 60, { ...held, hold: true })).toEqual({ held: [], gate: 1 })
  })
  it('with a call: a key plays the call at Hz and the gate is unchanged (0 unless Breathe)', () => {
    expect(creatureKeyDown([], 60, { ...held, call: 'zap' })).toEqual({ held: [60], playCall: { id: 'zap', hz: hz(60) }, gate: 0 })
    expect(creatureKeyDown([], 60, { ...held, call: 'zap', hold: true }).gate).toBe(1)
    expect(creatureKeyUp([60, 64], 64, { ...held, call: 'zap' })).toEqual({ held: [60], gate: 0 })
  })
  it('Breathe opens the gate with no keys', () => {
    expect(creatureGate([], { hold: true })).toBe(1)
    expect(creatureGate([], { hold: false })).toBe(0)
  })
})

describe('LiveSinging creature messages', () => {
  const setup = async () => {
    const posted: unknown[] = []
    const node: { port: { postMessage: (m: unknown) => void; onmessage?: (e: unknown) => void }; connect: () => void } = { port: { postMessage: m => posted.push(m) }, connect: () => {} }
    vi.stubGlobal('AudioWorkletNode', vi.fn(() => node))
    const live = new LiveSinging({ audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) } } as unknown as AudioContext, {} as AudioNode)
    await live.setCreature({ id: 'seal', params: { pulse: 0.3 } })
    return { live, posted, node }
  }
  it('sends the site message shapes', async () => {
    const { live, posted } = await setup()
    await live.creatureParams({ pulse: 0.5 })
    await live.playCall('zap', 880)
    await live.stopCall()
    expect(posted).toContainEqual({ type: 'creature', id: 'seal', params: { pulse: 0.3 } })
    expect(posted).toContainEqual({ type: 'cparams', values: { pulse: 0.5 } })
    expect(posted).toContainEqual({ type: 'call', id: 'zap', pitch: 880 })
    expect(posted).toContainEqual({ type: 'stopCall' })
  })
  it('keeps the info, telemetry and a worklet error for the panel', async () => {
    const { live, node } = await setup()
    node.port.onmessage?.({ data: { type: 'creatureInfo', info } })
    node.port.onmessage?.({ data: { type: 'creatureError', message: 'seal has no call "x"' } })
    expect(live.creatureInfo).toEqual(info)
    expect(live.creatureError).toBe('seal has no call "x"')
  })
})
