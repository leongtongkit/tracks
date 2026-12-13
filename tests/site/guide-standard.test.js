// The guide standard (docs/guide-standard.md): every guide carries original material made in
// Tracks (a studio screenshot and, where sound is the point, a playable example with a link that
// opens it in the studio), and the genre guides do not share a skeleton of headings. Guides written
// before the standard are listed in guides-not-rebuilt.json until they are rebuilt; that list only
// shrinks, and every new guide must meet the standard from its first day.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { describe, test, expect } from 'vitest'
import { buildExample } from '../../src/daw/guide-example'
import { PRESETS } from '../../src/patch/presets'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const posts = JSON.parse(read('public/blog/posts.json'))
const pending = new Set(JSON.parse(read('tests/site/guides-not-rebuilt.json')))
const article = (slug) => read(`public/blog/${slug}.html`).split('<article')[1]?.split('</article>')[0] ?? ''
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
const FAQ = 'Frequently asked questions'
const isGenreGuide = (slug) => /^(how-to-)?make-/.test(slug)
const headings = (slug) => [...article(slug).matchAll(/<h[23][^>]*>([^<]*)</g)].map(m => m[1].replace(/\s+/g, ' ').trim())

describe('guide standard', () => {
  test('the not-yet-rebuilt list only names guides that exist', () => {
    const slugs = new Set(posts.map(p => p.slug))
    for (const slug of pending) expect(slugs.has(slug), slug).toBe(true)
  })

  const examples = readdirSync(join(root, 'examples/guides')).filter(f => f.endsWith('.json'))
  test.each(examples)('example %s is a valid song description for a published guide', (file) => {
    expect(() => buildExample(JSON.parse(read(`examples/guides/${file}`)))).not.toThrow()
    expect(posts.some(p => `${p.slug}.json` === file), `${file} has no guide`).toBe(true)
  })

  test('an example track can carry its own EQ, and a band out of range is refused', () => {
    const song = (eq) => ({ name: 'EQ', bpm: 120, key: { root: 0, scale: 'major' }, bars: 1, tracks: [{ name: 'Bass', preset: 'Sub Sine', eq, notes: [[0, 36, 1, 0.8]] }] })
    const p = buildExample(song([{ type: 'highpass', freq: 120, gain: 0, q: 0.7 }]))
    expect(p.tracks[0].mixer.eq).toEqual([{ type: 'highpass', freq: 120, gain: 0, q: 0.7, on: true }])
    expect(() => buildExample(song([{ type: 'highpass', freq: 5, gain: 0, q: 0.7 }]))).toThrow(/freq 20..20000/)
    expect(() => buildExample(song([]))).toThrow(/1..8 bands/)
  })

  test('an example track can carry automation points, and a point outside the song or range is refused', () => {
    const song = (auto) => ({ name: 'Auto', bpm: 120, key: { root: 0, scale: 'major' }, bars: 2, tracks: [{ name: 'Pad', preset: 'Warm Pad', auto, notes: [[0, 60, 8, 0.7]] }] })
    const p = buildExample(song({ sendA: [[4, 0.8], [0, 0.1]], volume: [[0, 0.5], [8, 0.9]] }))
    expect(p.tracks[0].auto.sendA).toEqual([{ beat: 0, value: 0.1 }, { beat: 4, value: 0.8 }])
    expect(p.tracks[0].auto.volume).toEqual([{ beat: 0, value: 0.5 }, { beat: 8, value: 0.9 }])
    expect(() => buildExample(song({ sendA: [[0, 0.1], [9, 0.5]] }))).toThrow(/inside the 2 bars/)
    expect(() => buildExample(song({ pan: [[0, -2], [4, 0]] }))).toThrow(/-1..1/)
    expect(() => buildExample(song({ cutoff: [[0, 0], [4, 1]] }))).toThrow(/not an automation target/)
    expect(() => buildExample(song({ volume: [[0, 0.5]] }))).toThrow(/at least 2 points/)
  })

  test('an example track can set its compressor, gate, de-esser, sends and sidechain inside the studio ranges', () => {
    const kick = { name: 'Kick', kit: '909', notes: [[0, 36, 0.5, 0.9]] }
    const pad = (extra) => ({ name: 'Pad', preset: 'Warm Pad', notes: [[0, 60, 4, 0.7]], ...extra })
    const song = (tracks) => ({ name: 'Mix', bpm: 120, key: { root: 0, scale: 'major' }, bars: 1, tracks })
    const p = buildExample(song([kick, pad({ comp: { threshold: -24, ratio: 4, attack: 0.02, release: 0.2, makeup: 1.5 }, gate: { threshold: 0.05, floor: 0 }, deEss: { amount: 0.6, freq: 7000 }, reverb: 0.3, delay: 0.2, duck: { by: 'Kick', amount: 0.7 } })]))
    const m = p.tracks[1].mixer
    expect(m.comp).toEqual({ on: true, threshold: -24, ratio: 4, attack: 0.02, release: 0.2, makeup: 1.5 })
    expect(m.gate.on && m.deEss.on).toBe(true)
    expect([m.sendA, m.sendB]).toEqual([0.3, 0.2])
    expect(m.duck).toEqual({ source: p.tracks[0].id, amount: 0.7 })
    expect(() => buildExample(song([kick, pad({ comp: { threshold: -24, ratio: 40, attack: 0.02, release: 0.2, makeup: 1 } })]))).toThrow(/comp.ratio must be 1..20/)
    expect(() => buildExample(song([kick, pad({ reverb: 2 })]))).toThrow(/send.reverb/)
    expect(() => buildExample(song([kick, pad({ duck: { by: 'Nobody', amount: 0.5 } })]))).toThrow(/another track/)
  })

  test('an example can carry tempo changes like the ruler makes them, inside the example only', () => {
    const song = (tempoMap) => ({ name: 'Tempo', bpm: 90, key: { root: 0, scale: 'major' }, bars: 4, tempoMap, tracks: [{ name: 'Kick', kit: '808', notes: [[0, 36, 0.25, 0.8]] }] })
    expect(buildExample(song(undefined)).tempoMap).toEqual([])
    expect(buildExample(song([{ beat: 12, bpm: 120 }, { beat: 8, bpm: 100 }])).tempoMap).toEqual([{ beat: 8, bpm: 100 }, { beat: 12, bpm: 120 }])
    expect(() => buildExample(song([{ beat: 0, bpm: 100 }]))).toThrow(/not inside the example/)
    expect(() => buildExample(song([{ beat: 16, bpm: 100 }]))).toThrow(/not inside the example/)
    expect(() => buildExample(song([{ beat: 8, bpm: 300 }]))).toThrow(/20..240/)
  })

  test('an example track can be a SoundFont track with no bank loaded, but not also a preset or a kit', () => {
    const song = (track) => ({ name: 'Bank', bpm: 90, key: { root: 0, scale: 'major' }, bars: 1, tracks: [{ name: 'Piano', notes: [[0, 60, 1, 0.7]], ...track }] })
    const p = buildExample(song({ soundfont: true }))
    expect(p.tracks[0].kind).toBe('soundfont')
    expect(p.tracks[0].soundfont.id).toBeNull()
    expect(() => buildExample(song({ soundfont: true, preset: 'Warm Pad' }))).toThrow(/not more than one/)
    expect(() => buildExample(song({ soundfont: true, kit: '808' }))).toThrow(/not more than one/)
  })

  const rebuilt = posts.map(p => p.slug).filter(slug => !pending.has(slug))
  test.each(rebuilt)('%s carries its own picture or sound made in Tracks', (slug) => {
    const body = article(slug)
    const media = [...body.matchAll(/<(img|audio)\b[^>]*>/g)].map(m => m[0]).filter(tag => (attr(tag, 'src') ?? '').startsWith('/media/guides/'))
    expect(media.length, 'no image or audio from /media/guides/').toBeGreaterThan(0)
    for (const tag of media) {
      expect(existsSync(join(root, 'public', attr(tag, 'src'))), `${attr(tag, 'src')} is missing`).toBe(true)
      if (tag.startsWith('<img')) {
        expect((attr(tag, 'alt') ?? '').length, `${attr(tag, 'src')} needs alt text`).toBeGreaterThan(10)
        expect(attr(tag, 'width') && attr(tag, 'height'), `${attr(tag, 'src')} needs width and height`).toBeTruthy()
      }
    }
    // every example audio is followed by a link that opens the same song in the studio
    for (const m of body.matchAll(/<audio\b[^>]*src="\/media\/guides\/[^"]+"[^>]*>[\s\S]*?<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)) {
      expect(m[2].trim()).toBe('Open this example in the studio')
      const hash = m[1].match(/^\/studio#s=1\.([A-Za-z0-9_-]+)$/)?.[1]
      expect(hash, 'the link is not a studio share link').toBeTruthy()
      const song = JSON.parse(inflateRawSync(Buffer.from(hash, 'base64url')).toString('utf8'))
      expect(Array.isArray(song.tracks) && song.tracks.length > 0, 'the share link holds no song').toBe(true)
    }
  })

  // A preset plays at its oscillators' octave: Sub Sine sounds two octaves under the written
  // note, so a bass written where it should sound comes out below hearing.
  const octave = new Map(PRESETS.map(d => [d.name, d.patch.osc?.length ? Math.max(...d.patch.osc.map(o => o.octave ?? 0)) : 0]))
  test.each(examples)('every synth part of example %s sounds at C1 or above', (file) => {
    for (const t of JSON.parse(read(`examples/guides/${file}`)).tracks) {
      if (!t.preset || !t.notes.length) continue
      const sounding = t.notes.map(n => n[1] + 12 * octave.get(t.preset)).sort((a, b) => a - b)
      expect(sounding[Math.floor(sounding.length / 2)], `"${t.name}" (${t.preset}) sounds below C1: write it higher`).toBeGreaterThanOrEqual(24)
    }
  })

  test.each(examples)('the studio link in the guide for %s holds that example\'s notes', (file) => {
    const slug = file.replace(/\.json$/, '')
    const hash = article(slug).match(/href="\/studio#s=1\.([A-Za-z0-9_-]+)"/)?.[1]
    expect(hash, 'the guide has no studio share link').toBeTruthy()
    const shared = JSON.parse(inflateRawSync(Buffer.from(hash, 'base64url')).toString('utf8'))
    for (const t of JSON.parse(read(`examples/guides/${file}`)).tracks) {
      const got = shared.tracks.find(s => s.name === t.name)?.clips.flatMap(c => c.notes.map(n => `${c.start + n.start}:${n.pitch}`)).sort()
      expect(got, `"${t.name}" in the link differs from the example file: run the example tool with --write`).toEqual(t.notes.map(n => `${n[0]}:${n[1]}`).sort())
    }
  })

  test(`no heading other than "${FAQ}" appears in more than 3 genre guides`, () => {
    const genre = posts.map(p => p.slug).filter(isGenreGuide)
    const count = new Map()
    for (const slug of genre) for (const h of new Set(headings(slug))) if (h !== FAQ) count.set(h, (count.get(h) ?? 0) + 1)
    // headings that only not-yet-rebuilt guides share are left until those guides are rebuilt
    const offending = [...count].filter(([h, n]) => n > 3 && genre.some(slug => !pending.has(slug) && headings(slug).includes(h)))
    expect(offending).toEqual([])
  })
})
