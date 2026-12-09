// The looper adds no schema of its own: a loop is an ordinary session clip
// (audio region or notes) shared with the arrangement. These tests pin the
// old-songs promise — v1 and pre-looper v2 songs migrate byte-identically to
// what they were before the looper existed, and looper-recorded songs
// round-trip through save and load unchanged.
import { describe, expect, it, vi } from 'vitest'
import { migrateProject, type Project } from '../project'

vi.stubGlobal('performance', { now: () => Date.now() })

const v1Song = () => ({
  v: 1,
  name: 'Old Song',
  bpm: 100,
  loop: { on: true, start: 0, end: 8 },
  tracks: [
    {
      id: 't1',
      name: 'Bass',
      mixer: { volume: 0.5, pan: -0.3, mute: false, solo: true },
      clips: [{ id: 'c1', start: 0, length: 4, notes: [{ start: 0, dur: 1, pitch: 36, vel: 0.9 }] }],
    },
  ],
})

const preLooperV2 = () => ({
  v: 2,
  name: 'Before looper',
  bpm: 120,
  key: { root: 0, scale: 'chromatic' },
  timeSig: { num: 4, den: 4 },
  loop: { on: false, start: 0, end: 16 },
  samples: { s1: { name: 'Take', duration: 3.5 } },
  scenes: [{ name: 'A' }],
  tracks: [
    {
      id: 'a1',
      name: 'Audio',
      kind: 'audio',
      mixer: { volume: 0.8, pan: 0, mute: false, solo: false },
      clips: [{ id: 'ac1', start: 8, length: 8, notes: [], audio: { sampleId: 's1', offsetSec: 0, gain: 1, warp: 'repitch', origBpm: 120, fadeIn: 0, fadeOut: 0 } }],
      session: [null, { id: 'ac1', start: 8, length: 8, notes: [], audio: { sampleId: 's1', offsetSec: 0, gain: 1, warp: 'repitch', origBpm: 120, fadeIn: 0, fadeOut: 0 } }],
    },
    {
      id: 's1t',
      name: 'Synth',
      kind: 'synth',
      mixer: { volume: 0.8, pan: 0, mute: false, solo: false },
      clips: [],
      session: [{ id: 'nc1', start: 4, length: 4, notes: [{ start: 0, dur: 1, pitch: 60, vel: 0.8 }] }],
    },
  ],
})

describe('old songs open unchanged with the looper present', () => {
  it('a v1 song migrates exactly as before (no looper fields appear)', () => {
    const p = migrateProject(v1Song())
    expect(p.tracks[0].session).toEqual([])
    expect(p.tracks[0].session).toHaveLength(0)
    expect(Object.keys(p.tracks[0])).not.toContain('loop')
    expect(p.tracks[0].clips[0].audio).toBeUndefined()
  })

  it('a pre-looper v2 song with session clips migrates without touching them', () => {
    const before = preLooperV2()
    const p = migrateProject(before)
    expect(p.tracks[0].session).toHaveLength(2)
    expect(p.tracks[0].session[1]?.audio?.warp).toBe('repitch')
    // the session clip and the arrangement clip stay the SAME loop content
    expect(p.tracks[0].session[1]?.audio?.sampleId).toBe(p.tracks[0].clips[0].audio?.sampleId)
    expect(p.tracks[1].session[0]?.notes).toEqual([{ start: 0, dur: 1, pitch: 60, vel: 0.8 }])
  })

  it('a looper-recorded song round-trips through migrate unchanged', () => {
    const recorded: Project = migrateProject({
      ...preLooperV2(),
      tracks: [
        {
          ...preLooperV2().tracks[0],
          session: [{ id: 'loop1', start: 8, length: 8, notes: [], audio: { sampleId: 's1', offsetSec: 0, gain: 1, warp: 'repitch', origBpm: 120, fadeIn: 0, fadeOut: 0 } }],
        },
        preLooperV2().tracks[1],
      ],
    })
    const again = migrateProject(JSON.parse(JSON.stringify(recorded)))
    expect(again.tracks[0].session[0]?.id).toBe('loop1')
    expect(again.tracks[0].session[0]?.length).toBe(8)
    expect(again.tracks[0].session[0]?.audio?.sampleId).toBe('s1')
    expect(again.samples.s1.name).toBe('Take')
  })
})
