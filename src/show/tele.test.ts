import { describe, expect, it } from 'vitest'
import { teleBytes, TELE_FRAME_LEN } from './testdata'
import { TeleTrack } from './tele'

// Frames with distinct values in every scalar slot the consumers read, so a field swap fails a test.
const frames = [
  { f0: 110, rms: 0.125, clock: 0, artic: [0.125, 0.25, 0.375] },
  { f0: 220, rms: 0.25, clock: 1 / 62.5, artic: [0.25, 0.375, 0.5] },
  { f0: 440, rms: 0.5, clock: 2 / 62.5, artic: [0.375, 0.5, 0.625] },
]
const bytes = teleBytes(frames, { female: 1, child: 0 })

describe('telemetry files', () => {
  it('parses the header and every frame field', () => {
    const track = TeleTrack.parse(bytes)
    expect([track.sampleRate, track.hop, track.frames, track.frameLen, track.nArtic, track.nPh, track.nOr, track.nScope])
      .toEqual([48000, 768, 3, TELE_FRAME_LEN, 17, 15, 16, 32])
    expect(track.body).toEqual({ female: 1, child: 0 })
    expect(track.frameRate).toBe(62.5)
    expect(track.durationSec).toBeCloseTo(2 / 62.5)
    expect(track.frameAt(0)).toMatchObject({ f0: 110, outRms: 0.125, rms: 0.125, clock: 0, gate: 1, voicing: 1 })
    expect(track.frameAt(1 / 62.5)).toMatchObject({ f0: 220, outRms: 0.25 })
    expect(track.frameAt(10)).toMatchObject({ f0: 440 }) // beyond the end clamps to the last frame
    expect(track.frameAt(-2)).toBe(track.frameAt(0))
    expect(track.frameAt(Number.NaN)).toBe(track.frameAt(0)) // non-finite clamps to the first frame
    expect(track.frameAt(Number.POSITIVE_INFINITY)).toBe(track.frameAt(0))
    expect(Array.from(track.frameAt(0).artic.slice(0, 3))).toEqual([0.125, 0.25, 0.375])
    expect(track.frameAt(0).artic).toHaveLength(17)
    expect(track.frameAt(0).glottalFlow).toHaveLength(32)
  })

  it('reads frames on demand, alternating frames and from a file that does not start on a 4-byte boundary', () => {
    const track = TeleTrack.parse(bytes)
    for (const i of [2, 0, 2, 1, 0]) {
      expect(track.frameAt(i / 62.5)).toMatchObject({ f0: frames[i].f0, rms: frames[i].rms })
      expect(Array.from(track.frameAt(i / 62.5).artic.slice(0, 3))).toEqual(frames[i].artic)
    }
    const shifted = new Uint8Array(bytes.length + 1); shifted.set(bytes, 1)
    const odd = TeleTrack.parse(shifted.subarray(1))
    expect(odd.frameAt(2 / 62.5)).toMatchObject({ f0: 440, rms: 0.5 })
    expect(Array.from(odd.frameAt(1 / 62.5).artic.slice(0, 3))).toEqual([0.25, 0.375, 0.5])
  })

  it('rejects corrupt headers and lengths with expected and actual values', () => {
    expect(() => TeleTrack.parse(bytes.subarray(0, 20))).toThrow(/expected at least 48 bytes, actual 20/)
    expect(() => TeleTrack.parse(bytes.subarray(0, bytes.length - 4))).toThrow(new RegExp(`expected ${bytes.length} bytes, actual ${bytes.length - 4}`))
    const magic = bytes.slice(); magic[0] = 0
    expect(() => TeleTrack.parse(magic)).toThrow(/expected CHTL, actual/)
    const version = bytes.slice(); new DataView(version.buffer).setUint32(4, 2, true)
    expect(() => TeleTrack.parse(version)).toThrow(/expected 1, actual 2/)
    const length = bytes.slice(); new DataView(length.buffer).setUint32(20, TELE_FRAME_LEN - 1, true)
    expect(() => TeleTrack.parse(length)).toThrow(new RegExp(`expected ${TELE_FRAME_LEN}, actual ${TELE_FRAME_LEN - 1}`))
    for (const field of [8, 12, 16]) {
      const zeroed = bytes.slice(); new DataView(zeroed.buffer).setUint32(field, 0, true)
      expect(() => TeleTrack.parse(zeroed)).toThrow(/expected at least 1, actual 0/)
    }
  })
})
