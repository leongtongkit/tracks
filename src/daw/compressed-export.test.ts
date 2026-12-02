import { describe, expect, it } from 'vitest'
import { oggCrc, setMp4Length, setOggOpusLength } from './compressed-export'

// The end of an M4A or Opus file is set to the song's own length, so the encoder's padding is not heard.

const u32 = (v: number): number[] => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
const box = (type: string, ...body: number[][]): number[] => {
  const inner = body.flat()
  return [...u32(8 + inner.length), ...[...type].map(c => c.charCodeAt(0)), ...inner]
}
const zeros = (n: number): number[] => new Array<number>(n).fill(0)
/** moov with a version-0 mvhd and tkhd, and an edit list of (segment duration, media time) entries. */
const mp4 = (timescale: number, duration: number, edits: [number, number][]): Uint8Array => new Uint8Array([
  ...box('ftyp', [...'M4A '].map(c => c.charCodeAt(0))),
  ...box('moov',
    box('mvhd', zeros(12), u32(timescale), u32(duration), zeros(80)),
    box('trak',
      box('tkhd', zeros(20), u32(duration), zeros(60)),
      box('edts', box('elst', zeros(4), u32(edits.length), ...edits.map(([d, t]) => [...u32(d), ...u32(t), ...u32(0x10000)]))))),
])
const read = (b: Uint8Array, type: string, offset: number): number => {
  const at = [...b].findIndex((_, i) => String.fromCharCode(...b.subarray(i, i + 4)) === type)
  return new DataView(b.buffer).getUint32(at + 4 + offset)
}

describe('setMp4Length', () => {
  it('ends the edit list, movie and track at the song length', () => {
    const b = mp4(57600, 1528643, [[1528643, 2112]])
    setMp4Length(b, 26.5)
    expect(read(b, 'elst', 8)).toBe(1526400)
    expect(read(b, 'elst', 12)).toBe(2112) // the start is kept
    expect(read(b, 'mvhd', 16)).toBe(1526400)
    expect(read(b, 'tkhd', 20)).toBe(1526400)
  })
  it('keeps an empty lead-in and shortens the segment after it', () => {
    const b = mp4(1000, 5000, [[100, -1], [4900, 0]])
    setMp4Length(b, 4.2)
    expect(read(b, 'elst', 8)).toBe(100)
    expect(read(b, 'elst', 20)).toBe(4100)
    expect(read(b, 'mvhd', 16)).toBe(4200)
  })
  it('never lengthens', () => {
    const b = mp4(1000, 5000, [[5000, 0]])
    setMp4Length(b, 9)
    expect(read(b, 'elst', 8)).toBe(5000)
    expect(read(b, 'mvhd', 16)).toBe(5000)
  })
})

/** One Ogg page with its checksum. */
const page = (granule: bigint, data: number[], flags = 0): number[] => {
  const p = new Uint8Array(27 + 1 + data.length)
  const v = new DataView(p.buffer)
  p.set([0x4f, 0x67, 0x67, 0x53, 0, flags])
  v.setBigInt64(6, granule, true)
  p[26] = 1
  p[27] = data.length
  p.set(data, 28)
  v.setUint32(22, oggCrc(p), true)
  return [...p]
}
const opusHead = (preSkip: number): number[] => [...'OpusHead'].map(c => c.charCodeAt(0)).concat([1, 2, preSkip & 255, preSkip >> 8, 0x80, 0xbb, 0, 0, 0, 0, 0])
const lastPage = (b: Uint8Array): { granule: bigint; crcOk: boolean } => {
  const start = [...b].map((_, i) => i).filter(i => String.fromCharCode(...b.subarray(i, i + 4)) === 'OggS').pop()!
  const v = new DataView(b.buffer, start)
  const copy = b.slice(start)
  new DataView(copy.buffer).setUint32(22, 0, true)
  return { granule: v.getBigInt64(6, true), crcOk: oggCrc(copy) === v.getUint32(22, true) }
}

describe('setOggOpusLength', () => {
  it('uses the Ogg checksum (CRC-32, polynomial 04C11DB7, no reflection, start 0)', () => {
    expect(oggCrc(new TextEncoder().encode('123456789'))).toBe(0x89a1897f)
  })
  it('sets the last granule to the pre-skip plus the song length at 48 kHz, with a valid checksum', () => {
    const b = new Uint8Array([...page(0n, opusHead(312), 2), ...page(1272612n, [1, 2, 3], 4)])
    setOggOpusLength(b, 26.5)
    expect(lastPage(b)).toEqual({ granule: 312n + 1272000n, crcOk: true })
  })
  it('never lengthens, and leaves a file that is not Ogg Opus alone', () => {
    const b = new Uint8Array([...page(0n, opusHead(312), 2), ...page(1000n, [1], 4)])
    setOggOpusLength(b, 26.5)
    expect(lastPage(b)).toEqual({ granule: 1000n, crcOk: true })
    const notOgg = new Uint8Array([1, 2, 3, 4, ...zeros(40)])
    setOggOpusLength(notOgg, 1)
    expect([...notOgg]).toEqual([1, 2, 3, 4, ...zeros(40)])
  })
})
