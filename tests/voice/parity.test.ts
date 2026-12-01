import { describe, expect, it } from 'vitest'
import { defaultProject, migrateProject, newTrack, TempoMap } from '../../src/daw/project'
import { bodyMix, planVoiceTrack } from '../../src/daw/voice/plan'
import { mayDifferUnderRules2 } from '../../src/daw/voice/lyrics'
import { pluginSettingsText } from '../../src/daw/voice/plugin-export'
import type { Syllable } from '../../src/vendor/chimera/types'

const syl: Syllable = { text: 'la', onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false }
const saved = (lyrics: string, voice: object = {}) => {
  const p = defaultProject(); const t = newTrack('Voice', { kind: 'voice' })
  t.voice = { body: 'female', vibrato: 35, breathiness: 0.15, ...voice }
  t.clips = [{ id: 'c', start: 0, length: 4, lyrics, notes: [{ start: 0, dur: 1, pitch: 60, vel: 1 }] }]
  p.tracks = [t]; return p
}

describe('voice compatibility', () => {
  it('migrates only lyrics that cannot change safely', () => {
    for (const text of ['Hap - py', 'star _, how', 'a、b', 'star ~, how', 'a\nb']) expect(mayDifferUnderRules2(text)).toBe(true)
    for (const text of ['Hap - py', 'star _, how', 'a、b']) expect(migrateProject(saved(text)).tracks[0].voice?.lyricRules).toBe(1)
    expect(migrateProject(saved('hap-py of+the _ moon.')).tracks[0].voice?.lyricRules).toBe(2)
    expect(migrateProject(saved('Hap - py', { lyricRules: 2 })).tracks[0].voice?.lyricRules).toBe(2)
    expect(newTrack('Voice', { kind: 'voice' }).voice?.lyricRules).toBe(2)
    const p = saved('safe'); p.tracks[0].session = [{ ...p.tracks[0].clips[0], lyrics: 'a、b' }]
    expect(migrateProject(p).tracks[0].voice?.lyricRules).toBe(1)
  })
  it('keeps old preset jobs and normalises and round trips blends', () => {
    for (const body of ['male', 'female', 'child'] as const) {
      const track = migrateProject(saved('la', { body })).tracks[0]
      expect(track.voice).not.toHaveProperty('mix')
      const mix = { female: body === 'female' ? 1 : 0, child: body === 'child' ? 1 : 0 }
      expect(bodyMix(track.voice!)).toEqual(mix)
      expect(planVoiceTrack(track, new TempoMap(120), () => [syl], syl)[0].job).toMatchObject(mix)
    }
    expect(migrateProject(saved('la', { mix: { female: 0.4, child: 1 } })).tracks[0].voice).not.toHaveProperty('mix')
    const p = migrateProject(saved('la', { mix: { female: 0.37, child: 0.12 } }))
    expect(p.tracks[0].voice?.mix).toEqual({ female: 0.35, child: 0.1 })
    expect(migrateProject(JSON.parse(JSON.stringify(p))).tracks[0].voice?.mix).toEqual({ female: 0.35, child: 0.1 })
    expect(planVoiceTrack(p.tracks[0], new TempoMap(120), () => [syl], syl)[0].job).toMatchObject({ female: 0.35, child: 0.1 })
    expect(pluginSettingsText(p.tracks[0])).toContain('Right arrow 7 times and the Down arrow 2 times')
  })
})

describe('song voice control normalization', () => {
  it('omits defaults and invalid values, and preserves bounded changes through migration', async () => {
    const { normaliseVoiceControls } = await import('../../src/daw/project')
    expect(normaliseVoiceControls({ vibratoRate: 6, epilarynx: 0, brightness: 0.25 })).toEqual({})
    expect(normaliseVoiceControls({ vibratoRate: NaN, epilarynx: -1, brightness: 2 })).toEqual({ brightness: 1 })
    const p = migrateProject(saved('la', { vibratoRate: 7, epilarynx: 0.4, brightness: 0.6 }))
    expect(p.tracks[0].voice).toMatchObject({ vibratoRate: 7, epilarynx: 0.4, brightness: 0.6 })
    expect(migrateProject(saved('la', { vibratoRate: 6, epilarynx: 0, brightness: 0.25 })).tracks[0].voice).not.toHaveProperty('vibratoRate')
    const defaults = migrateProject(saved('la', { vibratoRate: 6, epilarynx: 0, brightness: 0.25 })).tracks[0]
    expect(defaults.voice).not.toHaveProperty('epilarynx')
    expect(defaults.voice).not.toHaveProperty('brightness')
    expect(pluginSettingsText(defaults)).toContain('Vibrato Rate: 6.0 Hz')
    expect(pluginSettingsText(defaults)).toContain('Ring: 0 %')
    expect(pluginSettingsText(defaults)).toContain('Bright: 25 %')
    expect(pluginSettingsText(p.tracks[0])).toContain('Vibrato Rate: 7.0 Hz')
    expect(pluginSettingsText(p.tracks[0])).toContain('Ring: 40 %')
    expect(pluginSettingsText(p.tracks[0])).toContain('Bright: 60 %')
  })
})
