import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import { migrateProject, newTrack, TempoMap, type Clip, type TrackData } from '../project'
import { articFlag, normalisePlay, tipPlaced } from './controls'
import { ARTIC_SLOTS, SOURCE_SLOTS, DEFAULT_SOURCE, defaultF0, NEUTRAL_ARTIC, voiceState } from './voice-state'
import { loadEngine, padPlan, planSpeech, renderJob, speechLines, speechUtterances } from './engine'
import { planVoiceTrack, type PlayJob, type SpeechJob, type VoiceJob } from './plan'
import { EXAMPLES, textForLang, textLines, transcribe } from './speech'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

const map = new TempoMap(120, [])
const la = () => call<{ text: string }[]>('lyricsToSyllables', { text: 'la' })[0] as never
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length))
function voiceTrack(clips: Clip[], patch: Partial<NonNullable<TrackData['voice']>> = {}): TrackData {
  const track = newTrack('Voice', { kind: 'voice' })
  track.voice = { ...track.voice!, body: 'male', mix: undefined, ...patch }
  track.clips = clips
  return track
}

describe('the site defaults', () => {
  it('match the engine catalog and restTip', () => {
    const c = call<{ defaultSource: Record<string, number | boolean>; neutral: Record<string, number> }>('catalog', {})
    expect({ ...DEFAULT_SOURCE, voiced: true }).toEqual(c.defaultSource)
    const tip = call<{ x: number; y: number }>('restTip', { jaw: c.neutral.jaw, tbX: c.neutral.tbX, tbY: c.neutral.tbY })
    expect(NEUTRAL_ARTIC).toEqual({ ...c.neutral, ttX: tip.x, ttY: tip.y })
  })
  it('keeps paired tip coordinates and old controls', () => {
    expect(normalisePlay({ artic: { ttX: 6.6 } })).toBeUndefined()
    expect(normalisePlay({ artic: { ttY: 7.3, jaw: -0.1 } })).toEqual({ artic: { jaw: -0.1 } })
    const play = { source: { pressure: 8 }, artic: { ttX: 6.6, ttY: 7.3 } }
    expect(normalisePlay(play)).toEqual(play)
    expect(tipPlaced(play)).toBe(true)
    expect(tipPlaced({ artic: { ttX: 6.6 } })).toBe(false)
    expect(normalisePlay({ artic: { jaw: -0.5 } })).toEqual({ artic: { jaw: -0.1 } })
    const old = { source: { f0: 220, glide: 0.1 }, artic: { jaw: 0.5, tbX: 3, velum: -0.2 } }
    expect(normalisePlay(old)).toEqual(old)
  })
  it('sets the tip mode on state changes', () => {
    expect([articFlag(true), articFlag(false), articFlag(true, false), articFlag(false, true), articFlag(true, true), articFlag(false, false)]).toEqual([0, 1, 0, 1, 2, 2])
  })
  it('blend the body pitch geometrically', () => {
    expect(defaultF0({ female: 0, child: 0 })).toBe(110)
    expect(defaultF0({ female: 1, child: 0 })).toBe(205)
    expect(defaultF0({ female: 0, child: 1 })).toBe(260)
    expect(defaultF0({ female: 0.5, child: 0 })).toBeCloseTo(Math.sqrt(110 * 205), 9)
  })
  it('keep only known controls, inside their ranges', () => {
    expect(normalisePlay({ source: { f0: 5000, pressure: 'x', glide: 0.1 }, artic: { jaw: -1, nope: 1 } })).toEqual({ source: { f0: 1100, glide: 0.1 }, artic: { jaw: -0.1 } })
    expect(normalisePlay({ source: {}, artic: { lipWidth: NaN } })).toBeUndefined()
    expect(voiceState({ female: 1, child: 0, breathiness: 0.3, play: { artic: { lipWidth: 0.1 } } }).source.f0).toBe(205)
  })
})

