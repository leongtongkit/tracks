import { afterEach, describe, expect, it, vi } from 'vitest'
import { DawApp } from './daw-app'
import { settings } from './settings'

vi.mock('./song-engine', () => ({
  SongEngine: class {
    masterGain = { gain: { setTargetAtTime: vi.fn() } }
    syncTracks(): Promise<void> { return Promise.resolve() }
  },
}))

class FakeAudioContext {
  state = 'running'
  currentTime = 0
  destination = {}
  constructor(readonly options: AudioContextOptions) {}
  createGain() { return { connect: vi.fn(), gain: { setTargetAtTime: vi.fn() } } }
}

const previousLightMode = settings.lightMode
afterEach(() => {
  settings.lightMode = previousLightMode
  vi.unstubAllGlobals()
})

describe('audio start latency', () => {
  it.each([
    ['on', false, 'balanced'],
    ['off', false, 'interactive'],
    ['on', true, 'interactive'],
  ] as const)('uses %s light mode and recording=%s to select %s', (mode, recording, hint) => {
    settings.lightMode = mode
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('document', { addEventListener: vi.fn() })
    const app = new DawApp()
    app.recording = recording
    app.ensureAudio()
    expect((app.audioCtx() as unknown as FakeAudioContext).options.latencyHint).toBe(hint)
  })
})
