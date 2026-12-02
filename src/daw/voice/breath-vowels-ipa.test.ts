import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { call } from '../../vendor/chimera/chimera'
import { migrateProject, newTrack, TempoMap, type Clip, type TrackData } from '../project'
import { formants, loadEngine, planSpeech, renderJob, skippedIpa, vowelTable } from './engine'
import { engineState, planVoiceTrack, type PlayJob, type SpeechJob } from './plan'
import { ipaPhraseTexts, skippedLines } from './speech'
import { SOURCE_SLOTS } from './voice-state'
import { articForFormants, fromUV, mapRange, nearestVowel, toUV, VOWEL_KEYS, vowelPoints } from './vowel-space'

// Phase 7 of the CHIMERA parity: Whisper on Play notes, the vowel map's space, and speech typed as IPA.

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
const voiced = SOURCE_SLOTS.indexOf('voiced')

describe('Whisper', () => {
  const play: Clip = { id: 'p', start: 0, length: 4, notes: [{ start: 0, dur: 2, pitch: 57, vel: 1 }], play: true }
  it('makes Play notes voiceless, and leaves the state of sung and spoken voices voiced', () => {
    const voice = voiceTrack([], { whisper: true }).voice!
    expect(engineState(voice, true).source[voiced]).toBe(0)
    expect(engineState(voice).source[voiced]).toBe(1)
    expect(engineState({ ...voice, whisper: undefined }, true).source[voiced]).toBe(1)
  })
  it('renders a whispered Play clip that differs from the voiced one', () => {
    const plain = planVoiceTrack(voiceTrack([play]), map, () => [], la())[0].job as PlayJob
    const soft = planVoiceTrack(voiceTrack([play], { whisper: true }), map, () => [], la())[0].job as PlayJob
    expect(soft.source[voiced]).toBe(0)
    const a = renderJob(plain), b = renderJob(soft)
    expect(rms(b.subarray(22050, 44100))).toBeGreaterThan(1e-4)
    let diff = 0
    for (let i = 0; i < a.length; i++) diff += (a[i] - b[i]) ** 2
    expect(Math.sqrt(diff / a.length)).toBeGreaterThan(0.002)
  }, 60_000)
  it('is kept with the song, and a song without it loads without it', () => {
    const on = migrateProject(JSON.parse(JSON.stringify({ v: 2, name: 'x', bpm: 120, tracks: [voiceTrack([play], { whisper: true })] })))
    expect(on.tracks[0].voice?.whisper).toBe(true)
    const off = migrateProject(JSON.parse(JSON.stringify({ v: 2, name: 'x', bpm: 120, tracks: [voiceTrack([play])] })))
    expect('whisper' in off.tracks[0].voice!).toBe(false)
  })
})

describe('the vowel map', () => {
  it('plots the calibrated vowels of the body, without the ones the site leaves off the map', () => {
    const male = vowelPoints(vowelTable(), { female: 0, child: 0 })
    expect(male.map(v => v.ipa)).toContain('i')
    expect(male.map(v => v.ipa)).not.toContain('ɿ')
    expect(male.map(v => v.ipa)).not.toContain('æ̞')
    const i = male.find(v => v.ipa === 'i')!
    expect(i.F1).toBe(vowelTable().vowelTargets.male.i.formants[0])
    // a blend between bodies blends the tables by the body's weights
    const half = vowelPoints(vowelTable(), { female: 0.5, child: 0 }).find(v => v.ipa === 'i')!
    expect(half.F2).toBeCloseTo((vowelTable().vowelTargets.male.i.formants[1] + vowelTable().vowelTargets.female.i.formants[1]) / 2, 6)
  })
  it('maps log scaled axes both ways, inside the body\'s range', () => {
    const body = { female: 1, child: 0 }
    expect(mapRange(body)).toEqual({ f1: [280, 1150], f2: [800, 3200] })
    const { F1, F2 } = fromUV(body, 0.25, 0.75)
    const back = toUV(body, F1, F2)
    expect(back.u).toBeCloseTo(0.25, 9)
    expect(back.v).toBeCloseTo(0.75, 9)
    expect(fromUV(body, -1, 2)).toEqual(fromUV(body, 0, 1))
  })
  it('on a calibrated vowel sets that vowel\'s mouth, and the engine hears a vowel near it there', () => {
    const body = { female: 0, child: 0 }
    const c = vowelTable()
    const vowels = vowelPoints(c, body)
    for (const ipa of ['i', 'ɑ', 'u']) {
      const v = vowels.find(x => x.ipa === ipa)!
      const artic = articForFormants(vowels, c.neutral, v.F1, v.F2)
      for (const k of VOWEL_KEYS) expect(artic[k]).toBeCloseTo(v.artic[k] ?? c.neutral[k], 2)
      // the tract's own formants land by the vowel (ɑ's shape sounds nearest a in this body, on the site too)
      const fm = formants(body, { ...c.neutral, ...artic })
      expect(nearestVowel(vowels, fm[0], fm[1])).toBe(ipa === 'ɑ' ? 'a' : ipa)
    }
  })
  it('between vowels, blends the four nearest', () => {
    const c = vowelTable()
    const vowels = vowelPoints(c, { female: 0, child: 0 })
    const a = articForFormants(vowels, c.neutral, 500, 1500)
    for (const k of VOWEL_KEYS) {
      const values = vowels.map(v => v.artic[k] ?? c.neutral[k])
      expect(a[k]).toBeGreaterThanOrEqual(Math.min(...values) - 1e-9)
      expect(a[k]).toBeLessThanOrEqual(Math.max(...values) + 1e-9)
    }
  })
})

