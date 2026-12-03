import { describe, expect, it, vi } from 'vitest'
import type { Syllable } from '../../vendor/chimera/types'
import { newTrack } from '../project'

vi.mock('../../vendor/chimera/chimera', () => ({ call: vi.fn((name: string) => name === 'catalog' ? { exhaleLabel: 'exhale' } : []), chimeraModule: vi.fn(), initChimera: vi.fn() }))
vi.mock('./renderer', () => ({ liveBenchmark: vi.fn(), syllablesForWords: vi.fn() }))

import { LiveSinging } from './live'
import { liveBenchmark, syllablesForWords } from './renderer'
import { liveVoiceInfo } from './voice-clips'
import { call } from '../../vendor/chimera/chimera'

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
      await live.on(60, 96, 'clip', 'hello', newTrack('Voice', { kind: 'voice' }).voice!)
      expect(liveVoiceInfo()).toEqual({ slow: true, benchmarkMs: 600 })
      expect(addModule).toHaveBeenCalledOnce()
      expect(connect).toHaveBeenCalledWith(input)
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'voice', pitch: 60 }))
    } finally {
      vi.unstubAllGlobals()
      vi.mocked(syllablesForWords).mockReset()
    }
  })
  it('cancels a released press before readiness and preserves held presses in order', async () => {
    const postMessage = vi.fn()
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const state = live as any
    let resolveNode!: (node: AudioWorkletNode) => void
    state.ready = new Promise<AudioWorkletNode>(resolve => { resolveNode = resolve })
    vi.mocked(syllablesForWords).mockImplementation(async text => [syl(text)])
    const voice = newTrack('Voice', { kind: 'voice' }).voice!
    const a = live.on(60, 96, 'clip', 'hello', voice)
    live.off(60)
    const b = live.on(62, 96, 'clip', 'hello', voice)
    const node = { port: { postMessage } } as unknown as AudioWorkletNode
    state.node = node; resolveNode(node)
    await Promise.all([a, b])
    expect(postMessage.mock.calls.filter(([m]) => m.type === 'voice').map(([m]) => m.pitch)).toEqual([62])
    live.stop()
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'off' })
  })
  it('posts in the caller task when ready, and waits only for new words', async () => {
    const postMessage = vi.fn()
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const node = { port: { postMessage } } as unknown as AudioWorkletNode
    const state = live as any
    state.node = node
    state.ready = Promise.resolve(node)
    let resolveWords!: (value: Syllable[]) => void
    vi.mocked(syllablesForWords).mockReturnValueOnce(new Promise(resolve => { resolveWords = resolve }))
    const voice = newTrack('Voice', { kind: 'voice' }).voice!

    const pending = live.on(60, 96, 'clip', 'hello', voice)
    expect(pending).toBeInstanceOf(Promise)
    expect(postMessage).not.toHaveBeenCalled()
    resolveWords([syl('hello')])
    await pending
    expect(postMessage).toHaveBeenCalledTimes(2)
    postMessage.mockClear()
    expect(live.on(62, 96, 'clip', 'hello', voice)).toBeUndefined()
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'voice', pitch: 62 }))
    live.off(62)
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'schedule' }))
    live.off(60)
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'rest' })
  })
})


