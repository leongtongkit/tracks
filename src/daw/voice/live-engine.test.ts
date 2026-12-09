// Vitest runs this file in Node; the application TypeScript config omits Node types.
// @ts-ignore Node types are installed only by some dependencies.
import { readFileSync } from 'node:fs'
// @ts-ignore Node types are installed only by some dependencies.
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { newTrack } from '../project'
import { lyricSlots } from './lyrics'
import { assignSyllables } from './plan'
import { tidySyllableLabels } from './syllable-labels'

vi.mock('./renderer', () => ({ liveBenchmark: vi.fn(), syllablesForWords: vi.fn() }))
vi.mock('../../vendor/chimera/chimera', async importOriginal => {
  const actual = await importOriginal<typeof import('../../vendor/chimera/chimera')>()
  return { ...actual, call: vi.fn(actual.call) }
})

import { call } from '../../vendor/chimera/chimera'
import { loadEngine, lyricsToSyllables } from './engine'
import { LiveSinging } from './live'
import { syllablesForWords } from './renderer'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
  vi.mocked(syllablesForWords).mockImplementation(async text => lyricsToSyllables(text.replace(/_/g, '').replace(/\+/g, ' ')))
})

describe('chip seeks with real syllables', () => {
  for (const rules of [1, 2] as const) {
    it(`sings each chip from Twinkle under rules ${rules}`, async () => {
      const text = 'Twin-kle, twin-kle, lit-tle star ~, how I won-der what you are.'
      const slots = lyricSlots(text, lyricsToSyllables, rules)
      const notes = assignSyllables([{ notes: slots.length, slots }], lyricsToSyllables('la')[0])[0]
      const all = notes.flatMap(n => n.syllables)
      const labels = tidySyllableLabels(all.map(s => s.text), all.map(s => s.wordEnd))
      const live = new LiveSinging({} as AudioContext, {} as AudioNode)
      const state = live as any
      state.node = { port: { postMessage: vi.fn() } }; state.la = lyricsToSyllables('la')
      await live.refreshWords('clip', text, rules)
      const voice = { ...newTrack('Voice', { kind: 'voice' }).voice!, lyricRules: rules }
      notes.forEach((note, i) => {
        if (note.from?.src.kind !== 'syllable') return
        live.seekWord('clip', text, rules, { clipId: 'clip', src: note.from.src }, labels[i])
        live.on(60, 96, 'clip', text, voice)
        expect(vi.mocked(call).mock.lastCall?.[1]).toMatchObject({ syl: { text: note.syllables[0].text } })
      })
    })
  }
})


describe('live legato planning', () => {
  it('includes the previous LO off-glide only for legato', () => {
    const syllables = lyricsToSyllables('hello world')
    const lo = syllables[1], world = syllables[2]
    const body = { female: 0, child: 0 }
    const options = { body, vibrato: 35, tag: 2 }
    const detached = call<import('../../vendor/chimera/types').Gesture[]>('planNoteOn', { syl: world, midi: 52, options })
    const legato = call<import('../../vendor/chimera/types').Gesture[]>('planNoteOn', { syl: world, midi: 52, options: { ...options, legatoFrom: { syl: lo, midi: 50 } } })
    expect(detached.some(g => g.label === 'u')).toBe(false)
    const u = legato.findIndex(g => g.label === 'u')
    expect(u).toBeGreaterThanOrEqual(0)
    expect(legato.findIndex(g => g.label === 'ɝ')).toBeGreaterThan(u)
  })
})

describe('English possessives', () => {
  const sounds = (word: string) => lyricsToSyllables(word).map(s => s.onset.map(x => x.ipa).join('') + s.nucleus.ipa + s.coda.map(x => x.ipa).join('')).join('')
  it("sings 's and s' on a dictionary word as the word plus its s, and leaves -ed and -es words as they were", () => {
    expect(sounds("silicon's")).toBe('sɪləkənz')
    expect(sounds("memory's")).toBe('mɛmɚiz')
    expect(sounds("quartz's")).toBe('kwɔɹtsɪz')
    expect(sounds("cobalt's")).toBe('koʊbɔlts')
    expect(sounds("womens'")).toBe('wɪmənz')
    expect(sounds('walked')).toBe('wɔkt')
    expect(sounds('boxes')).toBe('bɑksəz')
    expect(sounds('prised')).toBe('pɹaɪsd')
  })
})
