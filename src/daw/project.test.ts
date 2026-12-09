import { describe, expect, it } from 'vitest'
import { defaultProject, migrateProject, projectEndBeat, PROJECT_VERSION } from './project'

describe('project schema', () => {
  it('round-trips the default project through migrate', () => {
    const p = defaultProject()
    const back = migrateProject(JSON.parse(JSON.stringify(p)))
    expect(back).toEqual(p)
  })

  it('fills broken fields with sane values', () => {
    const p = migrateProject({
      v: PROJECT_VERSION,
      bpm: 9999,
      loop: { on: 'yes', start: -5, end: 0 },
      tracks: [{ clips: [{ length: 4, notes: [{ pitch: 300, vel: 9, start: -1, dur: 0 }] }] }],
    })
    expect(p.bpm).toBe(240)
    expect(p.loop.start).toBe(0)
    expect(p.tracks[0].name).toBe('Track 1')
    expect(p.tracks[0].patch.v).toBe(1)
    const note = p.tracks[0].clips[0].notes[0]
    expect(note.pitch).toBeLessThanOrEqual(127)
    expect(note.vel).toBeLessThanOrEqual(1)
    expect(note.dur).toBeGreaterThan(0)
  })

  it('rejects non-projects and wrong versions', () => {
    expect(() => migrateProject(null)).toThrow()
    expect(() => migrateProject({ v: 99 })).toThrow()
  })

  it('drops zero-length clips and computes the song end', () => {
    const p = defaultProject()
    p.tracks[0].clips = [{ id: 'a', start: 8, length: 4, notes: [] }]
    expect(projectEndBeat(p)).toBe(12)
    const migrated = migrateProject(
      JSON.parse(JSON.stringify({ ...p, tracks: [{ ...p.tracks[0], clips: [{ start: 0, length: 0, notes: [] }] }] })),
    )
    expect(migrated.tracks[0].clips).toHaveLength(0)
  })
})

describe('note chance', () => {
  const withNotes = (notes: unknown[]) =>
    migrateProject({ v: PROJECT_VERSION, tracks: [{ id: 't', name: 'T', kind: 'synth', clips: [{ id: 'c', start: 0, length: 4, notes }] }] }).tracks[0].clips[0].notes
  it('keeps a chance strictly between 0 and 1, rounded to 2 decimals', () => {
    expect(withNotes([{ start: 0, dur: 1, pitch: 36, vel: 0.8, chance: 0.5 }])[0].chance).toBe(0.5)
    expect(withNotes([{ start: 0, dur: 1, pitch: 36, vel: 0.8, chance: 0.333 }])[0].chance).toBe(0.33)
  })
  it('drops 1, 0, NaN and text, and old notes get no chance key', () => {
    for (const chance of [1, 0, NaN, 'x', -1, 2, null]) {
      expect('chance' in withNotes([{ start: 0, dur: 1, pitch: 36, vel: 0.8, chance }])[0]).toBe(false)
    }
    expect(Object.keys(withNotes([{ start: 0, dur: 1, pitch: 36, vel: 0.8 }])[0])).toEqual(['start', 'dur', 'pitch', 'vel'])
  })
  it('an old project round-trips JSON-identical', () => {
    const p = migrateProject({ v: PROJECT_VERSION, tracks: [{ id: 't', name: 'T', kind: 'synth', clips: [{ id: 'c', start: 0, length: 4, notes: [{ start: 0, dur: 1, pitch: 36, vel: 0.8 }] }] }] })
    const once = JSON.stringify(p)
    expect(JSON.stringify(migrateProject(JSON.parse(once)))).toBe(once)
    expect(once).not.toContain('chance')
  })
})
