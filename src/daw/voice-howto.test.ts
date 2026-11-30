import { describe, expect, it, vi } from 'vitest'
import { DawApp } from './daw-app'
import { migrateProject, newTrack } from './project'

vi.mock('./voice/voice-clips', () => ({ syncVoices: vi.fn(), ensureVoices: vi.fn() }))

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
