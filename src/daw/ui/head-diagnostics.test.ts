// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { GridSample } from '../../vendor/chimera/types'
import { loadEngine } from '../voice/engine'
import { decodeTelemetry, telemetryLength, TELE_HEADER, TELE_LABELS } from '../voice/telemetry'
import { ARTIC_SLOTS, NEUTRAL_ARTIC } from '../voice/voice-state'
import { advanceParticle, caliper, caliperText, harmonicFrequencies, nearestNode, pressureAt, spectrumX, spectrumY, strobeValues, telemetryArtic, tubeRadius } from './head-diagnostics'

describe('head diagnostics', () => {
  it('maps pressure and selects the nearest node', () => {
    expect(pressureAt(400)).toBeCloseTo(Math.pow(0.5, 0.85))
    expect(nearestNode([10, 20, 30], [1, 3, 6], 4)).toBe(20)
  })
  it('advances particles and respawns at the inlet', () => {
    const p = { s: 2, u: 0, life: 1 }; advanceParticle(p, 60, 2, 10, 1)
    expect(p.s).toBeCloseTo(2 + 2.2 * Math.log(2)); expect(p.life).toBe(0.75)
    advanceParticle(p, 60, 2, 1, 1, () => 0.5)
    expect(p).toEqual({ s: 0.4, u: 0, life: 1 })
  })
  it('selects the narrowest eligible area', () => {
    const grid = [3, 2, 0.4, 0.0005, 0.1].map(area => ({ area } as GridSample))
    expect(caliper(grid)).toBe(grid[3]); expect(caliperText(grid[3].area)).toBe('Closed')
    grid[2].area = 1.2; grid[3].area = 1.3; expect(caliper(grid)).toBeNull()
  })
  it('maps tube, fold and spectrum values', () => {
    expect(tubeRadius(Math.PI, 200)).toBeCloseTo(15)
    expect(strobeValues([0, 0.003, 0.1, 0], 0.5)).toEqual({ open: 50, mm2: 10 })
    expect([spectrumX(60, 10, 110), spectrumX(8000, 10, 110)]).toEqual([10, 110])
    expect([spectrumY(0, 20, 120), spectrumY(-62, 20, 120)]).toEqual([20, 120])
    expect(harmonicFrequencies(1000, 0.3)).toEqual([])
    expect(harmonicFrequencies(1000, 0.31)).toEqual([1000, 2000, 3000, 4000, 5000, 6000, 7000])
  })
  it('matches the engine articulation slots to telemetry', async () => {
    const wasm = readFileSync('src/vendor/chimera/chimera.wasm'); await loadEngine(wasm, null)
    const x = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports as unknown as { memory: WebAssembly.Memory; [key: string]: any }
    const h = x.engine_new(48000)
    try {
      x.engine_set_body(h, 0, 0)
      const input = { ...NEUTRAL_ARTIC, jaw: 1.1, tbX: 3.2, tbY: 6.4, ttX: 6.3, ttY: 6.8, ttCurl: 0.11, root: 0.12, lipAp: 1.3, lipProt: 0.45, lipWidth: 0.7, labiodental: 0.16, velum: 0.3, larynx: 0.2, epilarynx: 0.18, ventricular: 0.19, lateral: 0.21, dorsum: 0.22 }
      const values = new Float64Array(x.memory.buffer, x.engine_values(h), 32).fill(NaN)
      ARTIC_SLOTS.forEach((key, i) => { values[i] = input[key] }); x.engine_set_artic(h, 0)
      for (let i = 0; i < 200; i++) x.engine_render(h, 128)
      const ptr = x.engine_telemetry(h), memory = x.memory.buffer, block = new Float64Array(memory, ptr, telemetryLength(new Float64Array(memory, ptr, TELE_HEADER)))
      const decoded = decodeTelemetry(block, new Uint8Array(memory, x.engine_tele_labels(h), TELE_LABELS)), mapped = telemetryArtic({ ...decoded, female: 0, child: 0 })
      for (const key of ARTIC_SLOTS) expect(mapped[key], key).toBeCloseTo(input[key], 2)
    } finally { x.engine_free(h) }
  })
})