describe('seeking live singing from a chip', () => {
  const words = 'Twin-kle, twin-kle, lit-tle star ~, how I won-der what you are.'
  const parts = ['Twin', 'kle', 'twin', 'kle', 'lit', 'tle', 'star', 'how', 'I', 'won', 'der', 'what', 'you', 'are']
  const ends = [false, true, false, true, false, true, true, true, true, false, true, true, true, true]
  const sources = [[0,0], [0,1], [1,0], [1,1], [2,0], [2,1], [3,0], [4,0], [5,0], [6,0], [6,1], [7,0], [8,0], [9,0]]
  for (const rules of [1, 2] as const) {
    it(`sings each clicked syllable with rules ${rules}`, async () => {
      const voice = { ...newTrack('Voice', { kind: 'voice' }).voice!, lyricRules: rules }
      const live = new LiveSinging({} as AudioContext, {} as AudioNode)
      const state = live as any
      state.node = { port: { postMessage: vi.fn() } }
      const syllables = parts.map((text, i) => ({ ...syl(text), wordEnd: ends[i] }))
      if (rules === 2) syllables.splice(7, 0, { ...syl('~'), melisma: true })
      state.words.set('clip', { text: words, rules, value: syllables, pending: Promise.resolve(syllables) })
      for (let i = 0; i < parts.length; i++) {
        const [word, index] = sources[i]
        live.seekWord('clip', words, rules, { clipId: 'clip', src: { kind: 'syllable', word, index } }, parts[i])
        live.on(60, 96, 'clip', words, voice)
        expect(vi.mocked(call).mock.lastCall?.[1]).toMatchObject({ syl: { text: parts[i] } })
      }
    })
  }
  it('leaves the next syllable alone for holds, carry-over, and uncertain words or text', () => {
    const voice = { ...newTrack('Voice', { kind: 'voice' }).voice!, lyricRules: 1 as const }
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const state = live as any
    state.node = { port: { postMessage: vi.fn() } }
    const syllables = [syl('one'), syl('two'), syl('three')]
    state.words.set('clip', { text: 'one two three', rules: 1, value: syllables, pending: Promise.resolve(syllables) })
    live.on(60, 96, 'clip', 'one two three', voice)
    live.seekWord('clip', 'one two three', 1, { clipId: 'clip', src: { kind: 'mark', mark: 0 } }, '~')
    live.seekWord('clip', 'one two three', 1, { clipId: 'other', src: { kind: 'syllable', word: 2, index: 0 } }, 'three')
    live.seekWord('clip', 'new words', 1, { clipId: 'clip', src: { kind: 'syllable', word: 2, index: 0 } }, 'three')
    live.seekWord('clip', 'one two three', 1, { clipId: 'clip', src: { kind: 'syllable', word: 2, index: 0 } }, 'wrong')
    live.on(62, 96, 'clip', 'one two three', voice)
    expect(vi.mocked(call).mock.lastCall?.[1]).toMatchObject({ syl: { text: 'two' } })
  })
  it('starts the words over when the reading language changes, as when the words change', () => {
    const en = { ...newTrack('Voice', { kind: 'voice' }).voice!, lyricRules: 1 as const }
    const tr = { ...en, lang: 'tr' as const }
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const state = live as any
    state.node = { port: { postMessage: vi.fn() } }
    const english = [syl('ben'), syl('ha'), syl('va')]
    const turkish = [syl('ben'), syl('ha'), syl('va'), syl('dan')]
    state.words.set('clip', { text: 'ben havadan', rules: 1, value: english, pending: Promise.resolve(english) })
    live.on(60, 96, 'clip', 'ben havadan', en)
    live.on(62, 96, 'clip', 'ben havadan', en)
    expect(vi.mocked(call).mock.lastCall?.[1]).toMatchObject({ syl: { text: 'ha' } })
    state.words.set('clip', { text: 'ben havadan', rules: 1, lang: 'tr', value: turkish, pending: Promise.resolve(turkish) })
    live.on(64, 96, 'clip', 'ben havadan', tr)
    expect(vi.mocked(call).mock.lastCall?.[1]).toMatchObject({ syl: { text: 'ben' } })
  })
})

