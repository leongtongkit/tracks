// The page detector against the Python reference (upstream's Detector on the same pages, dumped to
// fixtures/<page>.dets.json), and the Lanczos resize against Pillow's.
// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import * as ort from 'onnxruntime-web'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDetector, PINNED, resizeLanczos, type DetectTimings } from './detect'
import { readPngGray } from './fixtures-png'
import { preparePage } from './prep'
import { findStaves } from './staves'
import { readItems, type Det } from './read'
import { scoreReading, type ScoreItem } from './score'

// Pillow's Image.resize(LANCZOS) on the test pattern src(x, y) = (37x + 91y + 7xy) % 256:
// [w, h, w2, h2, expected bytes]
const PIL: [number, number, number, number, string][] = [
  [23, 17, 11, 9, '83,122,126,110,110,115,160,101,90,197,102,135,133,138,134,132,133,82,172,100,146,136,109,144,152,128,125,140,141,140,176,112,136,114,100,142,139,130,139,124,136,124,153,180,132,164,110,127,115,129,146,124,111,100,139,168,165,97,124,150,118,162,108,119,127,147,134,112,101,67,138,159,135,115,124,131,123,135,93,98,102,107,134,128,133,148,135,100,150,157,86,122,160,138,143,101,116,160,172'],
  [12, 10, 30, 25, '0,0,5,22,37,47,53,64,82,111,151,179,190,202,241,255,228,112,0,0,0,21,33,44,71,109,143,163,171,173,4,6,18,36,56,73,88,107,120,126,132,138,146,165,201,226,197,113,28,14,24,61,79,88,93,97,108,125,139,146,27,29,40,61,89,116,147,178,183,152,103,72,75,103,134,153,146,116,85,87,98,129,156,159,128,77,51,64,87,103,71,77,89,111,136,156,190,230,232,169,72,10,11,49,78,92,105,120,135,149,162,191,229,230,168,69,10,20,53,76,133,147,169,188,179,151,151,184,197,145,57,6,20,69,107,124,128,124,120,121,141,179,228,242,193,104,51,63,94,116,173,195,228,242,194,109,61,74,105,102,77,72,98,144,192,218,195,128,60,35,63,111,156,183,180,157,147,163,184,196,156,180,216,230,172,75,14,21,69,110,136,154,160,171,207,241,216,131,44,20,53,89,101,107,125,154,189,218,236,244,88,105,134,151,121,69,44,65,120,180,218,219,170,121,122,157,169,135,99,109,141,140,94,48,46,88,148,193,218,232,21,31,50,75,93,103,119,142,178,228,255,240,154,67,42,77,120,138,155,196,228,203,118,34,8,42,99,137,158,169,3,15,38,80,134,176,190,175,160,178,207,205,145,84,76,112,141,138,138,177,223,218,150,78,63,94,121,112,95,85,44,61,89,139,206,246,229,160,88,73,108,144,145,146,179,217,205,140,80,85,140,178,167,148,171,203,192,124,60,23,122,128,135,157,204,238,216,139,61,41,79,124,144,164,210,247,227,151,69,38,64,106,135,168,222,255,237,155,79,34,204,181,142,104,107,142,155,129,104,119,158,170,142,113,125,161,183,173,134,81,38,28,56,113,179,224,228,189,147,120,235,192,119,39,13,54,101,124,148,195,236,217,139,62,40,76,137,189,196,139,49,0,10,66,113,146,177,200,212,215,183,145,83,20,15,69,114,122,126,160,200,195,138,80,72,107,154,183,176,132,72,45,68,105,106,88,108,167,221,250,83,72,54,53,97,157,169,119,61,54,94,129,135,141,175,211,211,163,107,83,97,137,183,197,150,75,56,110,175,213,14,33,65,117,176,205,174,95,21,8,55,107,134,159,212,255,245,169,91,68,104,170,228,244,197,111,61,75,110,132,18,57,119,185,207,168,107,54,33,65,126,155,131,106,136,195,228,208,158,111,89,108,162,210,217,180,123,82,60,47,83,118,175,216,184,99,41,42,90,159,211,201,129,56,46,97,167,217,220,164,83,42,68,133,195,226,193,119,53,13,174,181,191,180,123,55,42,94,169,214,211,175,126,78,44,42,82,147,191,177,119,63,40,62,128,203,217,164,102,65,245,215,166,103,56,57,105,183,237,217,144,102,124,146,108,37,9,43,107,160,178,145,76,27,47,124,185,194,180,170,232,191,126,62,54,110,180,232,237,186,107,78,123,166,135,55,8,26,86,153,195,183,119,50,27,59,122,177,211,231,144,126,99,86,121,185,223,213,177,148,132,124,123,117,95,70,74,111,154,172,163,145,133,113,78,48,66,123,176,207,57,66,85,126,192,244,239,175,113,119,170,179,123,60,45,81,144,206,230,193,122,94,133,171,139,61,32,73,127,159,3,30,77,151,236,255,247,150,72,100,192,213,123,26,17,90,188,255,255,205,97,63,134,207,177,70,12,43,96,129'],
  [30, 21, 30, 9, '73,119,100,155,84,129,171,66,111,152,78,135,122,160,100,159,89,70,111,174,211,153,39,80,122,164,222,204,33,70,107,147,137,132,172,113,168,105,154,101,156,147,111,74,155,132,175,163,110,77,154,227,9,71,129,187,173,46,99,181,115,90,146,79,167,111,195,128,74,159,153,135,127,119,152,194,68,133,221,129,97,165,203,62,136,207,13,103,198,143,128,134,130,155,143,106,93,172,125,106,120,130,137,137,148,90,171,59,92,223,21,127,227,52,143,249,72,159,103,60,142,176,179,152,122,101,74,123,157,151,120,125,146,180,122,132,62,169,93,118,161,90,190,43,150,74,108,219,47,197,156,108,97,95,104,96,93,74,79,119,179,119,152,113,149,105,156,76,204,67,191,23,166,34,157,9,147,56,139,152,166,152,101,172,67,92,103,118,130,140,139,111,181,131,102,154,65,200,75,220,118,148,141,24,164,51,187,61,226,74,84,95,141,167,121,85,117,141,159,139,124,105,105,176,131,125,127,90,77,162,43,234,115,15,171,71,228,130,100,189,111,123,83,111,189,92,117,180,93,109,82,102,111,90,91,179,96,95,185,83,101,168,89,6,178,94,54,183,83,59'],
]

