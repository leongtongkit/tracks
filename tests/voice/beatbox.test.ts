// The beatbox: CHIMERA's ten sounds, seven presets and beat-as-text, kept equal to the engine's own
// catalogue and parser; beat clips in saved songs; and the render, timed on the song's tempo.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../src/vendor/chimera/chimera'
import { migrateProject, newTrack, TempoMap, type Clip } from '../../src/daw/project'
import { emptySong } from '../../src/daw/templates'
import { beatClock, loadEngine, lyricsToSyllables, renderBeatHit, renderJob } from '../../src/daw/voice/engine'
import { BEAT_LEAD_SEC, planVoiceTrack, VOICE_RATE, type BeatJob } from '../../src/daw/voice/plan'
import { BEAT_IDS, formatBeat, normaliseBeat, type Beat } from '../../src/daw/voice/beat-format'
import { BASS_NOTE, BEAT_PRESETS, BEAT_SOUNDS, readBeat, resizeSteps, toggleStep } from '../../src/daw/voice/beat'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

interface Catalog {
  bassNote: number
  beatSounds: { id: string; name: string; role: string; airstream: string; hint: string }[]
  beatPresets: { name: string; bpm: number; swing: number; text: string }[]
}
const catalog = (): Catalog => call<Catalog>('catalog', {})
const engineParse = (text: string): unknown => call('parseBeat', { text })
const engineFormat = (steps: unknown): string => call<string>('formatBeat', { steps })

// a 64-step pattern with hums at several pitches, accents, both rest marks and loose spacing
const LONG = Array.from({ length: 16 }, (_, bar) =>
  [`B${bar % 3 === 0 ? '>' : ''}`, `m:${36 + bar}`, bar % 2 ? '-' : '.', bar % 4 === 3 ? 'kch' : `t`].join(bar % 5 ? ' ' : '  '),
).join(' | ')

describe('beatbox: the same sounds, presets and notation as the engine', () => {
  it('has the engine’s ten sounds in pad order and its seven presets', () => {
    const c = catalog()
    expect(BEAT_SOUNDS.map(s => ({ id: s.id, name: s.name, role: s.role, hint: s.hint }))).toEqual(c.beatSounds.map(s => ({ id: s.id, name: s.name, role: s.role, hint: s.hint })))
    expect([...BEAT_IDS]).toEqual(c.beatSounds.map(s => s.id))
    const air: Record<string, string> = { pulmonic: 'Breath out', ejective: 'Larynx piston', click: 'Tongue suction', ingressive: 'Breath in', voiced: 'Voice' }
    expect(BEAT_SOUNDS.map(s => s.air)).toEqual(c.beatSounds.map(s => air[s.airstream]))
    expect(BEAT_PRESETS).toEqual(c.beatPresets)
    expect(BASS_NOTE).toBe(c.bassNote)
  })

  it('reads text as the engine does, and writes it back the same', () => {
    const texts = [
      ...BEAT_PRESETS.map(p => p.text),
      LONG,
      'B m . m:43> | Pf ^k p! - KCH',
      'b\tT\nTSS|pf|k',
      '  B   .  ',
      'P!> !> ^K> m:0 m:127',
    ]
    for (const text of texts) {
      const read = readBeat(text)
      if (!read.ok) throw new Error(`${text}: ${read.error}`)
      expect(read.steps, text).toEqual(engineParse(text))
      expect(formatBeat(read.steps), text).toBe(engineFormat(read.steps))
      const again = readBeat(formatBeat(read.steps))
      expect(again.ok && again.steps, text).toEqual(read.steps)
    }
  })

  it('round-trips a 64-step pattern with a pitched hum unchanged', () => {
    const read = readBeat(LONG)
    if (!read.ok) throw new Error(read.error)
    expect(read.steps.length).toBe(64)
    expect(read.steps.filter(s => s?.id === 'm').map(s => s!.note)).toEqual(Array.from({ length: 16 }, (_, i) => 36 + i))
    const text = formatBeat(read.steps)
    expect(formatBeat((readBeat(text) as { steps: typeof read.steps }).steps)).toBe(text)
    expect(engineParse(text)).toEqual(read.steps)
  })

  it('keeps the first 256 steps of a longer text, as the engine does', () => {
    const text = Array(300).fill('B').join(' ')
    const read = readBeat(text)
    expect(read.ok && read.steps.length).toBe(256)
    expect(read.ok && read.cut).toBe(44)
    expect(read.ok && read.steps).toEqual(engineParse(text))
  })

  it('says what is wrong with text it cannot read, instead of guessing', () => {
    expect(readBeat('B . xyz .')).toEqual({ ok: false, error: 'word', word: 'xyz' })
    expect(readBeat('B m:200')).toEqual({ ok: false, error: 'note', word: 'm:200' })
    expect(readBeat('B m:4x')).toEqual({ ok: false, error: 'word', word: 'm:4x' })
    expect(readBeat('')).toEqual({ ok: false, error: 'empty' })
    expect(readBeat(' | | ')).toEqual({ ok: false, error: 'empty' })
  })

  it('toggles a step as the site does: the same sound clears it, a hum takes the bass note', () => {
    let steps = resizeSteps([], 16)
    steps = toggleStep(steps, 0, 'B')
    steps = toggleStep(steps, 2, 'm', 45)
    steps = toggleStep(steps, 0, 't')
    expect(steps.slice(0, 3)).toEqual([{ id: 't' }, null, { id: 'm', note: 45 }])
    expect(toggleStep(steps, 0, 't')[0]).toBeNull()
    expect(resizeSteps(steps, 4)).toEqual(steps.slice(0, 4))
    expect(resizeSteps(steps, 400).length).toBe(256)
  })
})

