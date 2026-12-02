// Vitest runs this file in Node.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { areasOf, formants, headFrame, loadEngine, transferOf } from './engine'
import { NEUTRAL_ARTIC } from './voice-state'

beforeAll(async () => { await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), null) })

describe('head geometry', () => {
  it('uses the resting tip and returns the anatomy', () => {
    const head = headFrame({ female: 0, child: 0 }, {}, false)
    expect(head.artic.ttX).toBeCloseTo(NEUTRAL_ARTIC.ttX, 9)
    expect(head.artic.ttY).toBeCloseTo(NEUTRAL_ARTIC.ttY, 9)
    for (const key of ['tongue', 'upperLip', 'lowerLip', 'velum', 'outer', 'inner'] as const) expect(head.frame[key].length).toBeGreaterThan(0)
    for (const point of [head.frame.tongueCenter, head.frame.tip]) {
      expect(Number.isFinite(point.x)).toBe(true)
      expect(Number.isFinite(point.y)).toBe(true)
    }
    expect(head.nPh).toBeGreaterThan(0)
    expect(head.nOr).toBeGreaterThan(0)
    expect(head.body.scale).toBeGreaterThan(0)
  })
  it('follows a placed tip, jaw, and body', () => {
    const male = { female: 0, child: 0 }
    const free = headFrame(male, {}, false)
    const placed = headFrame(male, { ttX: 6.6, ttY: 7.3 }, true)
    expect(placed.artic.ttX).toBe(6.6)
    expect(placed.artic.ttY).toBe(7.3)
    expect(placed.frame.tip).not.toEqual(free.frame.tip)
    const open = headFrame(male, { jaw: 2 }, false)
    expect(open.frame.lowerLip[0].y).toBeLessThan(free.frame.lowerLip[0].y)
    expect(headFrame({ female: 1, child: 0 }, {}, false).frame).not.toEqual(free.frame)
  })
})

describe('tract analysis', () => {
  it('returns the transfer function and the area function', () => {
    const body = { female: 0, child: 0 }
    const transfer = transferOf(body, NEUTRAL_ARTIC)
    expect(transfer.freqs).toHaveLength(360)
    expect(transfer.db).toHaveLength(360)
    expect(transfer.freqs[0]).toBeCloseTo(60)
    expect(transfer.freqs[359]).toBeCloseTo(8000)
    expect(transfer.formants).toEqual(formants(body, NEUTRAL_ARTIC))
    const areas = areasOf(body, NEUTRAL_ARTIC)
    const head = headFrame(body, NEUTRAL_ARTIC, true)
    expect(areas.phAreas).toHaveLength(head.nPh)
    expect(areas.orAreas).toHaveLength(head.nOr)
    expect(head.branches.pharynxBranches.n).toBe(head.nPh)
    expect(head.branches.oralBranches.n).toBe(head.nOr)
  })
})