describe('speech typed as IPA', () => {
  const o = { female: 0, child: 0, rate: 1, f0: 110 }
  it('reads the symbols as written, in no language, a phrase per mark', () => {
    expect(ipaPhraseTexts('ˈhɛloʊ. wɝld | ə\nnu')).toEqual(['ˈhɛloʊ', 'wɝld', 'ə', 'nu'])
    const plan = planSpeech('ˈhɛloʊ', { ...o, ipa: true })!
    expect(plan.phrases).toHaveLength(1)
    expect(plan.phrases[0].segments.map(s => s.ipa)).toEqual(['h', 'ɛ', 'l', 'oʊ'])
    expect(plan.plan.gestures.length).toBeGreaterThan(0)
    // the same text read as English words is planned otherwise (or not at all)
    expect(JSON.stringify(planSpeech('ˈhɛloʊ', o)?.plan ?? null)).not.toBe(JSON.stringify(plan.plan))
  })
  it('names the symbols it skips, a line per kind', () => {
    const r = skippedIpa('ˈhɛloʊ ʘ')
    expect(r).toEqual({ unknown: ['ʘ'], noSound: [], ignoredMarks: [] })
    expect(skippedLines(r)).toEqual([{ what: 'unknown', symbols: ['ʘ'] }])
    expect(skippedLines(skippedIpa('ˈhɛloʊ'))).toEqual([])
    // the line with the skipped symbol still says the rest
    expect(planSpeech('ˈhɛloʊ ʘ', { ...o, ipa: true })!.phrases[0].segments.map(s => s.ipa)).toEqual(['h', 'ɛ', 'l', 'oʊ'])
  })
  it('only symbols it cannot say: the notice, and no plan to render', () => {
    expect(skippedIpa('ʘ ǀ').unknown).toEqual(['ʘ', 'ǀ'])
    expect(planSpeech('ʘ ǀ', { ...o, ipa: true })).toBeNull()
  })
  it('a speech clip keeps the choice, renders its IPA, and an old clip plans as it did', () => {
    const clip: Clip = { id: 's', start: 0, length: 4, notes: [], speech: { text: 'ˈhɛloʊ', rate: 1, ipa: true } }
    const job = planVoiceTrack(voiceTrack([clip]), map, () => [], la())[0].job as SpeechJob
    expect(job.ipa).toBe(true)
    expect(rms(renderJob(job))).toBeGreaterThan(1e-3)
    const old: Clip = { id: 's', start: 0, length: 4, notes: [], speech: { text: 'Hello', rate: 1 } }
    expect('ipa' in (planVoiceTrack(voiceTrack([old]), map, () => [], la())[0].job as SpeechJob)).toBe(false)
    const back = migrateProject(JSON.parse(JSON.stringify({ v: 2, name: 'x', bpm: 120, tracks: [voiceTrack([clip])] })))
    expect(back.tracks[0].clips[0].speech).toEqual({ text: 'ˈhɛloʊ', rate: 1, ipa: true })
  }, 60_000)
})
