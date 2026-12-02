import { describe, expect, it } from 'vitest'
import { defaultProject, migrateProject, newTrack, type TrackData, type TrackKind } from './project'
import { buildSound, categoriesFor, knobsFor, knobWrites, soundById, SOUNDS, type BuiltSound, type SoundDef } from './sounds'

const trackFor = (def: SoundDef): TrackData => {
  const kind: TrackKind = def.category === 'drums' ? 'drums' : def.category === 'vocal' ? 'audio' : 'synth'
  return newTrack('T', { kind })
}
const built = (track: TrackData, def: SoundDef | undefined, knobs?: number[]): BuiltSound => {
  const b = buildSound(track, def, knobs)
  if (typeof b === 'string') throw new Error(b)
  return b
}

describe('one-tap sounds', () => {
  it('has at least 12 sounds across drums, bass, keys, pad, lead and vocal, each with a note', () => {
    expect(SOUNDS.length).toBeGreaterThanOrEqual(12)
    expect(new Set(SOUNDS.map(s => s.category))).toEqual(new Set(['drums', 'bass', 'keys', 'pad', 'lead', 'vocal']))
    expect(new Set(SOUNDS.map(s => s.id)).size).toBe(SOUNDS.length)
    for (const s of SOUNDS) {
      expect(s.id).toMatch(/^[a-z0-9_]{1,40}$/)
      expect(s.note.length, s.id).toBeGreaterThan(20)
    }
  })

  it('has 5 to 8 knobs per kind of sound', () => {
    for (const cat of ['drums', 'bass', 'keys', 'pad', 'lead', 'vocal'] as const) {
      expect(knobsFor(cat).length).toBeGreaterThanOrEqual(5)
      expect(knobsFor(cat).length).toBeLessThanOrEqual(8)
    }
  })

  it('builds every sound on its kind of track, and every knob setting resolves at both ends', () => {
    for (const def of SOUNDS) {
      const track = trackFor(def)
      const n = knobsFor(def.category).length
      for (const v of [0, 0.5, 1]) {
        const b = buildSound(track, def, Array(n).fill(v))
        expect(typeof b === 'string' ? b : 'ok', `${def.id} at ${v}`).toBe('ok')
      }
    }
  })

  it('each knob moves its settings, within their ranges, and the middle is the sound as written', () => {
    for (const def of SOUNDS) {
      const track = trackFor(def)
      const knobs = knobsFor(def.category)
      const mid = built(track, def)
      expect(mid.sound.knobs).toEqual(knobs.map(() => 0.5))
      for (const [i] of knobs.entries()) {
        const lo = built(track, def, knobs.map((_, j) => (j === i ? 0 : 0.5)))
        const hi = built(track, def, knobs.map((_, j) => (j === i ? 1 : 0.5)))
        const w = (b: BuiltSound) => knobWrites(b, def.category, i).filter(([, v]) => typeof v === 'number').map(([, v]) => v as number)
        // at least one setting differs between the ends (a sound can sit at a range's edge for one of them)
        expect(w(lo).some((v, k) => v !== w(hi)[k]), `${def.id} knob ${knobs[i].id}`).toBe(true)
        for (const t of knobs[i].targets) {
          for (const b of [lo, mid, hi]) {
            const v = t.path.split('.').reduce<unknown>((x, k) => (x as Record<string, unknown>)[k], b) as number
            expect(v, `${def.id} ${t.path}`).toBeGreaterThanOrEqual(t.min)
            expect(v, `${def.id} ${t.path}`).toBeLessThanOrEqual(t.max)
          }
        }
      }
    }
  })

  it('an effect a knob turns up switches on, and off again at zero', () => {
    const def = soundById('deep_sub_bass')!
    const track = newTrack('Bass', { kind: 'synth' })
    const n = knobsFor('bass').length
    const space = knobsFor('bass').findIndex(k => k.id === 'space')
    expect(built(track, def).patch.fx.reverb.on).toBe(false)
    const up = built(track, def, Array.from({ length: n }, (_, i) => (i === space ? 1 : 0.5)))
    expect(up.patch.fx.reverb.on).toBe(true)
    expect(up.patch.fx.reverb.mix).toBeCloseTo(0.3)
    const lush = soundById('lush_pad')!
    const down = built(track, lush, Array.from({ length: n }, (_, i) => (i === space ? 0 : 0.5)))
    expect(down.patch.fx.reverb.mix).toBeCloseTo(0.05)
    expect(down.patch.fx.reverb.on).toBe(true)
  })

  it('keeps the volume, pan, sends, routing and drum level, and sets the EQ, compressor and effects', () => {
    const track = newTrack('Drums', { kind: 'drums' })
    Object.assign(track.mixer, { volume: 0.6, pan: -0.3, sendA: 0.4, mute: true })
    track.drums.level = 1.2
    const b = built(track, soundById('punchy_909'))
    expect([b.mixer.volume, b.mixer.pan, b.mixer.sendA, b.mixer.mute]).toEqual([0.6, -0.3, 0.4, true])
    expect(b.drums.level).toBe(1.2)
    expect(b.drums.kit).toBe('909')
    expect(b.mixer.comp.on).toBe(true)
    expect(b.patch.fx.distortion.on).toBe(true)
    expect(b.mixer.eq[2].gain).toBe(3)
    expect(track.drums.kit).toBe('808') // the track itself is untouched
    expect(track.mixer.comp.on).toBe(false)
  })

  it('a synth sound starts from its factory preset, takes the sound name and its own volume', () => {
    const b = built(newTrack('Keys', { kind: 'synth' }), soundById('warm_electric_piano'))
    expect(b.patch.name).toBe('Warm electric piano')
    expect(b.patch.fx.chorus.on).toBe(true)
    expect(b.patch.master.gain).toBe(0.8) // the factory level
    expect(built(newTrack('Bass', { kind: 'synth' }), soundById('deep_sub_bass')).patch.master.gain).toBe(0.4)
    expect(buildSound(newTrack('Bass', { kind: 'synth' }), { ...soundById('deep_sub_bass')!, gain: 3 })).toBe('no setting master.gain')
    expect(buildSound(newTrack('Drums', { kind: 'drums' }), { ...soundById('punchy_909')!, gain: 0.5 })).toBe('a synth sound on another kind of track')
  })

  it('refuses a missing or broken sound, or one for another kind of track, with a plain reason', () => {
    const synth = newTrack('Lead', { kind: 'synth' })
    expect(buildSound(synth, undefined)).toBe('no such sound')
    expect(buildSound(synth, soundById('warm_vocal'))).toBe('a vocal sound on a synth track')
    expect(buildSound(newTrack('Pads', { kind: 'pads' }), soundById('lush_pad'))).toBe('a pad sound on a pads track')
    expect(buildSound(synth, { ...soundById('bright_lead')!, synth: 'No Such Preset' })).toBe('no synth preset No Such Preset')
    expect(buildSound(synth, { ...soundById('bright_lead')!, fx: { reverb: { mix: 'loud' as unknown as number } } })).toBe('no setting reverb.mix')
    expect(buildSound(synth, { ...soundById('bright_lead')!, fx: { flanger: { mix: 1 } } as never })).toBe('no effect flanger')
    const kit = { ...soundById('tight_808_kick')!, drums: { snare: { decay: 1 } } } // no kick for the kick knobs
    expect(buildSound(newTrack('Drums', { kind: 'drums' }), kit)).toBe('no setting drums.drums.kick.tune')
    expect(buildSound(synth, soundById('bright_lead'), [0.5])).toBe('bad knob positions')
    expect(buildSound(synth, soundById('bright_lead'), Array(8).fill(2))).toBe('bad knob positions')
  })

  it('kinds of track and their sounds', () => {
    expect(categoriesFor('synth')).toEqual(['bass', 'keys', 'pad', 'lead'])
    expect(categoriesFor('drums')).toEqual(['drums'])
    expect(categoriesFor('voice')).toEqual(['vocal'])
    expect(categoriesFor('sampler')).toEqual([])
  })

  it('a saved song keeps the sound and its knobs; songs without one gain nothing', () => {
    const p = defaultProject()
    p.tracks = [newTrack('A', { kind: 'synth' })]
    const plain = migrateProject(JSON.parse(JSON.stringify(p)))
    expect('sound' in plain.tracks[0]).toBe(false)
    p.tracks[0].sound = { id: 'bright_lead', knobs: [0.5, 0.2, 1, 0.5, 0.5, 0.5, 0.5, 0.5] }
    const again = migrateProject(JSON.parse(JSON.stringify(p)))
    expect(again.tracks[0].sound).toEqual(p.tracks[0].sound)
    p.tracks[0].sound = { id: 'Bad Id!', knobs: [0.5] }
    expect('sound' in migrateProject(JSON.parse(JSON.stringify(p))).tracks[0]).toBe(false)
  })
})
