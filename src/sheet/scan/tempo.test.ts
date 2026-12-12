// The printed tempo, read from the test pages as a visitor would give them (prepared, staves found).
import { describe, expect, it } from 'vitest'
import { readPngGray } from './fixtures-png'
import { preparePage } from './prep'
import { findStaves } from './staves'
import { readTempo } from './tempo'

const dir = 'src/sheet/scan/fixtures/'
const tempoOf = (page: string): number | null => {
  const img = readPngGray(`${dir}${page}.png`)
  const p = preparePage(img.gray, img.width, img.height)
  const map = findStaves(p.gray, p.w, p.h)
  return readTempo(p.gray, p.w, p.h, map.staves[0], map.spacing)
}

describe('the printed tempo', () => {
  it.each([
    ['ode-to-joy', 100], // quarter = 100, Times bold
    ['minuet-g', 110], // quarter = 110
    ['ode-to-joy-photo', 100], // the same page as a tilted, blurred, unevenly lit phone photo
  ])('%s prints %i a minute', (page, bpm) => {
    expect(tempoOf(page)).toBe(bpm)
  })
})

describe('the printed tempo in fonts and notes the stored shapes were not drawn from', () => {
  it('a dotted quarter = 60 in Trebuchet MS (6/8) is 90 quarter notes a minute', () => {
    expect(tempoOf('row-your-boat')).toBe(90)
  })
  it('a half note = 60 in Didot (cut time) is 120 quarter notes a minute', () => {
    expect(tempoOf('frere-jacques')).toBe(120)
  })
  it('a page that prints no tempo gives none, so the score keeps the default', () => {
    expect(tempoOf('twinkle')).toBeNull()
  })
})