describe('beatbox: beat clips in saved songs', () => {
  it('keeps a beat clip through saving and loading, and tidies a bad one', () => {
    const song = emptySong()
    const t = newTrack('Beatbox', { kind: 'voice' })
    const beat: Beat = { steps: [{ id: 'B', accent: 1.3 }, null, { id: 'm', note: 43 }, { id: 'Pf' }], swing: 0.25, mic: true, preset: 'Breakbeat' }
    t.clips = [{ id: 'c1', start: 0, length: 4, notes: [], beat }]
    song.tracks.push(t)
    const back = migrateProject(JSON.parse(JSON.stringify(song)))
    expect(back.tracks.at(-1)!.clips[0].beat).toEqual(beat)

    expect(normaliseBeat({ steps: [{ id: 'nope' }, { id: 'm', note: 300 }, 'x'], swing: 2, mic: false })).toEqual({ steps: [null, { id: 'm' }, null], swing: 0.6, mic: false })
    expect(normaliseBeat({ steps: [] })).toBeUndefined()
    expect(normaliseBeat({ steps: Array(400).fill({ id: 'B' }) })!.steps.length).toBe(256)
    // a beat clip is not also a spoken or Play clip
    const raw = JSON.parse(JSON.stringify(song))
    Object.assign(raw.tracks.at(-1).clips[0], { play: true, speech: { text: 'hi' } })
    const c = migrateProject(raw).tracks.at(-1)!.clips[0]
    expect([c.beat !== undefined, c.play, c.speech]).toEqual([true, undefined, undefined])
  })
})

// the onsets of a render: each 5 ms window that first reaches 40% of the loudest one, 100 ms apart at least
// (a kick's larynx stroke murmurs about 0.1 s before its burst, far below that)
function onsets(x: Float32Array, rate: number): number[] {
  const win = Math.round(rate * 0.005)
  const lv: number[] = []
  for (let i = 0; i + win <= x.length; i += win) {
    let p = 0
    for (let j = i; j < i + win; j++) p = Math.max(p, Math.abs(x[j]))
    lv.push(p)
  }
  const top = Math.max(...lv)
  const out: number[] = []
  let last = -Infinity
  lv.forEach((v, i) => {
    if (v >= 0.4 * top && i - last > 20) out.push((i * win) / rate)
    if (v >= 0.4 * top) last = i
  })
  return out
}

