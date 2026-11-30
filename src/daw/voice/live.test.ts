import { describe, expect, it, vi } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { newTrack } from '../project'

vi.mock('../../vendor/chimera/chimera', () => ({ call: vi.fn(() => ({ gestures: [] })), chimeraModule: vi.fn(), initChimera: vi.fn() }))
vi.mock('./renderer', () => ({ liveBenchmark: vi.fn(), syllablesForWords: vi.fn() }))
vi.mock('./voice-clips', () => ({ setLiveVoiceSlow: vi.fn(), setVoiceStatus: vi.fn(), voiceStatus: vi.fn() }))

import { LiveSinging } from './live'
import { syllablesForWords } from './renderer'

const syl = (text: string): Syllable => ({ text, onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false })

describe('live singing readiness', () => {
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
