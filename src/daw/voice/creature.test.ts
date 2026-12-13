import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import { migrateProject, newTrack, TempoMap, type Clip } from '../project'
import { CREATURE_IDS } from './creature-format'
import { creatureCatalog, loadEngine, renderJob, renderJobWith } from './engine'
import { CREATURE_PITCH_RANGE, planVoiceTrack, type CreatureJob } from './plan'
import { hasVoice } from './clip-checks'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

const map = new TempoMap(120, [])
const la = () => call<{ text: string }[]>('lyricsToSyllables', { text: 'la' })[0] as never
const peak = (x: Float32Array, from = 0, to = x.length) => x.slice(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0)
const SR = 44100
// a clip as a song file carries it, read back by the song loader
function loaded(clip: unknown): Clip {
  const track = newTrack('Voice', { kind: 'voice' })
  track.clips = [clip as Clip]
  const saved = migrateProject(JSON.parse(JSON.stringify({ v: 2, name: 'x', bpm: 120, tracks: [track] })))
  return saved.tracks[0].clips[0]
}

function clipOf(creature: Clip['creature'], dur = 1, pitch = 60): Clip {
  return { id: 'c', start: 0, length: 4, notes: [{ start: 0, dur, pitch, vel: 0.8 }], creature }
}
function jobOf(clip: Clip): CreatureJob {
  const track = newTrack('Voice', { kind: 'voice' })
  track.clips = [clip]
  const parts = planVoiceTrack(track, map, () => [], la())
  expect(parts).toHaveLength(1)
  return parts[0].job as CreatureJob
}
const render = (clip: Clip) => renderJobWith(jobOf(clip))

describe('creature clips in a song', () => {
  it('survive loaded; an unknown creature is dropped; old clips are unchanged', () => {
    const clip = clipOf({ id: 'seal', params: { pitch: 300 }, call: 'zap' })
    expect(loaded(clip).creature).toEqual(clip.creature)
    expect(loaded({ ...clip, creature: { id: 'dragon', params: {} } }).creature).toBeUndefined()
    const old = { id: 'o', start: 0, length: 4, notes: [{ start: 0, dur: 1, pitch: 60, vel: 0.8 }] }
    const migrated = loaded(old)
    expect(migrated).toEqual(old)
    expect(migrated).not.toHaveProperty('creature')
  })
  it('count as voice content', () => {
    const track = newTrack('Voice', { kind: 'voice' })
    track.clips = [clipOf({ id: 'seal', params: {} })]
    expect(hasVoice({ tracks: [track] } as never)).toBe(true)
  })
})

describe('creature rendering', () => {
  // The renders are synchronous and take minutes on a slow runner, so the test yields between calls: a worker that
  // never yields for a minute misses the test runner's own messages and the whole run fails with an RPC timeout.
  it('renders every one of the 15 calls audibly and identically twice', { timeout: 180000 }, async () => {
    const cat = creatureCatalog()
    expect(cat.map(c => c.calls.length)).toEqual([4, 4, 4, 3])
    for (const c of cat) for (const k of c.calls) {
      const clip = clipOf({ id: c.id as never, params: {}, call: k.id })
      const a = render(clip), b = render(clip)
      expect(a.message, `${c.id}/${k.id}`).toBeUndefined()
      expect(peak(a.samples), `${c.id}/${k.id}`).toBeGreaterThan(0.01)
      expect(Array.from(a.samples)).toEqual(Array.from(b.samples))
      await new Promise(r => setTimeout(r, 0))
    }
  })
  // each of these renders several notes: about 3 to 4 s on a runner, and past the default 5 s on a slow one
  it('a held note sounds for its length and is quiet after release', { timeout: 30000 }, () => {
    for (const id of CREATURE_IDS) {
      const { samples } = render(clipOf({ id, params: {} }, 1))
      const on = 0.5 // LEAD_SEC: the note starts here
      expect(peak(samples, Math.round((on + 0.2) * SR), Math.round((on + 0.9) * SR)), id).toBeGreaterThan(0.01)
      expect(peak(samples, Math.round((on + 1 + 0.5) * SR)), id).toBeLessThan(0.002)
    }
  })
  it('a changed control changes the sound', { timeout: 30000 }, () => {
    const at = (id: 'songbird' | 'alligator', key: string, value: number) => render(clipOf({ id, params: { [key]: value } })).samples
    expect(at('songbird', 'pitch', 2600)).not.toEqual(at('songbird', 'pitch', 5000))
    expect(at('alligator', 'chaos', 0)).not.toEqual(at('alligator', 'chaos', 1))
  })
  it('an unknown call plays the held voice and says so', { timeout: 30000 }, () => {
    const r = render(clipOf({ id: 'seal', params: {}, call: 'moo' }))
    expect(r.message).toBe('“moo” is not one of the Seal\'s calls. Its notes play the held voice.'.replace('Seal', creatureCatalog().find(c => c.id === 'seal')!.name))
    expect(peak(r.samples, Math.round(0.7 * SR), Math.round(1.4 * SR))).toBeGreaterThan(0.01)
    expect(render(clipOf({ id: 'seal', params: {} })).samples).toEqual(r.samples)
  })
  it('renderJob returns just the samples', () => {
    expect(renderJob(jobOf(clipOf({ id: 'songbird', params: {} }))).length).toBeGreaterThan(SR)
  })
})

describe('the planner', () => {
  it('holds the site legato: an overlapping note moves the pitch, the gate closes with the last', () => {
    const clip: Clip = { ...clipOf({ id: 'songbird', params: {} }), notes: [{ start: 0, dur: 2, pitch: 60, vel: 1 }, { start: 1, dur: 2, pitch: 64, vel: 1 }] }
    const job = jobOf(clip)
    expect(job.held.map(e => e.gate)).toEqual([1, 1, 1, 0])
    expect(job.starts).toEqual([])
  })
  it('a call gets one start per note', () => {
    const clip: Clip = { ...clipOf({ id: 'seal', params: {}, call: 'zap' }), notes: [{ start: 0, dur: 1, pitch: 60, vel: 1 }, { start: 2, dur: 1, pitch: 72, vel: 1 }] }
    expect(jobOf(clip).starts).toHaveLength(2)
  })
  it('the static pitch table equals the engine catalog', () => {
    for (const c of creatureCatalog()) {
      const p = c.params.find(x => x.role === 'pitch')!
      expect(CREATURE_PITCH_RANGE[c.id as never], c.id).toEqual({ key: p.key, min: p.min, max: p.max })
    }
  })
})
