// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, initChimera } from '../../vendor/chimera/chimera'
import type { HumanBody, HumanFrame } from '../../vendor/chimera/types'
import { NEUTRAL_ARTIC } from '../voice/voice-state'
import { buildProfile, dragArtic, faceHandles, headModel, TractMap, type HandleId } from './head-geometry'

let body: HumanBody
let modelId: number
let frame: HumanFrame
const artic = { ...NEUTRAL_ARTIC }

beforeAll(async () => {
  await initChimera(readFileSync('src/vendor/chimera/chimera.wasm'))
  const model = call<{ model: number; body: HumanBody }>('model', { body: { female: 0, child: 0 }, sampleRate: 48000 })
  body = model.body
  modelId = model.model
  frame = call<HumanFrame>('frame', { model: modelId, artic })
})

describe('head geometry', () => {
  it('inverts the tract mapping across both boundaries', () => {
    const tract = new TractMap({ ...body, scale: 0.83, pharynx: 0.76 })
    for (const x of [-3, 0.5, 1, 8]) for (const y of [-2, 7, 12]) {
      const p = tract.P(x, y), q = tract.unP(p.x, p.y)
      expect(q.x).toBeCloseTo(x, 12)
      expect(q.y).toBeCloseTo(y, 12)
    }
  })

  it('builds finite, populated outlines and lowers the jaw when opened', () => {
    const model = headModel(body)
    const profile = buildProfile(model, frame, artic)
    for (const [key, value] of Object.entries(profile)) {
      if (!Array.isArray(value)) continue
      expect(value.length, key).toBeGreaterThan(0)
      const visit = (v: unknown): void => {
        if (Array.isArray(v)) { expect(v.length, key).toBeGreaterThan(0); v.forEach(visit) }
        else { const p = v as { x: number; y: number }; expect(Number.isFinite(p.x), key).toBe(true); expect(Number.isFinite(p.y), key).toBe(true) }
      }
      visit(value)
    }
    expect(Number.isFinite(profile.eyeC.x) && Number.isFinite(profile.eyeC.y)).toBe(true)
    const open = { ...artic, jaw: 2 }
    const openFrame = call<HumanFrame>('frame', { model: modelId, artic: open })
    const meanY = (points: { y: number }[]) => points.reduce((sum, p) => sum + p.y, 0) / points.length
    expect(meanY(buildProfile(model, openFrame, open).jawLower)).toBeLessThan(meanY(profile.jawLower))
  })

  it('places handles in upstream order', () => {
    const handles = faceHandles(headModel(body), frame, artic)
    expect(handles.map(h => h.id)).toEqual(['tongue', 'tip', 'jaw', 'lips', 'velum', 'larynx'])
    expect(handles[0].pos).toEqual(frame.tongueCenter)
    expect(handles[1].pos).toEqual(frame.tip)
  })

  it('maps small drags and clamps each bounded control at both ends', () => {
    const tract = new TractMap(body), start = { x: 2, y: 5 }
    const point = { x: start.x + 0.1 * tract.scale, y: start.y + 0.2 * tract.scale }
    const drag = (id: HandleId, p = point, shift = false) => dragArtic(id, start, p, artic, shift, tract)
    const q = tract.unP(point.x, point.y)
    expect(drag('tongue')).toEqual({ tbX: q.x, tbY: q.y })
    expect(drag('tip')).toEqual({ ttX: q.x, ttY: q.y })
    expect(drag('jaw').jaw).toBeCloseTo(artic.jaw - 0.2)
    expect(drag('lips').lipAp).toBeCloseTo(artic.lipAp - 0.24)
    expect(drag('lips').lipProt).toBeCloseTo(artic.lipProt + 0.1)
    expect(drag('lips', point, true).lipWidth).toBeCloseTo(artic.lipWidth + 0.06)
    expect(dragArtic('velum', start, point, { ...artic, velum: 0.7 }, false, tract).velum).toBeCloseTo(0.7 - 0.18)
    expect(drag('larynx').larynx).toBeCloseTo(artic.larynx + 0.2)
    const low = { x: start.x - 100 * tract.scale, y: start.y - 100 * tract.scale }
    const high = { x: start.x + 100 * tract.scale, y: start.y + 100 * tract.scale }
    expect(drag('jaw', low).jaw).toBe(2.6); expect(drag('jaw', high).jaw).toBe(-0.1)
    expect(drag('lips', low)).toEqual({ lipAp: 2.4, lipProt: -0.2 })
    expect(drag('lips', high)).toEqual({ lipAp: -0.4, lipProt: 1.5 })
    expect(drag('lips', low, true).lipWidth).toBe(0); expect(drag('lips', high, true).lipWidth).toBe(1)
    expect(drag('velum', low).velum).toBe(1.4); expect(drag('velum', high).velum).toBe(0)
    expect(drag('larynx', low).larynx).toBe(-1.6); expect(drag('larynx', high).larynx).toBe(1.6)
  })
})
