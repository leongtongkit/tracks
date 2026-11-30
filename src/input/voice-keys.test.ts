import { describe, expect, it } from 'vitest'
import { VoiceKeys, voiceKeyBase } from './voice-keys'

const codes = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY',
  'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon']

describe('voice keys', () => {
  it.each([
    ['male', { female: 0, child: 0 }, 48],
    ['female', { female: 1, child: 0 }, 57],
    ['child', { female: 0, child: 1 }, 60],
  ])('maps every key for %s', (_body, mix, base) => {
    const keys = new VoiceKeys()
    expect(codes.map(code => keys.noteFor(code, mix))).toEqual(codes.map((_, i) => base + i))
  })

  it('selects the strongest clamped body weight and resolves ties in order', () => {
    expect(voiceKeyBase({ female: 0.6, child: 0 })).toBe(57)
    expect(voiceKeyBase({ female: 0.5, child: 0.5 })).toBe(60)
    expect(voiceKeyBase({ female: 0.5, child: 0 })).toBe(48)
    expect(voiceKeyBase({ female: 1, child: 0.5 })).toBe(57)
    expect(voiceKeyBase({ female: 2, child: -1 })).toBe(57)
    expect(voiceKeyBase({ female: -1, child: 2 })).toBe(60)
  })

  it('shifts with Z and X and clamps at two octaves in either direction', () => {
    const keys = new VoiceKeys()
    const mix = { female: 0, child: 0 }
    expect(keys.noteFor('KeyA', mix)).toBe(48)
    for (let i = 0; i < 3; i++) expect(keys.noteFor('KeyZ', mix)).toBeNull()
    expect(keys.noteFor('KeyA', mix)).toBe(24)
    for (let i = 0; i < 5; i++) expect(keys.noteFor('KeyX', mix)).toBeNull()
    expect(keys.noteFor('KeyA', mix)).toBe(72)
    expect(keys.noteFor('KeyZ', mix)).toBeNull()
    expect(keys.noteFor('KeyA', mix)).toBe(60)
  })

  it('silences unmapped keys', () => {
    const keys = new VoiceKeys()
    for (const code of ['KeyQ', 'KeyC', 'Digit2']) {
      expect(keys.noteFor(code, { female: 0, child: 0 })).toBeNull()
    }
  })
})