describe('resizeLanczos', () => {
  for (const [w, h, w2, h2, expected] of PIL) {
    it(`${w}x${h} to ${w2}x${h2} matches Pillow byte for byte`, () => {
      const src = new Uint8Array(w * h)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src[y * w + x] = (x * 37 + y * 91 + x * y * 7) % 256
      expect([...resizeLanczos(src, w, h, w2, h2)]).toEqual(expected.split(',').map(Number))
    })
  }
})

const dir = new URL('./fixtures/', import.meta.url).pathname
const vendor = new URL('../../vendor/copista/', import.meta.url).pathname
const FILES: Record<string, string> = {
  'https://copista.local/trunk.onnx': 'copista2m_trunk.onnx',
  'https://copista.local/verifier.onnx': 'copista2m_verifier.onnx',
}
const realFetch = globalThis.fetch
beforeAll(() => {
  // @ts-ignore test-local asset serving
  globalThis.fetch = async (url: RequestInfo | URL): Promise<Response> => {
    const f = FILES[String(url)]
    if (f) {
      const b = readFileSync(vendor + f)
      return new Response(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
    }
    return realFetch(url)
  }
})

const detector = createDetector(ort, {
  trunk: { url: 'https://copista.local/trunk.onnx', sha256: PINNED.trunk },
  verifier: { url: 'https://copista.local/verifier.onnx', sha256: PINNED.verifier },
})
const tick = (): Promise<void> => new Promise(r => setTimeout(r, 0))

describe('detector parity with the Python reference', () => {
  for (const page of ['ode-to-joy', 'minuet-g', 'piano-grand']) {
    it(`${page}: same detections, boxes within 1.5 px, same staff positions`, async () => {
      const ref = JSON.parse(readFileSync(`${dir}${page}.dets.json`, 'utf8')) as { spacing: number; dets: Det[] }
      const { gray, width, height } = readPngGray(`${dir}${page}.png`)
      await tick()
      const dets = await detector.detect(gray, width, height, ref.spacing)
      const t = detector.last() as DetectTimings
      console.log(`${page}: n=${t.candidates} trunk ${t.trunkMs.toFixed(0)} ms verifier ${t.verifierMs.toFixed(0)} ms total ${t.totalMs.toFixed(0)} ms, ${dets.length} dets (reference ${ref.dets.length}), rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`)
      expect(Math.abs(dets.length - ref.dets.length)).toBeLessThanOrEqual(Math.max(1, Math.ceil(0.01 * ref.dets.length)))
      const used = new Set<number>()
      let matched = 0, posTotal = 0, posEqual = 0
      for (const r of ref.dets) {
        let best = -1, bestD = Infinity
        dets.forEach((d, i) => {
          if (used.has(i) || d.cls !== r.cls) return
          const diff = Math.max(...d.xyxy.map((v, k) => Math.abs(v - r.xyxy[k]!)))
          if (diff < bestD) { bestD = diff; best = i }
        })
        if (best < 0 || bestD > 1.5) continue
        used.add(best)
        matched++
        if (r.attrs?.staff_position !== undefined && r.cls.startsWith('note')) {
          posTotal++
          if (String(dets[best]!.attrs?.staff_position) === String(r.attrs.staff_position)) posEqual++
        }
      }
      console.log(`${page}: matched ${matched}/${ref.dets.length}, staff_position ${posEqual}/${posTotal}`)
      expect(matched).toBeGreaterThanOrEqual(Math.floor(0.98 * ref.dets.length))
      expect(posEqual).toBeGreaterThanOrEqual(Math.floor(0.98 * posTotal))
    }, 120000)
  }
})

// The whole chain the worker runs, on the pages as a visitor would give them: prepare the page,
// find the staves, run the detector above, read the notes and score them against the tune.
describe('scan pipeline end to end', () => {
  for (const page of ['ode-to-joy', 'minuet-g', 'ode-to-joy-photo']) {
    it(`${page}: at least 90% of pitches and lengths right`, async () => {
      const img = readPngGray(`${dir}${page}.png`)
      const prepped = preparePage(img.gray, img.width, img.height)
      const found = findStaves(prepped.gray, prepped.w, prepped.h)
      await tick()
      const dets = await detector.detect(prepped.gray, prepped.w, prepped.h, found.spacing)
      const read = readItems(found.staves, dets)
      expect(read).not.toBeNull()
      const want = (JSON.parse(readFileSync(`${dir}${page.replace('-photo', '')}.expected.json`, 'utf8')) as { notes: ScoreItem[] }).notes
      const s = scoreReading(read!, want)
      console.log(`pipeline ${page}: pitch ${(s.pitch * 100).toFixed(1)}%  duration ${(s.duration * 100).toFixed(1)}%`)
      expect(s.pitch).toBeGreaterThanOrEqual(0.9)
      expect(s.duration).toBeGreaterThanOrEqual(0.9)
    }, 60_000)
  }
})
