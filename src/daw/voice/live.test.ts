import { describe, expect, it, vi } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { newTrack } from '../project'

vi.mock('../../vendor/chimera/chimera', () => ({ call: vi.fn(() => ({ gestures: [] })), chimeraModule: vi.fn(), initChimera: vi.fn() }))
vi.mock('./renderer', () => ({ liveBenchmark: vi.fn(), syllablesForWords: vi.fn() }))

import { LiveSinging } from './live'
import { liveBenchmark, syllablesForWords } from './renderer'
import { liveVoiceInfo } from './voice-clips'

const syl = (text: string): Syllable => ({ text, onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false })

describe('live singing readiness', () => {
  it('creates a voice and sings while flagging a slow benchmark', async () => {
    const postMessage = vi.fn()
    const connect = vi.fn()
    const addModule = vi.fn().mockResolvedValue(undefined)
    const input = {} as AudioNode
    vi.stubGlobal('AudioWorkletNode', vi.fn().mockImplementation(() => ({ port: { postMessage }, connect })))
    vi.mocked(liveBenchmark).mockResolvedValueOnce(600)
    vi.mocked(syllablesForWords).mockImplementation(async text => [syl(text)])
    try {
      const live = new LiveSinging({ audioWorklet: { addModule } } as unknown as AudioContext, input)
      await live.on(60, 'clip', 'hello', newTrack('Voice', { kind: 'voice' }).voice!)
      expect(liveVoiceInfo()).toEqual({ slow: true, benchmarkMs: 600 })
      expect(addModule).toHaveBeenCalledOnce()
      expect(connect).toHaveBeenCalledWith(input)
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'on', pitch: 60 }))
    } finally {
      vi.unstubAllGlobals()
      vi.mocked(syllablesForWords).mockReset()
    }
  })
  it('posts in the caller task when ready, and waits only for new words', async () => {
    const postMessage = vi.fn()
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const node = { port: { postMessage } } as unknown as AudioWorkletNode
    const state = live as any
    state.node = node
    state.ready = Promise.resolve(node)
    state.la = [syl('la')]
    state.laPending = Promise.resolve(state.la)
    let resolveWords!: (value: Syllable[]) => void
    vi.mocked(syllablesForWords).mockReturnValueOnce(new Promise(resolve => { resolveWords = resolve }))
    const voice = newTrack('Voice', { kind: 'voice' }).voice!

    const pending = live.on(60, 'clip', 'hello', voice)
    expect(pending).toBeInstanceOf(Promise)
    expect(postMessage).not.toHaveBeenCalled()
    resolveWords([syl('hello')])
    await pending
    expect(postMessage).toHaveBeenCalledTimes(1)
    postMessage.mockClear()
    expect(live.on(62, 'clip', 'hello', voice)).toBeUndefined()
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'on', pitch: 62 }))
    live.off(62)
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'off' })
  })
})
