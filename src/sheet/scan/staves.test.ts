import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { readPngGray } from './fixtures-png'
import { findStaves, imgszFor } from './staves'

const dir = new URL('./fixtures/', import.meta.url).pathname

describe('staff finder', () => {
  for (const page of ['ode-to-joy', 'minuet-g', 'piano-grand']) {
    it(`finds the same staves as the Python finder on ${page}`, () => {
      const ref = JSON.parse(readFileSync(`${dir}${page}.dets.json`, 'utf8')) as { width: number; height: number; spacing: number; staves: number[][] }
      const { gray, width, height } = readPngGray(`${dir}${page}.png`)
      expect([width, height]).toEqual([ref.width, ref.height])
      const got = findStaves(gray, width, height)
      expect(got.staves.length).toBe(ref.staves.length)
      got.staves.forEach((s, i) => s.lines.forEach((l, k) => expect(Math.abs(l.y - ref.staves[i][k])).toBeLessThan(0.5)))
      expect(Math.abs(got.spacing - ref.spacing)).toBeLessThan(0.1)
    })
  }

  it('a blank page has no staves', () => {
    const got = findStaves(new Uint8Array(400 * 300).fill(255), 400, 300)
    expect(got.staves).toEqual([])
    expect(got.spacing).toBe(0)
  })

  it('sizes the detector input so a staff space lands near 10.6 px', () => {
    expect(imgszFor(20.25, 3094)).toBe(1632)
    expect(imgszFor(0, 3000)).toBe(2048)
    expect(imgszFor(100, 1000)).toBe(640)
    expect(imgszFor(2, 4000)).toBe(4096)
  })
})
