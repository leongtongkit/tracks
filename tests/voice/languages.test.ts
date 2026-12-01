// Singing in other languages and scripts: Latin words read as English or Turkish, Hangul, kana,
// Cyrillic and pinyin read by the engine itself, Chinese characters through the Mandarin word list.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { migrateProject, newTrack } from '../../src/daw/project'
import { emptySong } from '../../src/daw/templates'
import { loadEngine, loadMandarin, lyricsToSyllables } from '../../src/daw/voice/engine'
import { lyricNoteCount } from '../../src/daw/voice/plan'
import { MANDARIN_ERROR, needsMandarin, syllableReader } from '../../src/daw/voice/mandarin'

const phonemes = (text: string, lang?: 'tr'): string => JSON.stringify(lyricsToSyllables(text, lang).map(s => (s as unknown as Record<string, unknown>).phonemes ?? s))
const mandarin = (): string => gunzipSync(readFileSync('src/vendor/chimera/mandarin.txt.gz')).toString('utf8')
const SONG = '长亭 - 外，古道边'

beforeAll(async () => {
  await loadEngine(readFileSync('src/vendor/chimera/chimera.wasm'), gunzipSync(readFileSync('src/vendor/chimera/cmudict.txt.gz')).toString('utf8'))
})

describe('reading language', () => {
  it('reads the same Latin line differently as Turkish', () => {
    const line = 'Merhaba, ben havadan yapılmış bir sesim.'
    expect(phonemes(line, 'tr')).not.toBe(phonemes(line))
    expect(phonemes(line)).toBe(phonemes(line, undefined))
  })

  it('counts 13 notes for the Turkish line as tr and 11 as en', () => {
    const line = 'Merhaba, ben havadan yapılmış bir sesim.'
    expect(lyricNoteCount(line, t => lyricsToSyllables(t, 'tr'))).toBe(13)
    expect(lyricNoteCount(line, t => lyricsToSyllables(t))).toBe(11)
  })

  it.each(['안녕하세요', 'さくら さくら', 'Но́чью ве́тер ти́хо поёт.', 'nǐ hǎo shì jiè'])('sings %s', text => {
    const syllables = lyricsToSyllables(text)
    expect(syllables.length).toBeGreaterThan(0)
    for (const s of syllables) {
      const body = JSON.stringify(s)
      expect(body).not.toMatch(/""/)
      expect(s.text.length).toBeGreaterThan(0)
    }
  })
})

describe('Mandarin word list', () => {
  it('only Chinese characters need it', () => {
    expect(needsMandarin(['hello', 'nǐ hǎo', 'さくら'])).toBe(false)
    expect(needsMandarin(['hello', SONG])).toBe(true)
  })

  it('Korean, Japanese kana and Cyrillic do not need it; every Han block does', () => {
    expect(needsMandarin(['안녕하세요 반갑습니다', '한글', 'ㄱㅏ'])).toBe(false)
    expect(needsMandarin(['さくら サクラ', 'Но́чью ве́тер'])).toBe(false)
    for (const han of ['㐀', '一', '鿿', '豈', '﫿']) expect(needsMandarin([han]), han.codePointAt(0)!.toString(16)).toBe(true)
  })

  it('gives one syllable per character once loaded', async () => {
    const read = syllableReader(async () => mandarin(), loadMandarin, lyricsToSyllables)
    const line = '长亭外，古道边，芳草碧连天'
    const [syllables] = await read([line])
    expect(syllables).toHaveLength(Array.from(line).filter(c => /\p{Script=Han}/u.test(c)).length)
  })

  it('loads the list once, and only when asked', async () => {
    let fetched = 0
    const read = syllableReader(async () => { fetched++; return mandarin() }, loadMandarin, lyricsToSyllables)
    await read(['hello'])
    expect(fetched).toBe(0)
    await read([SONG]); await read([SONG])
    expect(fetched).toBe(1)
  })

  it('reports an error instead of singing nothing when the list cannot be loaded, then tries again', async () => {
    let ok = false
    const read = syllableReader(async () => (ok ? mandarin() : null), loadMandarin, lyricsToSyllables)
    await expect(read([SONG])).rejects.toThrow(MANDARIN_ERROR)
    expect(MANDARIN_ERROR).toBe('Chinese words could not be loaded')
    ok = true
    expect((await read([SONG]))[0].length).toBeGreaterThan(0)
  })
})

describe('voice language in the project', () => {
  const withVoice = (voice: Record<string, unknown>) => {
    const p = emptySong()
    const t = newTrack('Voice', { kind: 'voice' })
    p.tracks.push(t)
    const raw = JSON.parse(JSON.stringify(p))
    raw.tracks.at(-1).voice = { body: 'female', vibrato: 35, breathiness: 0.15, ...voice }
    return migrateProject(raw).tracks.at(-1)!.voice!
  }

  it('keeps tr and drops anything else', () => {
    expect(withVoice({ lang: 'tr' }).lang).toBe('tr')
    for (const bad of ['en', 'TR', 'fr', 1, null, true]) expect('lang' in withVoice({ lang: bad })).toBe(false)
  })

  it('writes no lang for a song without one', () => {
    const voice = withVoice({})
    expect(JSON.stringify(voice)).toBe(JSON.stringify({ body: 'female', vibrato: 35, breathiness: 0.15, lyricRules: 2 }))
  })
})