function beatPart(steps: string, length: number, bpm: number, swing = 0, events: { beat: number; bpm: number }[] = []) {
  const read = readBeat(steps)
  if (!read.ok) throw new Error(read.error)
  const t = newTrack('Beatbox', { kind: 'voice' })
  const clip: Clip = { id: 'b', start: 4, length, notes: [], beat: { steps: read.steps, swing, mic: false } }
  t.clips = [clip]
  const map = new TempoMap(bpm, events)
  const la = lyricsToSyllables('la')[0]
  return { part: planVoiceTrack(t, map, lyricsToSyllables, la)[0], map }
}

describe('beatbox: rendering on the song’s tempo', () => {
  it('plans a beat clip from its start, a step clock on the song’s tempo changes', () => {
    const { part, map } = beatPart('B . t .', 8, 100, 0.2, [{ beat: 8, bpm: 140 }])
    expect(part.startSec).toBeCloseTo(map.secAtBeat(4) - BEAT_LEAD_SEC, 9)
    const job = part.job as BeatJob
    expect(job.kind).toBe('beat')
    expect(job.count).toBe(32)
    expect(job.tempo).toEqual([{ step: 0, bpm: 100 }, { step: 16, bpm: 140 }])
    // the beat player's clock lands every step where the song puts that sixteenth
    const clock = beatClock(job)
    for (const s of [0, 1, 15, 16, 17, 31]) {
      const swing = s % 2 ? job.swing * 0.5 * (60 / map.bpmAtBeat(4 + s / 4) / 4) : 0
      expect(part.startSec + clock.at(s)).toBeCloseTo(map.secAtBeat(4 + s / 4) + swing, 9)
    }
  })

  it('renders the same samples every time, with each kick on its step', () => {
    for (const bpm of [90, 150]) {
      const { part } = beatPart('B . . . | B . . . | B . . . | B . . .', 4, bpm)
      const a = renderJob(part.job)
      expect(Buffer.from(renderJob(part.job).buffer).equals(Buffer.from(a.buffer))).toBe(true)
      const hits = onsets(a, VOICE_RATE)
      const want = [0, 1, 2, 3].map(b => BEAT_LEAD_SEC + (b * 60) / bpm)
      expect(hits.length, `${bpm} bpm: ${hits}`).toBe(4)
      // each kick sounds within 25 ms of its beat (the engine's own latency for B is 10 ms)
      hits.forEach((h, i) => expect(Math.abs(h - want[i]), `${bpm} bpm kick ${i}`).toBeLessThan(0.025))
    }
  }, 60_000)

  it('stops at the clip’s end, and its last sound dies away', () => {
    const { part } = beatPart('B . . .', 2, 120)
    const job = part.job as BeatJob
    const x = renderJob(job)
    const hits = onsets(x, VOICE_RATE)
    expect(hits.length).toBe(2) // beats 0 and 1, not a third round of the loop
    expect(x.length / VOICE_RATE).toBeLessThan(BEAT_LEAD_SEC + 1 + 0.5 * 4 + 1)
    let tail = 0
    for (let i = x.length - 2205; i < x.length; i++) tail = Math.max(tail, Math.abs(x[i]))
    expect(tail).toBeLessThan(0.01)
  }, 60_000)

  it('gives each of the ten pads a sound', () => {
    const { part } = beatPart('B', 1, 120)
    for (const id of BEAT_IDS) {
      const x = renderBeatHit(part.job as BeatJob, { id })
      let peak = 0
      for (const v of x) peak = Math.max(peak, Math.abs(v))
      expect(peak, id).toBeGreaterThan(0.01)
    }
  }, 60_000)
})