describe('no words, and the next-key mark', () => {
  it('with no words a key sings the site\'s "ah": no consonant, the vowel ɑ', () => {
    const voice = { ...newTrack('Voice', { kind: 'voice' }).voice!, lyricRules: 1 as const }
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const state = live as any
    state.node = { port: { postMessage: vi.fn() } }
    state.words.set('empty', { text: '', rules: 1, value: [], pending: Promise.resolve([]) })
    live.on(60, 96, 'empty', '', voice)
    expect(vi.mocked(call).mock.lastCall).toEqual(['planNoteOn', expect.objectContaining({ syl: { text: 'ah', onset: [], nucleus: { ipa: 'ɑ', stress: 1 }, coda: [], wordEnd: true, phraseEnd: false } })])
    expect(live.nextSyllable('empty', '', 1)).toBeNull()
  })
  it('names the syllable the next key sings, as seekWord counts them, and says when it moves', () => {
    const words = 'one two-three ~ four'
    const voice = { ...newTrack('Voice', { kind: 'voice' }).voice!, lyricRules: 1 as const }
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const state = live as any
    state.node = { port: { postMessage: vi.fn() } }
    const moved = vi.fn(); live.onCursor = moved
    const syllables = [syl('one'), { ...syl('two'), wordEnd: false }, syl('three'), { ...syl('~'), melisma: true }, syl('four')]
    // before the words are read, the first syllable is next
    expect(live.nextSyllable('clip', words, 1)).toEqual({ word: 0, index: 0, holds: 0 })
    state.words.set('clip', { text: words, rules: 1, value: syllables, pending: Promise.resolve(syllables) })
    const seen = []
    for (let i = 0; i < 6; i++) { seen.push(live.nextSyllable('clip', words, 1)); live.on(60 + i, 96, 'clip', words, voice) }
    expect(seen).toEqual([
      { word: 0, index: 0, holds: 0 }, { word: 1, index: 0, holds: 0 }, { word: 1, index: 1, holds: 0 },
      { word: 1, index: 1, holds: 1 }, { word: 2, index: 0, holds: 0 }, { word: 0, index: 0, holds: 0 },
    ])
    expect(moved).toHaveBeenCalledTimes(6)
    live.seekWord('clip', words, 1, { clipId: 'clip', src: { kind: 'syllable', word: 2, index: 0 } }, 'four')
    expect(live.nextSyllable('clip', words, 1)).toEqual({ word: 2, index: 0, holds: 0 })
    live.seekStart('clip', words, 1)
    expect(live.nextSyllable('clip', words, 1)).toEqual({ word: 0, index: 0, holds: 0 })
    expect(moved).toHaveBeenCalledTimes(8)
    // other words (an edit not read yet) start over
    expect(live.nextSyllable('clip', 'one two', 1)).toEqual({ word: 0, index: 0, holds: 0 })
  })
})

