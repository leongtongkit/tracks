import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { readItems, readPage, type Det } from './read'
import { scoreReading, type ScoreItem } from './score'
import type { Staff } from './staves'

const dir = new URL('./fixtures/', import.meta.url).pathname
interface Dump { staves: number[][]; dets: Det[] }
const load = (page: string): { staves: Staff[]; dets: Det[] } => {
  const d = JSON.parse(readFileSync(`${dir}${page}.dets.json`, 'utf8')) as Dump
  return { staves: d.staves.map(ys => ({ lines: ys.map(y => ({ y, x0: 0, x1: 2000, thickness: 2, score: 1 })) })), dets: d.dets }
}
const expected = (page: string): ScoreItem[] => {
  const e = JSON.parse(readFileSync(`${dir}${page.replace('-photo', '')}.expected.json`, 'utf8')) as { notes: ScoreItem[] }
  return e.notes
}

describe('exit bar: known tunes read from the detector output', () => {
  // ode-to-joy-photo: the rotated, blurred, unevenly lit photo after page prep (levelled, even light)
  for (const page of ['ode-to-joy', 'minuet-g', 'ode-to-joy-photo']) {
    it(`${page} scores at least 90% on pitch and on length`, () => {
      const { staves, dets } = load(page)
      const read = readItems(staves, dets)
      expect(read).not.toBeNull()
      const s = scoreReading(read!, expected(page))
      console.log(`exit-bar ${page}: pitch ${(s.pitch * 100).toFixed(1)}%  duration ${(s.duration * 100).toFixed(1)}%`)
      expect(s.pitch).toBeGreaterThanOrEqual(0.9)
      expect(s.duration).toBeGreaterThanOrEqual(0.9)
      const r = readPage(staves, dets)
      expect(r.ok).toBe(true)
      if (r.ok) { expect(r.staves).toBe(staves.length); expect(r.text).toContain('V: Vocal') }
    })
  }

  it('refuses the grand staff page in plain terms, not with wrong notes', () => {
    const { staves, dets } = load('piano-grand')
    expect(readPage(staves, dets)).toEqual({ ok: false, kind: 'multi_staff' })
  })

  it('a page with no staves, or staves and no music, is unreadable', () => {
    expect(readPage([], [])).toEqual({ ok: false, kind: 'unreadable' })
    const { staves } = load('ode-to-joy')
    expect(readPage(staves, [])).toEqual({ ok: false, kind: 'unreadable' })
  })

  it('scores a perfect and a damaged reading', () => {
    const want: ScoreItem[] = [{ midi: 60, sixteenths: 4 }, { rest: true, sixteenths: 4 }, { midi: 62, sixteenths: 8 }]
    expect(scoreReading(want, want)).toMatchObject({ pitch: 1, duration: 1 })
    const bad = scoreReading([{ midi: 61, sixteenths: 4 }, { rest: true, sixteenths: 4 }, { midi: 62, sixteenths: 4 }], want)
    expect(bad.pitch).toBeCloseTo(0.5)
    expect(bad.duration).toBeCloseTo(2 / 3)
  })
})
