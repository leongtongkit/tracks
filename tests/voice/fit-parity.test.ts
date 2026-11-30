import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Syllable } from '../../src/vendor/chimera/types'
import { defaultVoice } from '../../src/daw/project'
import { demoSongs, loadEngine, lyricsToSyllables } from '../../src/daw/voice/engine'
import { lyricSlots } from '../../src/daw/voice/lyrics'
import { fitClip } from '../../src/daw/voice/fit-clip'
import * as port from '../../src/daw/voice/fit'
import { tunes, type Tune } from '../../src/daw/voice/tunes'

// The parity tests run the engine's own fitter beside ours; they need a checkout of its source at the
// pinned commit (CHIMERA_SOURCE=<path>) and are skipped without one.
const SOURCE = process.env.CHIMERA_SOURCE
let upstream: typeof port
let moods: Tune[]
beforeAll(async () => {
  if (SOURCE) {
    const bundle = await build({
      entryPoints: [`${SOURCE}/src/song/fit.ts`],
      bundle: true, write: false, format: 'esm', platform: 'node',
      plugins: [{ name: 'type-stubs', setup(b) {
        b.onResolve({ filter: /(?:wasm\/types|song\/tunes|\.\/tunes)(?:\.ts)?$/ }, () => ({ path: 'types', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export {}', loader: 'ts' }))
      } }],
    })
    upstream = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`)
  }
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
  moods = tunes(demoSongs()).slice(0, 6)
})

const syl = (text: string, wordEnd = true, phraseEnd = false, melisma = false): Syllable => ({
  text, onset: [{ ipa: 'l', dur: 0.1 }], nucleus: { ipa: 'a', stress: 1 }, coda: [{ ipa: 'n' }], wordEnd, phraseEnd,
  ...(melisma ? { melisma: true, pitch: [{ at: 'end', len: 0.2, max: 0.1, st: 2 }] } : {}),
})
const fixtures: [string, Syllable[]][] = [
  ['short', [syl('one'), syl('two', true, true)]],
  ['long split at word ends', Array.from({ length: 25 }, (_, i) => syl(`s${i}`, i % 3 === 2, i === 24))],
  ['merge lines', [syl('oh', true, true), ...Array.from({ length: 6 }, (_, i) => syl(`m${i}`, true, i === 5)), syl('end', true, true)]],
  ['word ends', Array.from({ length: 17 }, (_, i) => syl(`w${i}`, i === 2 || i === 9 || i === 15, i === 16))],
  ['melisma', [syl('sing'), syl('~', true, false, true), syl('on', true, true)]],
  ['empty', []],
]

describe.skipIf(!SOURCE)('upstream fitter parity', () => {
  for (let mood = 0; mood < 6; mood++) for (const [name, input] of fixtures) for (const shift of [-12, 0, 7]) {
    it(`mood ${mood + 1}, ${name}, shift ${shift}`, () => {
      const tune = moods[mood]
      expect(port.phraseSize(tune)).toEqual(upstream.phraseSize(tune))
      expect(port.lines(input, port.phraseSize(tune))).toEqual(upstream.lines(input, upstream.phraseSize(tune)))
      expect(port.fitSong(tune, input, shift)).toEqual(upstream.fitSong(tune, input, shift))
      expect(port.la(tune)).toEqual(upstream.la(tune))
    })
  }
})

describe('fit clip', () => {
  const slots = (text: string) => lyricSlots(text, lyricsToSyllables, 2)
  it('keeps both syllables of joined words in the flat source indices', () => {
    const text = 'of+the air'
    const result = fitClip(moods[0], text, slots(text), defaultVoice())
    const flat = slots(text).flatMap(s => s.syllables)
    expect(flat.map(s => s.text)).toEqual(['of', 'the', 'air'])
    expect(result).toEqual({ lyrics: text, ...port.fitSong(moods[0], flat) })
    expect(result.from).toContain(1)
  })
  it.each(['~', '-'])('turns the explicit %s slot into a melisma', mark => {
    const text = `sing ${mark} on`
    const result = fitClip(moods[1], text, slots(text), defaultVoice())
    const source = [slots(text)[0].syllables[0], { text: '~', onset: [], nucleus: slots(text)[0].syllables[0].nucleus, coda: [], melisma: true, wordEnd: true, phraseEnd: false }, slots(text)[2].syllables[0]]
    expect(result).toEqual({ lyrics: text, ...port.fitSong(moods[1], source) })
    expect(result.from).toContain(1)
  })
  it('indexes a hold after joined syllables in the flat source', () => {
    const text = 'of+the ~ air'
    const parsed = slots(text)
    const previous = parsed[0].syllables[1]
    const flat = [...parsed[0].syllables, { text: '~', onset: [], nucleus: previous.nucleus, coda: [], melisma: true, wordEnd: previous.wordEnd, phraseEnd: false }, ...parsed[2].syllables]
    const result = fitClip(moods[1], text, parsed, defaultVoice())
    expect(result).toEqual({ lyrics: text, ...port.fitSong(moods[1], flat) })
    expect(result.from).toContain(2)
  })
  it.each(['', ' \n '])('fits la lyrics for empty input %j', text => {
    const result = fitClip(moods[1], text, [], defaultVoice())
    const lyrics = port.la(moods[1])
    expect(result.lyrics).toBe(lyrics)
    expect(result.notes.length).toBeGreaterThan(0)
    expect(result).toEqual({ lyrics, ...port.fitSong(moods[1], lyricsToSyllables(lyrics)) })
  })
  it('maps a ready song to its own flattened words one per note, cycling as needed', () => {
    const text = 'of+the air'
    const tune: Tune = { ...moods[1], lyrics: text, phrases: [[[60, 1], [61, 1], [62, 2], [63, 1], [64, 2]]] }
    const result = fitClip(tune, text, slots(text), defaultVoice(), 7)
    const own = slots(text).flatMap(s => s.syllables)
    expect(result.lyrics).toBe(text)
    expect(result.from).toEqual([0, 1, 2, 0, 1])
    expect(result.notes).toEqual(tune.phrases[0].map(([midi, beats], i) => ({ midi: midi + 7, beats, syl: own[i % 3] })))
  })
})
