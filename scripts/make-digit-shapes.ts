// Draws the digit shapes the tempo reader compares printed digits with (src/sheet/scan/digit-shapes.json):
//   npx vite-node scripts/make-digit-shapes.ts
// Each digit 0-9 is drawn in common score and book fonts, regular and bold, in headless Chromium on
// this machine, and turned into a shape by the reader's own code. Fonts the machine lacks, and fonts
// whose digits are not all one height (old-style figures, which the reader does not take), are left
// out; a shape nearly the same as one already kept is dropped. Trebuchet MS and Didot are kept out
// on purpose: the tempo test pages print in them, to show fonts the reader has not seen.
import { chromium } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digitShape, encodeShape, likeness, SHAPE_H, SHAPE_W } from '../src/sheet/scan/tempo'

const FAMILIES = ['Times New Roman', 'Arial', 'Helvetica', 'Palatino', 'Baskerville', 'Charter', 'Iowan Old Style', 'Bodoni 72', 'Verdana', 'Gill Sans', 'Optima', 'Courier New', 'Georgia', 'Hoefler Text']
const SAME = 0.97 // a shape this alike to one already kept adds nothing
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/sheet/scan/digit-shapes.json')

interface Glyph { w: number; h: number; top: number; bottom: number; bits: string }
interface Drawn { family: string; weight?: string; missing?: boolean; glyphs?: Glyph[] }

const browser = await chromium.launch()
const page = await browser.newPage()
const drawn: Drawn[] = await page.evaluate((families: string[]) => {
  const S = 240
  const c = document.createElement('canvas'); c.width = S; c.height = S
  const x = c.getContext('2d', { willReadFrequently: true })!
  const width = (font: string): number => { x.font = font; return x.measureText('0123456789=').width }
  const has = (f: string): boolean => width(`120px "${f}", monospace`) !== width('120px monospace') || width(`120px "${f}", serif`) !== width('120px serif')
  const res: Drawn[] = []
  for (const family of families) {
    if (!has(family)) { res.push({ family, missing: true }); continue }
    for (const weight of ['normal', 'bold']) {
      const glyphs: Glyph[] = []
      for (let d = 0; d < 10; d++) {
        x.fillStyle = '#fff'; x.fillRect(0, 0, S, S)
        x.fillStyle = '#000'; x.font = `${weight} 120px "${family}"`; x.textBaseline = 'alphabetic'
        x.fillText(String(d), 60, 170)
        const px = x.getImageData(0, 0, S, S).data
        let x0 = S, y0 = S, x1 = -1, y1 = -1
        for (let y = 0; y < S; y++) for (let i = 0; i < S; i++) if (px[(y * S + i) * 4] < 128) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (y < y0) y0 = y; if (y > y1) y1 = y }
        let bits = ''
        for (let y = y0; y <= y1; y++) for (let i = x0; i <= x1; i++) bits += px[(y * S + i) * 4] < 128 ? '1' : '0'
        glyphs.push({ w: x1 - x0 + 1, h: y1 - y0 + 1, top: y0, bottom: y1, bits })
      }
      res.push({ family, weight, glyphs })
    }
  }
  return res
}, FAMILIES)
await browser.close()

const digits: Float32Array[][] = Array.from({ length: 10 }, () => [])
const fonts: string[] = []
for (const f of drawn) {
  if (f.missing) { console.log(`${f.family}: not on this machine, left out`); continue }
  const g = f.glyphs!
  const tops = g.map(d => d.top), bottoms = g.map(d => d.bottom), hs = g.map(d => d.h)
  if (Math.max(...hs) > 1.1 * Math.min(...hs) || Math.max(...bottoms) - Math.min(...bottoms) > 0.08 * Math.max(...hs) || Math.max(...tops) - Math.min(...tops) > 0.1 * Math.max(...hs)) {
    console.log(`${f.family} ${f.weight}: old-style figures, left out`)
    continue
  }
  fonts.push(`${f.family} ${f.weight}`)
  g.forEach((d, digit) => {
    const shape = digitShape((x, y) => d.bits[y * d.w + x] === '1', 0, 0, d.w - 1, d.h - 1)
    if (!digits[digit].some(s => likeness(s, shape) >= SAME)) digits[digit].push(shape)
  })
}
writeFileSync(out, JSON.stringify({ w: SHAPE_W, h: SHAPE_H, fonts, digits: digits.map(list => list.map(encodeShape)) }) + '\n')
console.log(`${fonts.length} fonts, ${digits.reduce((n, l) => n + l.length, 0)} shapes -> ${out}`)
