// @ts-ignore Node is available to Vitest; its types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
import * as ort from 'onnxruntime-web'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAnalyzer, SAMPLE_RATE } from './analyze'

// The port's acceptance gate: the C-G-Am-F probe that validated the upstream
// runtime in the first place (two bars each at 100 BPM, plucked root+third+
// fifth+octave). The expected segments came out of that proven run: the chords
// are named exactly, at boundaries within 0.2 s of the true bar lines.
const BPM = 100
const BAR = 4 * 60 / BPM
const PROBES: [string, number[]][] = [
  ['C', [130.81, 164.81, 196.0, 261.63]],
  ['G', [98.0, 123.47, 146.83, 196.0]],
  ['Am', [110.0, 130.81, 164.81, 220.0]],
  ['F', [87.31, 110.0, 130.81, 174.61]],
]

function probeAudio(): Float32Array {
  const total = Math.ceil(PROBES.length * 2 * BAR * SAMPLE_RATE) + SAMPLE_RATE
  const pcm = new Float32Array(total)
  let pos = 0
  for (const [, freqs] of PROBES) {
    const len = Math.floor(2 * BAR * SAMPLE_RATE)
    for (let i = 0; i < len; i++) {
      const t = i / SAMPLE_RATE
      const env = Math.exp(-1.6 * (t % 0.6)) * 0.22
      let v = 0
      for (const f of freqs) v += Math.sin(2 * Math.PI * f * t)
      pcm[pos + i] = v * env
    }
    pos += len
  }
  return pcm
}

const VENDOR = 'src/vendor/lv-chordia'
const DISK: Record<string, string> = {
  'https://lv.local/lv_chordia.onnx': `${VENDOR}/lv_chordia.onnx`,
  'https://lv.local/chords.json': `${VENDOR}/chords.json`,
  'https://lv.local/manifest.json': `${VENDOR}/dsp/manifest.json`,
}
for (let i = 0; i < 100; i++) {
  const n = String(i).padStart(2, '0')
  DISK[`https://lv.local/plan-${n}.json`] = `${VENDOR}/dsp/plan-${n}.json`
  DISK[`https://lv.local/plan-${n}.bin`] = `${VENDOR}/dsp/plan-${n}.bin`
}
const realFetch = globalThis.fetch
beforeAll(() => {
  // @ts-ignore test-local asset serving
  globalThis.fetch = async (url: RequestInfo | URL): Promise<Response> => {
    const key = String(url)
    const path = DISK[key]
    if (!path) return realFetch(url)
    // Node readFileSync buffers are pooled: slice exactly the file's bytes
    const b = readFileSync(path)
    return new Response(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
  }
})
afterAll(() => {
  globalThis.fetch = realFetch
})

const plans = new Map<string, { url: string, sha256: string }>()
{
  const manifest = JSON.parse(readFileSync(`${VENDOR}/dsp/manifest.json`, 'utf8')) as { entries: { file: string, sha256: string, metadataSha256: string }[] }
  for (const e of manifest.entries) {
    const jsonName = e.file
    const binName = e.file.replace('.json', '.bin')
    plans.set(jsonName, { url: `https://lv.local/${jsonName}`, sha256: e.metadataSha256 })
    plans.set(binName, { url: `https://lv.local/${binName}`, sha256: e.sha256 })
  }
}

describe('the ported LV-Chordia analyzer', () => {
  it('names the chords of generated audio at the right times, within a beat', async () => {
    const analyzer = createAnalyzer(ort, {
      model: { url: 'https://lv.local/lv_chordia.onnx', sha256: '' },
      dspIndex: { url: 'https://lv.local/manifest.json', sha256: '' },
      chords: { url: 'https://lv.local/chords.json', sha256: '' },
      plans,
    })
    const result = await analyzer.analyze(probeAudio())
    expect(result.durationSeconds).toBeGreaterThan(PROBES.length * 2 * BAR - 0.5)
    const named = result.chords.filter(c => c.chord !== 'N')
    expect(named.map(c => c.chord)).toEqual(['C:maj', 'G:maj', 'A:min', 'F:maj'])
    const beat = 60 / BPM
    for (const [i] of PROBES.map((p, i) => [i, p] as const)) {
      const at = i * 2 * BAR + BAR / 2 // the middle of the chord's span
      const segment = named.find(c => at >= c.start && at < c.end)
      expect(segment, `segment covering ${at}s`).toBeDefined()
      // within a beat of the true boundary
      expect(Math.abs(segment!.start - i * 2 * BAR)).toBeLessThan(beat)
    }
    await analyzer.dispose()
  }, 120_000)
})
