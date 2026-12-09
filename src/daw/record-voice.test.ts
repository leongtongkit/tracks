import { describe, expect, test, vi } from 'vitest'
import { DawApp } from './daw-app'
import { newTrack } from './project'

describe('recordVoice track choice', () => {
  function setup() {
    const app = new DawApp()
    const internals = app as unknown as { mic: { recording: boolean; stop(): null } | null; startMic(): Promise<void> }
    vi.spyOn(internals, 'startMic').mockImplementation(async () => {
      internals.mic = { recording: true, stop: () => null }
    })
    const record = vi.spyOn(app, 'toggleRecord').mockImplementation(() => {})
    return { app, record }
  }

  test('uses the armed audio track even when it has a clip', async () => {
    const { app, record } = setup()
    const audio = newTrack('Audio', { kind: 'audio' })
    audio.clips.push({ id: 'clip', start: 0, length: 4, notes: [] })
    app.project.tracks.push(audio)
    app.armedTrackId = audio.id
    const count = app.project.tracks.length
    await app.recordVoice()
    expect(app.armedTrackId).toBe(audio.id)
    expect(app.project.tracks).toHaveLength(count)
    expect(record).toHaveBeenCalledOnce()
  })

  test('uses the first empty audio track or creates one', async () => {
    const { app } = setup()
    const audio = newTrack('Audio', { kind: 'audio' })
    app.project.tracks.push(audio)
    await app.recordVoice()
    expect(app.armedTrackId).toBe(audio.id)
    audio.clips.push({ id: 'clip', start: 0, length: 4, notes: [] })
    app.armedTrackId = app.project.tracks.find(t => t.kind !== 'audio')!.id
    const count = app.project.tracks.length
    await app.recordVoice()
    expect(app.project.tracks).toHaveLength(count + 1)
    expect(app.track(app.armedTrackId!)?.kind).toBe('audio')
  })
})

