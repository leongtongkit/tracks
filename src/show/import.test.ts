import { describe, expect, it } from 'vitest'
import { importShow, melodySpans } from './import'
import { teleBytes, wavBytes } from './testdata'

const jsonFile = (name: string, data: unknown) => new File([JSON.stringify(data)], name)
const melody = (notes: [number, number][], syllables?: { text: string; wordEnd: boolean; melisma?: boolean }[]) =>
  jsonFile('m', { bpm: 120, lyrics: 'la la', notes, syllables })
const showFiles = (voices: unknown[], extra: Record<string, unknown> = {}) => [
  jsonFile('show.json', { title: 'T', audio: 'a.wav', voices, ...extra }),
  new File([wavBytes(8000, 2)], 'a.wav'),
]

describe('CHIMERA show import', () => {
  it('imports audio timing, telemetry bytes and melody notes with syllables', async () => {
    const show = await importShow([
      jsonFile('show.json', {
        title: 'T', audio: 'a.wav', bpm: 100,
        spell: { do: 'doh' },
        voices: [{ name: 'Lower', tele: 'l.tele', melody: 'm' }, { name: 'Upper', melody: 'u.json' }],
      }),
      new File([wavBytes(8000, 2)], 'a.wav'),
      new File([teleBytes([{ f0: 110, rms: 0, clock: 0 }])], 'l.tele'),
      melody([[60, 1.5], [0, 2], [62, 0.5]], [{ text: 'la', wordEnd: true }, { text: 'la', wordEnd: false }]),
      jsonFile('u.json', {
        bpm: 120, lyrics: 'do re mi fa',
        notes: [[60, 1], [62, 1], [64, 1], [65, 1]],
        syllables: [
          { text: 'do', wordEnd: true }, { text: 're', wordEnd: true },
          { text: 'mi', wordEnd: false }, { text: 'fa', wordEnd: true, melisma: true },
        ],
      }),
    ])
    expect(show.title).toBe('T')
    expect(show.downbeat).toBeUndefined()
    expect(show.audio).toMatchObject({ sampleRate: 8000, durationSec: 2 })
    expect(show.voices.map((v) => v.name)).toEqual(['Lower', 'Upper'])
    const lower = show.voices[0]
    expect(lower.notes).toEqual([
      { midi: 60, startBeat: 0, lengthBeat: 1.5, syllable: 'la' },
      { midi: 62, startBeat: 3.5, lengthBeat: 0.5, syllable: 'la-' },
    ])
    expect(lower.hasMelody).toBe(true)
    expect(lower.lyrics).toBe('la la')
    expect(lower.melodyBpm).toBe(120)
    expect(lower.t0).toBe(0.3)
    expect(lower.needsSyllabification).toBe(false)
    expect(lower.teleBytes!.byteLength).toBe(48 + 4 * 185 * 1)
    expect(melodySpans(lower)).toEqual([[0.3, 1.05], [2.05, 2.3]])
    // the spell map respells, a non-word-end syllable takes a hyphen, and a melisma inherits its parent
    expect(show.voices[1].notes.map((n) => n.syllable)).toEqual(['doh', 're', 'mi-', 'mi-'])
    expect(show.voices[1].needsSyllabification).toBe(false)
    expect(show.voices[1].teleBytes).toBeUndefined()
  })

  it('defers syllabification when the melody has no explicit syllables', async () => {
    const show = await importShow(showFiles([{ name: 'v', melody: 'm' }]).concat(melody([[60, 1]])))
    expect(show.voices[0].needsSyllabification).toBe(true)
    expect(show.voices[0].notes[0].syllable).toBeUndefined()
  })

  it('rejects a missing show.json, bad shapes and mismatched syllables', async () => {
    await expect(importShow([])).rejects.toThrow('Missing file: show.json')
    await expect(importShow([jsonFile('show.json', 'nope')])).rejects.toThrow('show.json is not an object')
    await expect(importShow(showFiles([]))).rejects.toThrow('show.json needs a non-empty voices list')
    await expect(importShow([jsonFile('show.json', { audio: 'x', voices: [1] })])).rejects.toThrow('every voice needs a name')
    await expect(importShow(showFiles([{ name: 'v', melody: 'm' }]).concat(jsonFile('m', { lyrics: '', notes: [[60, 1]] }))))
      .rejects.toThrow('m needs a positive bpm')
    await expect(importShow(showFiles([{ name: 'v', melody: 'm' }]).concat(jsonFile('m', { bpm: 60, lyrics: '', notes: [[60, 0]] }))))
      .rejects.toThrow('note 0 is not [midi, beats] with beats > 0')
    await expect(importShow(showFiles([{ name: 'v', melody: 'm' }]).concat(melody([[60, 1], [62, 1]], [{ text: 'a', wordEnd: true }]))))
      .rejects.toThrow('1 syllables for 2 notes')
  })

  it('reads WAV timing and treats a truncated chunk as unknown', async () => {
    const show = await importShow([jsonFile('show.json', { title: 'T', audio: 'a.wav', voices: [{ name: 'v' }] }), new File([wavBytes(8000, 1)], 'a.wav')])
    expect(show.audio).toMatchObject({ sampleRate: 8000, durationSec: 1 })
    const truncated = await importShow([jsonFile('show.json', { title: 'T', audio: 'a.wav', voices: [{ name: 'v' }] }), new File([wavBytes(8000, 1).slice(0, 40)], 'a.wav')])
    expect(truncated.audio).toMatchObject({ durationSec: 0, sampleRate: 0 })
  })
})
