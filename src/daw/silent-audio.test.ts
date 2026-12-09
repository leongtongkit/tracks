import { describe, expect, test } from 'vitest'
import { silentWavBytes } from './silent-audio'

describe('the silent track (iOS lock-screen eligibility)', () => {
  test('is a valid 8 kHz 16-bit mono WAV of exactly one second', () => {
    const view = new DataView(silentWavBytes())
    const text = (offset: number, length: number): string =>
      String.fromCharCode(...Array.from({ length }, (_, i) => view.getUint8(offset + i)))
    expect(text(0, 4)).toBe('RIFF')
    expect(view.getUint32(4, true)).toBe(36 + 8000 * 2)
    expect(text(8, 4)).toBe('WAVE')
    expect(text(12, 4)).toBe('fmt ')
    expect(view.getUint32(16, true)).toBe(16) // PCM chunk size
    expect(view.getUint16(20, true)).toBe(1) // PCM
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(24, true)).toBe(8000)
    expect(view.getUint32(28, true)).toBe(16000) // byte rate
    expect(view.getUint16(32, true)).toBe(2)
    expect(view.getUint16(34, true)).toBe(16)
    expect(text(36, 4)).toBe('data')
    expect(view.getUint32(40, true)).toBe(16000)
  })

  test('carries pure silence: every sample byte is zero', () => {
    const bytes = new Uint8Array(silentWavBytes())
    expect(bytes.length).toBe(44 + 16000)
    expect(bytes.slice(44).some(b => b !== 0)).toBe(false)
  })
})
