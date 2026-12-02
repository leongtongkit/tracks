import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import { CREATURE_VISUALS } from '../../vendor/chimera/creature-visuals'
import type { CreatureTelemetry } from '../../vendor/chimera/types'
import { CREATURE_IDS } from '../voice/creature-format'
import { loadEngine } from '../voice/engine'
import { airwayLanes, pressureLevel, spectrumBands } from './creature-views'

describe('pressureLevel', () => {
  it('is the site mapping: log10(rms) from log10(40) to log10(4000), clamped', () => {
    expect(pressureLevel(0)).toBe(0)
    expect(pressureLevel(-5)).toBe(0)
    expect(pressureLevel(NaN)).toBe(0)
    expect(pressureLevel(40)).toBeCloseTo(0, 12)
    expect(pressureLevel(400)).toBeCloseTo(0.5, 12)
    expect(pressureLevel(4000)).toBeCloseTo(1, 12)
    expect(pressureLevel(1e6)).toBe(1)
    const rms = 123
    expect(pressureLevel(rms)).toBeCloseTo((Math.log10(rms) - Math.log10(40)) / (Math.log10(4000) - Math.log10(40)), 12)
  })
})

describe('spectrumBands', () => {
  const sr = 48000, fft = 2048, binHz = sr / fft
  const quiet = (): Float32Array => new Float32Array(fft / 2).fill(-140)
  it('gives 96 levels, silent for silence', () => {
    const out = spectrumBands(quiet(), sr, fft)
    expect(out).toHaveLength(96)
    expect(Math.max(...out)).toBe(0)
  })
  it('puts a single-bin peak in the band that holds its frequency, at the right level', () => {
    const db = quiet()
    const bin = Math.round(1000 / binHz)
    db[bin] = -65
    const out = spectrumBands(db, sr, fft)
    const band = Math.floor(Math.log(bin * binHz / 60) / Math.log(12000 / 60) * 96)
    expect(out[band]).toBeCloseTo(0.5, 6)
    expect(out.filter(v => v > 0)).toHaveLength(out[band - 1] > 0 || out[band + 1] > 0 ? 2 : 1)
    expect(out[band]).toBe(Math.max(...out))
  })
  it('clamps loud and quiet bins to 0..1', () => {
    const db = quiet()
    db[Math.round(500 / binHz)] = 20
    db[Math.round(5000 / binHz)] = -100
    const out = spectrumBands(db, sr, fft)
    expect(Math.max(...out)).toBe(1)
    expect(Math.min(...out)).toBe(0)
  })
})

describe('airway lanes', () => {
  it('has one lane per tube of every creature, including tubes that are not in the cross-section', () => {
    for (const id of CREATURE_IDS) {
      const lanes = airwayLanes(id)
      expect(lanes.map(l => l.tube)).toEqual(CREATURE_VISUALS[id].tubes.map(x => x.tube))
      for (const l of lanes) expect(l.label).toBeTruthy()
    }
    expect(airwayLanes('songbird').map(l => l.tube)).toContain('bronchusL')
  })
})

describe('the engine preview', () => {
  let wasm: { memory: WebAssembly.Memory }
  beforeAll(async () => {
    const bytes = readFileSync('src/vendor/chimera/chimera.wasm')
    await loadEngine(bytes, gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
    wasm = (await WebAssembly.instantiate(bytes, {})).instance.exports as unknown as { memory: WebAssembly.Memory }
  })
  const preview = (id: string, params: Record<string, number> = {}): CreatureTelemetry => call<CreatureTelemetry>('creaturePreview', { id, params })
  const info = (id: string): { tubes: { name: string; n: number }[] } => {
    const f = wasm as unknown as Record<string, (...a: number[]) => number>
    const h = f.engine_new(48000)
    const json = new TextEncoder().encode(JSON.stringify({ id, params: {} }))
    const p = f.chimera_alloc(json.length)
    new Uint8Array(wasm.memory.buffer, p, json.length).set(json)
    expect(f.engine_set_creature(h, p, json.length)).toBe(0)
    f.chimera_free(p, json.length)
    const out = JSON.parse(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, f.chimera_result_ptr(), f.chimera_result_len())))
    f.engine_free(h)
    return out
  }
  const total = (t: CreatureTelemetry): number => Object.values(t.tubes).reduce((s, x) => s + Array.from(x.areas).reduce((a, b) => a + b, 0), 0)

  it('has the same tubes and node counts as the creature the engine builds', () => {
    for (const id of CREATURE_IDS) {
      const tele = preview(id), want = info(id).tubes
      expect(Object.keys(tele.tubes).sort()).toEqual(want.map(x => x.name).sort())
      for (const x of want) {
        expect(tele.tubes[x.name].areas).toHaveLength(x.n)
        expect(tele.tubes[x.name].rms).toHaveLength(x.n)
      }
      // every tube the drawing names exists in the engine's creature, and the other way round
      expect(CREATURE_VISUALS[id].tubes.map(x => x.tube).sort()).toEqual(want.map(x => x.name).sort())
    }
  })
  it('changes a tube area when a shape control moves', () => {
    for (const [id, key, a, b] of [['songbird', 'gape', 0, 1], ['seal', 'mouth', 0, 1], ['alligator', 'mouth', 0, 1], ['elephant', 'trunk', 0, 1]] as const) {
      expect(total(preview(id, { [key]: a }))).not.toBeCloseTo(total(preview(id, { [key]: b })), 3)
    }
  })
})