describe('speech', () => {
  it('plans consonant pads with the site options', () => {
    const o = { female: 0, child: 0, rate: 1, f0: 110 }
    const plan = padPlan('s', 'i', o)
    const phrases = [{ segments: call('tokenizeIpa', { text: 'ˈisi' }), intonation: 'flat' }]
    const direct = call<typeof plan>('planPhrases', { phrases, options: { body: { female: 0, child: 0 }, rate: 1, f0: 110, t0: 0 } })
    const ipa = (p: typeof plan) => (p.segments as { ipa: string }[]).map(s => s.ipa)
    expect(ipa(plan)).toEqual(['i', 's', 'i'])
    expect(plan.gestures).toEqual(direct.gestures)
    expect(ipa(planSpeech('ˈisi', { ...o, ipa: true })!.plan)).toEqual(ipa(plan))
  })
  it('transcribes as the site does', () => {
    const plan = planSpeech('Hello. Can you hear me?', { female: 0, child: 0, rate: 1, f0: 110 })!
    expect(plan.transcription).toBe('həlˈoʊ | kən ju hˈiɹ mi?')
    expect(transcribe(plan.phrases)).toBe(plan.transcription)
    expect(plan.plan.end).toBeGreaterThan(1)
  })
  it('reads Turkish by its own rules', () => {
    const plan = planSpeech(EXAMPLES.tr[0], { lang: 'tr', female: 0, child: 0, rate: 1, f0: 110 })!
    expect(plan.transcription).toContain('|')
    expect(plan.transcription).not.toBe(planSpeech(EXAMPLES.tr[0], { female: 0, child: 0, rate: 1, f0: 110 })!.transcription)
  })
  it('a slower rate takes longer', () => {
    const at = (rate: number) => planSpeech(EXAMPLES.en[1], { female: 0, child: 0, rate, f0: 110 })!.plan.end
    expect(at(0.5)).toBeGreaterThan(at(1) * 1.5)
    expect(at(1.8)).toBeLessThan(at(1) * 0.8)
  })
  it('says nothing for empty or unreadable text', () => {
    expect(planSpeech('   ', { female: 0, child: 0, rate: 1, f0: 110 })).toBeNull()
    expect(planSpeech('...', { female: 0, child: 0, rate: 1, f0: 110 })).toBeNull()
  })
  it('lists the lines with something to say', () => {
    expect(textLines(' a \n\n b\r\nc ')).toEqual(['a', 'b', 'c'])
    expect(speechLines({ text: 'Hello there.\n...\nGood bye.', female: 0, child: 0, rate: 1, f0: 110 }).lines).toEqual(['Hello there.', 'Good bye.'])
    expect(textForLang(EXAMPLES.en[2], 'en', 'tr')).toBe(EXAMPLES.tr[0])
    expect(textForLang('my own words', 'en', 'tr')).toBe('my own words')
  })
  it('a clip with no notes says its text at its start; with notes, a line per note, cycling', () => {
    const clip: Clip = { id: 's', start: 4, length: 8, notes: [], speech: { text: 'One.\nTwo.\nThree.', rate: 1 } }
    const [part] = planVoiceTrack(voiceTrack([clip]), map, () => [], la())
    const job = part.job as SpeechJob
    expect(job).toMatchObject({ kind: 'speech', f0: 110, rate: 1, from: 0, notes: null })
    expect(part.startSec).toBeCloseTo(2 - 0.5, 9)
    expect(speechUtterances(job)).toHaveLength(1)
    const noted = { ...clip, speech: { ...clip.speech!, from: 2 }, notes: [0, 1, 2].map(i => ({ start: i * 2, dur: 1, pitch: 60 + i, vel: 1 })) }
    const says = speechUtterances(planVoiceTrack(voiceTrack([noted]), map, () => [], la())[0].job as SpeechJob)
    expect(says.map(s => [s.t, s.semis, s.plan.transcription])).toEqual([
      [0.5, 0, planSpeech('Three.', { female: 0, child: 0, rate: 1, f0: 110 })!.transcription],
      [1.5, 1, planSpeech('One.', { female: 0, child: 0, rate: 1, f0: 110 })!.transcription],
      [2.5, 2, planSpeech('Two.', { female: 0, child: 0, rate: 1, f0: 110 })!.transcription],
    ])
  })
  it('renders sound, and the Pitch control moves it', () => {
    const clip: Clip = { id: 's', start: 0, length: 8, notes: [], speech: { text: 'Hello.', rate: 1 } }
    const base = planVoiceTrack(voiceTrack([clip]), map, () => [], la())[0].job as SpeechJob
    const high = planVoiceTrack(voiceTrack([clip], { play: { source: { f0: 220 } } }), map, () => [], la())[0].job as SpeechJob
    expect(high.f0).toBe(220)
    const a = renderJob(base), b = renderJob(high)
    expect(a.length).toBe(Math.ceil((0.5 + planSpeech('Hello.', { female: 0, child: 0, rate: 1, f0: 110 })!.plan.end + 0.4) * 44100))
    expect(rms(a)).toBeGreaterThan(0.005)
    expect(rms(b)).toBeGreaterThan(0.005)
    expect(a.slice(0, b.length)).not.toEqual(b.slice(0, a.length))
  }, 60_000)
})

