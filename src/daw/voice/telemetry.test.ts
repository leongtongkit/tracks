// Vitest runs this file in Node.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { branchS, decodeTelemetry, nodeS, pressureLevel, TELE_HEADER, TELE_LABELS, telemetryLength } from './telemetry'
import { headFrame, loadEngine } from './engine'
import { ARTIC_SLOTS, DEFAULT_SOURCE, NEUTRAL_ARTIC, SOURCE_SLOTS } from './voice-state'

describe('telemetry', () => {
  it('decodes the flat block and copies its arrays', () => {
    const header = [10, 8, 0.2, 120, 0.9, 7, 0.1, 0.3, 2, 1, 3, 2, 2, 1, 2, 2]
    const block = Float64Array.from([...header, ...Array.from({ length: 15 }, (_, i) => i + 1)])
    const labels = new Uint8Array(TELE_LABELS)
    labels.set([2, 104, 105], 0); labels.set([2, 195, 169], 25)
    expect(telemetryLength(block)).toBe(block.length)
    const { t, nPh, nOr } = decodeTelemetry(block, labels)
    expect([nPh, nOr, t.phLen, t.orLen, t.f0]).toEqual([2, 1, 10, 8, 120])
    expect([t.artic, t.phAreas, t.orAreas, t.pressureRms, t.flow, t.glottalArea, t.glottalFlow].map(a => Array.from(a))).toEqual([[1, 2], [3, 4], [5], [6, 7, 8], [9, 10, 11], [12, 13], [14, 15]])
    expect(t.active).toEqual(['hi', 'é'])
    block.fill(0); labels.fill(0)
    expect(Array.from(t.flow)).toEqual([9, 10, 11])
    expect(t.active).toEqual(['hi', 'é'])
  })
  it('maps nodes, branches, and pressure', () => {
    expect(Array.from(nodeS(2, 2, 4, 8))).toEqual([1, 3, 6, 10])
    const b = { pharynxBranches: { base: 10, n: 2 }, oralBranches: { base: 20, n: 2 }, glottisPort: 5 }
    expect([branchS(b, 10, 4, 8), branchS(b, 20, 4, 8), branchS(b, 5, 4, 8), branchS(b, 11, 4, 8)]).toEqual([2, 8, 0.2, -1])
    expect([pressureLevel(40), pressureLevel(4000), pressureLevel(0)]).toEqual([0, 1, 0])
  })
  it('reads telemetry from a sounding engine', async () => {
    const wasm = readFileSync('src/vendor/chimera/chimera.wasm')
    await loadEngine(wasm, null)
    const x = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports as unknown as { memory: WebAssembly.Memory; [key: string]: any }
    const h = x.engine_new(48000)
    try {
      x.engine_set_body(h, 0, 0)
      const values = new Float64Array(x.memory.buffer, x.engine_values(h), 32).fill(NaN)
      SOURCE_SLOTS.forEach((key, i) => { values[i] = DEFAULT_SOURCE[key] })
      x.engine_set_source(h)
      values.fill(NaN)
      ARTIC_SLOTS.forEach((key, i) => { values[i] = NEUTRAL_ARTIC[key] })
      x.engine_set_artic(h, 0)
      x.engine_set_gate(h, 1)
      for (let i = 0; i < 150; i++) x.engine_render(h, 128)
      const p = x.engine_telemetry(h), memory = x.memory.buffer
      const block = new Float64Array(memory, p, telemetryLength(new Float64Array(memory, p, TELE_HEADER)))
      const { t, nPh, nOr } = decodeTelemetry(block, new Uint8Array(memory, x.engine_tele_labels(h), TELE_LABELS))
      const head = headFrame({ female: 0, child: 0 }, NEUTRAL_ARTIC, true)
      expect(Number.isFinite(t.f0)).toBe(true)
      expect(t.f0).toBeCloseTo(DEFAULT_SOURCE.f0, 0)
      expect([nPh, nOr]).toEqual([head.nPh, head.nOr])
      expect(Math.abs(t.phLen + t.orLen - head.frame.length)).toBeLessThan(1)
      expect(Math.max(...t.glottalArea) - Math.min(...t.glottalArea)).toBeGreaterThan(0)
    } finally { x.engine_free(h) }
  })
})