describe('Breathe and Whisper on the live voice (the site\'s gate and source)', () => {
  const setup = () => {
    const postMessage = vi.fn()
    const live = new LiveSinging({} as AudioContext, {} as AudioNode)
    const node = { port: { postMessage } } as unknown as AudioWorkletNode
    const state = live as any
    state.node = node
    state.ready = Promise.resolve(node)
    return { live, postMessage, sent: (type: string) => postMessage.mock.calls.map(([m]) => m).filter(m => m.type === type) }
  }
  const voiced = (m: { source: number[] }) => m.source[10]
  const playClip = { id: 'p', start: 0, length: 4, notes: [], play: true as const }

  it('Breathe opens the gate with no key down, and again closes it', async () => {
    const { live, sent } = setup()
    const voice = newTrack('Voice', { kind: 'voice' }).voice!
    await live.breathe(true, voice)
    expect(live.breathing).toBe(true)
    expect(sent('state')).toHaveLength(1)
    expect(voiced(sent('state')[0])).toBe(1)
    expect(sent('gate').map(m => m.level)).toEqual([1])
    await live.breathe(false, voice)
    expect(live.breathing).toBe(false)
    expect(sent('gate').map(m => m.level)).toEqual([1, 0])
  })
  it('while breathing, letting go of a Play key leaves the breath on (gate = held || keys)', async () => {
    const { live, sent } = setup()
    const voice = newTrack('Voice', { kind: 'voice' }).voice!
    await live.breathe(true, voice)
    await live.press(57, 96, playClip, 'k', voice)
    live.release(57)
    expect(sent('gate').map(m => m.level)).toEqual([1, 1, 1])
    await live.breathe(false, voice)
    expect(sent('gate').at(-1)!.level).toBe(0)
    // without Breathe, the last key's release closes it
    await live.press(57, 96, playClip, 'k', voice)
    live.release(57)
    expect(sent('gate').at(-1)!.level).toBe(0)
  })
  it('Whisper sends a voiceless source for Play keys and Breathe, and the voiced one when it goes off', async () => {
    const { live, sent } = setup()
    const voice = { ...newTrack('Voice', { kind: 'voice' }).voice!, whisper: true as const }
    await live.breathe(true, voice)
    expect(voiced(sent('state').at(-1)!)).toBe(0)
    await live.press(60, 96, playClip, 'k', voice)
    expect(voiced(sent('state').at(-1)!)).toBe(0)
    const { whisper: _off, ...plain } = voice
    live.update(plain)
    expect(voiced(sent('state').at(-1)!)).toBe(1)
  })
  it('a sung key or Stop ends the breath, and listeners hear it', async () => {
    const { live } = setup()
    const voice = newTrack('Voice', { kind: 'voice' }).voice!
    const heard: boolean[] = []
    live.onBreath(on => heard.push(on))
    await live.breathe(true, voice)
    live.stop()
    expect(live.breathing).toBe(false)
    expect(heard).toEqual([true, false])
  })
})

describe('live engine load', () => {
  it('uses the context-limited rate and rebuilds lighter on sustained load', async () => {
    const { liveEngine, setLiveEngine } = await import('./voice-clips')
    const postMessage = vi.fn()
    const nodes: { port: { postMessage: typeof postMessage; onmessage: ((e: any) => void) | null }; connect: () => void }[] = []
    const Node = vi.fn().mockImplementation(() => {
      const node = { port: { postMessage, onmessage: null }, connect: vi.fn() }
      nodes.push(node); return node
    })
    vi.stubGlobal('AudioWorkletNode', Node)
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(liveBenchmark).mockResolvedValue(100)
    try {
      setLiveEngine({ running: false, load: 0, rate: 48000, light: false, overloaded: false })
      const context = (sampleRate: number) => ({ sampleRate, audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) } } as unknown as AudioContext)
      const a = new LiveSinging(context(96000), {} as AudioNode)
      await (a as any).prepare()
      expect(Node.mock.calls[0][2].processorOptions.rate).toBe(48000)
      const b = new LiveSinging(context(44100), {} as AudioNode)
      await (b as any).prepare()
      expect(Node.mock.calls[1][2].processorOptions.rate).toBe(44100)
      for (let t = 0; t < 5000; t += 16) {
        now.mockReturnValue(t)
        nodes[0].port.onmessage!({ data: { type: 'load', load: 1.5, rate: 48000 } })
      }
      expect(liveEngine()).toMatchObject({ running: true, load: 1.5, rate: 48000 })
      expect(postMessage).toHaveBeenCalledWith({ type: 'rate', rate: 32000 })
      nodes[0].port.onmessage!({ data: { type: 'rebuilt', rate: 32000 } })
      expect(liveEngine()).toMatchObject({ light: true, rate: 32000 })
      nodes[0].port.onmessage!({ data: { type: 'load', load: 0.2, rate: 32000, idle: true } })
      expect(liveEngine()).toMatchObject({ running: false, load: 0.2 })
      const c = new LiveSinging(context(96000), {} as AudioNode)
      await (c as any).prepare()
      expect(Node.mock.calls[2][2].processorOptions.rate).toBe(32000)
    } finally {
      setLiveEngine({ running: false, load: 0, rate: 48000, light: false, overloaded: false })
      vi.restoreAllMocks(); vi.unstubAllGlobals()
    }
  })
})