describe('play clips', () => {
  const clip: Clip = { id: 'p', start: 0, length: 4, notes: [{ start: 0, dur: 2, pitch: 57, vel: 1 }, { start: 1, dur: 2, pitch: 64, vel: 1 }], play: true }
  it('preserves old jobs and carries placed tips in Play and speech jobs', () => {
    const speech: Clip = { id: 's', start: 0, length: 4, notes: [], speech: { text: 'Hello', rate: 1 } }
    const track = voiceTrack([clip, speech])
    const state = voiceState({ female: 0, child: 0, ...track.voice! })
    const source = SOURCE_SLOTS.map(k => state.source[k])
    const artic = ARTIC_SLOTS.map(k => state.artic[k])
    const jobs = planVoiceTrack(track, map, () => [], la()).map(p => p.job)
    expect(jobs).toEqual([
      { kind: 'play', female: 0, child: 0, source, artic, events: [
        { t: 0.5, f0: 220, gate: 1 }, { t: 1, f0: 440 * 2 ** (-5 / 12), gate: 1 },
        { t: 1.5, f0: 440 * 2 ** (-5 / 12), gate: 1 }, { t: 2, gate: 0 },
      ] },
      { kind: 'speech', female: 0, child: 0, source, artic, rate: 1, f0: 110, text: 'Hello', from: 0, notes: null },
    ])
    track.voice!.play = { artic: { ttX: 6.6, ttY: 7.3 } }
    for (const job of planVoiceTrack(track, map, () => [], la()).map(p => p.job as PlayJob | SpeechJob)) {
      expect(job.placed).toBe(true)
      expect(job.artic[ARTIC_SLOTS.indexOf('ttX')]).toBe(6.6)
      expect(job.artic[ARTIC_SLOTS.indexOf('ttY')]).toBe(7.3)
    }
  })
  it('follow the site keys: pitch per note, legato fall-back, breath off with the last', () => {
    const job = planVoiceTrack(voiceTrack([clip]), map, () => [], la())[0].job as PlayJob
    expect(job.events).toEqual([
      { t: 0.5, f0: 220, gate: 1 },
      { t: 1, f0: 440 * 2 ** (-5 / 12), gate: 1 },
      { t: 1.5, f0: 440 * 2 ** (-5 / 12), gate: 1 },
      { t: 2, gate: 0 },
    ])
  })
  it('sound, and a mouth control changes the sound', () => {
    const plain = planVoiceTrack(voiceTrack([clip]), map, () => [], la())[0].job as PlayJob
    const round = planVoiceTrack(voiceTrack([clip], { play: { artic: { lipWidth: 0 } } }), map, () => [], la())[0].job as PlayJob
    const a = renderJob(plain), b = renderJob(round)
    expect(a.length).toBe(Math.ceil((2 + 0.6) * 44100))
    expect(rms(a.subarray(44100, 2 * 44100))).toBeGreaterThan(0.01)
    expect(rms(a.subarray(0, 0.4 * 44100))).toBeLessThan(1e-4)
    let diff = 0
    for (let i = 0; i < a.length; i++) diff += (a[i] - b[i]) ** 2
    expect(Math.sqrt(diff / a.length)).toBeGreaterThan(0.002)
  }, 60_000)
})

describe('saved songs', () => {
  it('a sung clip without Play controls plans the very job it did', () => {
    const clip: Clip = { id: 'c', start: 0, length: 2, notes: [{ start: 0, dur: 1, pitch: 60, vel: 1 }], lyrics: 'la' }
    const job = planVoiceTrack(voiceTrack([clip]), map, () => [la()], la())[0].job as VoiceJob
    expect(Object.keys(job)).toEqual(['female', 'child', 'vibrato', 'breathiness', 'firstHz', 'phrases'])
  })
  it('a Pitch setting alone leaves sung clips alone; other controls reach them', () => {
    const clip: Clip = { id: 'c', start: 0, length: 2, notes: [{ start: 0, dur: 1, pitch: 60, vel: 1 }], lyrics: 'la' }
    const pitchOnly = planVoiceTrack(voiceTrack([clip], { play: { source: { f0: 300 } } }), map, () => [la()], la())[0].job as VoiceJob
    expect('play' in pitchOnly).toBe(false)
    const rough = planVoiceTrack(voiceTrack([clip], { play: { source: { f0: 300, roughness: 0.8 } } }), map, () => [la()], la())[0].job as VoiceJob
    expect(rough.play).toEqual({ source: { roughness: 0.8 } })
  })
  it('a project round trip keeps speech and play clips and the controls', () => {
    const track = voiceTrack([
      { id: 's', start: 0, length: 4, notes: [], speech: { text: 'Hi.', lang: 'tr', rate: 1.25, from: 1 } },
      { id: 'p', start: 4, length: 4, notes: [{ start: 0, dur: 1, pitch: 60, vel: 1 }], play: true },
    ], { play: { source: { pressure: 12 }, artic: { velum: 0.5 } } })
    const project = migrateProject(JSON.parse(JSON.stringify({ v: 2, name: 'x', bpm: 120, tracks: [track] })))
    const t = project.tracks[0]
    expect(t.voice?.play).toEqual({ source: { pressure: 12 }, artic: { velum: 0.5 } })
    expect(t.clips[0].speech).toEqual({ text: 'Hi.', lang: 'tr', rate: 1.25, from: 1 })
    expect(t.clips[1].play).toBe(true)
  })
})
