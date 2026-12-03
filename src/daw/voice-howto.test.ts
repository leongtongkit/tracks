import { describe, expect, it, vi } from 'vitest'
import { DawApp } from './daw-app'
import { migrateProject, newTrack } from './project'

vi.mock('./voice/voice-clips', () => ({ syncVoices: vi.fn(), ensureVoices: vi.fn(), liveVoiceInfo: vi.fn(), liveEngine: vi.fn() }))

describe('singing voice clips', () => {
  it('adds and selects a two-bar in-key clip as one undo step', () => {
    const app = new DawApp()
    app.project.key = { root: 9, scale: 'minor' }
    app.transport.setPosition(9)
    const track = app.addTrack('voice')
    const clip = track.clips[0]
    expect(track.clips).toHaveLength(1)
    expect(clip).toMatchObject({ start: 8, length: 8, lyrics: 'Type your own words here' })
    expect(clip.notes).toHaveLength(8)
    expect(clip.notes.every(n => [0, 2, 3, 5, 7, 8, 10].includes((n.pitch - 9 + 120) % 12))).toBe(true)
    expect(app.selectedClip).toEqual({ trackId: track.id, clipId: clip.id })
    app.undo()
    expect(app.track(track.id)).toBeUndefined()
  })

  it('keeps each note lyric change as a separate undo step', () => {
    const app = new DawApp()
    const track = app.addTrack('voice')
    const clip = track.clips[0]
    app.setClipLyrics(track.id, clip.id, 'Hap _ py birthday', false)
    app.setClipLyrics(track.id, clip.id, 'Hap _ py birth-dee', false)
    app.setClipLyrics(track.id, clip.id, 'Hap  py birth-dee', false)
    app.undo()
    expect(app.clip({ trackId: track.id, clipId: clip.id })?.lyrics).toBe('Hap _ py birth-dee')
    app.undo()
    expect(app.clip({ trackId: track.id, clipId: clip.id })?.lyrics).toBe('Hap _ py birthday')
  })

  it('leaves loaded voice tracks untouched', () => {
    const voice = newTrack('Voice', { kind: 'voice' })
    const project = migrateProject({ v: 2, tracks: [voice] })
    expect(project.tracks[0].clips).toEqual([])
  })

  it('makes one in-key quarter note per returned syllable and restores notes on undo', () => {
    const app = new DawApp()
    app.project.key = { root: 2, scale: 'major' }
    const track = app.addTrack('voice')
    const clip = track.clips[0]
    const old = structuredClone(clip.notes)
    const syllables = ['hel', 'lo', 'there', 'my', 'friend', 'sing', 'with', 'me', 'to', 'day']
    app.makeVoiceNotes(track.id, clip.id, syllables.length)
    expect(clip.notes).toHaveLength(syllables.length)
    expect(clip.length).toBeGreaterThanOrEqual(syllables.length)
    expect(clip.notes.every(n => n.dur === 1 && [0, 2, 4, 5, 7, 9, 11].includes((n.pitch - 2 + 120) % 12))).toBe(true)
    expect(clip.notes.at(-1)!.pitch % 12).toBe(2)
    app.undo()
    expect(app.clip({ trackId: track.id, clipId: clip.id })!.notes).toEqual(old)
  })

})

describe('voice transport and recording', () => {
  it('cancels a pending voice render when Play is pressed again', async () => {
    const { ensureVoices } = await import('./voice/voice-clips')
    let resolve!: () => void
    vi.mocked(ensureVoices).mockReturnValueOnce(new Promise<void>(r => { resolve = r }))
    const app = new DawApp()
    app.addTrack('voice')
    vi.spyOn(app, 'ensureAudio').mockReturnValue({} as never)
    const start = vi.spyOn(app.transport, 'start').mockImplementation(() => {})
    app.togglePlay()
    app.togglePlay()
    resolve()
    await Promise.resolve()
    expect(start).not.toHaveBeenCalled()
  })

  it('ends the previous voice when another key is pressed, and ignores its later release', () => {
    const app = new DawApp()
    const track = app.addTrack('voice')
    const off = vi.fn()
    ;(app as any).liveVoice = { trackId: track.id, instance: { release: off } }
    vi.spyOn(app, 'ensureAudio').mockReturnValue({ channel: () => undefined } as never)
    app.liveNoteOn(60)
    app.liveNoteOn(62)
    app.liveNoteOff(60)
    expect(off.mock.calls).toEqual([[60]])
    app.liveNoteOff(62)
    expect(off.mock.calls).toEqual([[60], [62]])
  })

  it('records played notes on an armed voice track', () => {
    const app = new DawApp()
    const track = app.addTrack('voice')
    track.clips = []
    vi.spyOn(app, 'ensureAudio').mockReturnValue({ channel: () => undefined } as never)
    vi.spyOn(app.transport, 'positionBeat').mockReturnValueOnce(1).mockReturnValueOnce(2)
    Object.defineProperty(app.transport, 'playing', { value: true, configurable: true })
    app.recording = true
    app.liveNoteOn(60, 0.7)
    app.liveNoteOff(60)
    expect(track.clips[0].notes).toEqual([{ start: 1, dur: 1, pitch: 60, vel: 0.7 }])
  })
})
