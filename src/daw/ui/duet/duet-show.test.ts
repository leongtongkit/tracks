import { describe, expect, it, vi } from 'vitest'
import type { DawApp } from '../../daw-app'
import { teleBytes, wavBytes } from '../../../show/testdata'
import { importShow } from '../../../show/import'
import { activeSyllable, clearActiveShow, DuetShow, foldShowLyrics, getActiveShow, getShowVoice } from './duet-show'

const json = (name: string, value: unknown) => new File([JSON.stringify(value)], name)
export const files = () => [
  json('show.json', { title: 'Duet', audio: 'a.wav', voices: [{ name: 'Singer', melody: 'm.json', tele: 't.tele' }, { name: 'Silent' }] }),
  json('m.json', { bpm: 120, t0: 0, lyrics: 'la re', notes: [[60, 1], [0, 1], [62, 1]], syllables: [{ text: 'la', wordEnd: true }, { text: 're', wordEnd: true }] }),
  new File([wavBytes(8000, 1)], 'a.wav'), new File([teleBytes([{ f0: 100, rms: 0, clock: 0 }])], 't.tele'),
]
export function stubApp() {
  const tracks: any[] = []
  const app = {
    project: { bpm: 120 }, transport: { positionBeat: () => 0 },
    setBpm: vi.fn((bpm: number) => { app.project.bpm = bpm }),
    addTrack: vi.fn((kind: string) => { const track = { id: String(tracks.length), kind, name: '', clips: kind === 'voice' ? [{}] : [], mixer: { mute: false } }; tracks.push(track); return track }),
    setMixer: vi.fn((id: string, patch: object) => Object.assign(tracks[Number(id)].mixer, patch)),
    importAudioFile: vi.fn(async () => ({})), emit: vi.fn(),
  }
  return { app: app as unknown as DawApp, tracks, raw: app }
}
describe('duet show', () => {
  it('imports editable tracks and keeps timing and telemetry in the runtime registry', async () => {
    clearActiveShow()
    const { app, tracks, raw } = stubApp()
    const show = await DuetShow.open(app, files())
    expect(getActiveShow()).toBe(show)
    expect(raw.setBpm).toHaveBeenCalledWith(120)
    expect(tracks).toHaveLength(2)
    expect(tracks[0]).toMatchObject({ name: 'Singer', mixer: { mute: true }, clips: [{ lyrics: 'la re', start: 0, length: 3, notes: [{ pitch: 60, start: 0, dur: 1, vel: 1 }, { pitch: 62, start: 2, dur: 1, vel: 1 }] }] })
    expect(tracks[1]).toMatchObject({ name: 'Duet', mixer: { mute: false } })
    expect(raw.importAudioFile).toHaveBeenCalledWith(expect.any(File), '1', 0)
    const entry = getShowVoice('0')!
    expect(entry.tele?.frames).toBe(1)
    expect(getShowVoice('1')).toBeUndefined()
    expect([-1, 0.1, 0.5, 1.1, 1.5].map(t => activeSyllable(entry, t))).toEqual([null, 'la', null, 're', null])
  })
})

describe('lyrics-only melodies', () => {
  it('folds the lyrics through the engine and shows the same syllables', async () => {
    vi.mock('../../voice/renderer', () => ({ syllablesForWords: async (text: string) => text.split(/\s+/).filter(Boolean).map(word => word.endsWith('-') ? { text: word.slice(0, -1), wordEnd: false } : { text: word, wordEnd: true }) }))
    clearActiveShow()
    const { app } = stubApp()
    const json = (name: string, value: unknown) => new File([JSON.stringify(value)], name)
    const show = await DuetShow.open(app, [json('show.json', { title: 'L', audio: 'a.wav', voices: [{ name: 'S', melody: 'm' }] }),
      json('m', { bpm: 120, t0: 0.3, lyrics: 'do re- re', notes: [[60, 1], [62, 1], [64, 1]] }),
      new File([wavBytes(8000, 1)], 'a.wav')])
    expect(show).toBeTruthy()
    const entry = getShowVoice('0')!
    expect([-1, 0.5, 1.1, 1.7, 2.3].map(t => activeSyllable(entry, t))).toEqual([null, 'do', 're-', 're', null])
    vi.restoreAllMocks()
  })
})

describe('fold guards', () => {
  it('leaves an instrumental melody (no lyrics) unfolded instead of throwing', async () => {
    clearActiveShow()
    const { app, tracks } = stubApp()
    const json = (name: string, value: unknown) => new File([JSON.stringify(value)], name)
    await DuetShow.open(app, [json('show.json', { title: 'I', audio: 'a.wav', voices: [{ name: 'V', melody: 'm' }] }),
      json('m', { bpm: 120, t0: 0.3, lyrics: '', notes: [[60, 1]] }),
      new File([wavBytes(8000, 1)], 'a.wav')])
    expect(getShowVoice('0')).toBeTruthy()
    expect(tracks[0].clips[0].notes).toHaveLength(1)
    expect([-1, 0.5, 1.1].map(t => activeSyllable(getShowVoice('0')!, t))).toEqual([null, null, null])
  })
  it('foldShowLyrics folds once and is skipped on the second call', async () => {
    const json = (name: string, value: unknown) => new File([JSON.stringify(value)], name)
    const show = await importShow([json('show.json', { title: 'F', audio: 'a.wav', voices: [{ name: 'V', melody: 'm' }] }),
      json('m', { bpm: 120, lyrics: 'do re', notes: [[60, 1], [62, 1]] }),
      new File([wavBytes(8000, 1)], 'a.wav')])
    expect(show.voices[0].needsSyllabification).toBe(true)
    await foldShowLyrics(show)
    expect(show.voices[0].notes.map(n => n.syllable)).toEqual(['do', 're'])
    await foldShowLyrics(show) // no double fold, no throw
    expect(show.voices[0].notes.map(n => n.syllable)).toEqual(['do', 're'])
  })
})
