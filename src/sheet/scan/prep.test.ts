import { describe, expect, it } from 'vitest'
import { readPngGray } from './fixtures-png'
import { estimateSkew, flattenLighting, preparePage, rotateGray } from './prep'
import { findStaves } from './staves'

const dir = new URL('./fixtures/', import.meta.url).pathname
const ode = readPngGray(`${dir}ode-to-joy.png`)

describe('page prep', () => {
  for (const page of ['ode-to-joy', 'minuet-g', 'piano-grand']) {
    it(`leaves the clean page ${page} exactly as it is`, () => {
      const { gray, width, height } = readPngGray(`${dir}${page}.png`)
      const p = preparePage(gray, width, height)
      expect(p.angle).toBe(0)
      expect(p.gray).toBe(gray)
      expect([p.w, p.h]).toEqual([width, height])
    })
  }

  it('finds the 1 degree turn and the uneven light in the photo, and the 4 staves after prep', () => {
    const { gray, width, height } = readPngGray(`${dir}ode-to-joy-photo.png`)
    expect(findStaves(gray, width, height).staves.length).toBeLessThan(4)
    const t0 = performance.now()
    const p = preparePage(gray, width, height)
    const ms = performance.now() - t0
    console.log(`prep photo ${width}x${height}: angle ${p.angle} deg, ${ms.toFixed(0)} ms`)
    expect(Math.abs(p.angle - 1)).toBeLessThanOrEqual(0.3)
    expect(ms).toBeLessThan(1000)
    const got = findStaves(p.gray, p.w, p.h)
    expect(got.staves.length).toBe(4)
    expect(Math.abs(got.spacing - 20)).toBeLessThan(1)
  })

  it('finds and removes a 3 degree turn of a clean page', () => {
    const turned = rotateGray(ode.gray, ode.width, ode.height, 3)
    expect(Math.abs(estimateSkew(turned, ode.width, ode.height) - 3)).toBeLessThanOrEqual(0.3)
    const p = preparePage(turned, ode.width, ode.height)
    expect(Math.abs(p.angle - 3)).toBeLessThanOrEqual(0.3)
    expect(findStaves(p.gray, p.w, p.h).staves.length).toBe(4)
  })

  it('finds a turn the other way too', () => {
    const turned = rotateGray(ode.gray, ode.width, ode.height, -2)
    expect(Math.abs(preparePage(turned, ode.width, ode.height).angle + 2)).toBeLessThanOrEqual(0.3)
  })

  it('makes dim, shaded paper white', () => {
    const g = Uint8Array.from(ode.gray, (v, i) => Math.round(v * (0.6 + 0.4 * ((i % ode.width) / ode.width))))
    const f = flattenLighting(g, ode.width, ode.height)
    expect(f[5]).toBeGreaterThanOrEqual(250)
    expect(f[ode.width - 5]).toBeGreaterThanOrEqual(250)
  })

  it('stays quick on a large phone-sized page', () => {
    const w = 4096, h = 2600
    const big = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) big.set(ode.gray.subarray((y % ode.height) * ode.width, (y % ode.height) * ode.width + Math.min(w, ode.width)), y * w)
    const shaded = Uint8Array.from(big, (v, i) => Math.round(v * (1 - 0.25 * ((i % w) / w))))
    const t0 = performance.now()
    preparePage(shaded, w, h)
    const ms = performance.now() - t0
    console.log(`prep ${w}x${h}: ${ms.toFixed(0)} ms`)
    expect(ms).toBeLessThan(3000)
  })
})
