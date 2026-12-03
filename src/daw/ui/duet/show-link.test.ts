import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { fetchShowFiles, linkedShowId, openShowLink } from './show-link'
import { importShow } from '../../../show/import'
import { TeleTrack } from '../../../show/tele'

// a server holding `files` under /shows/<id>/, answering 404 for anything else
const server = (files: Record<string, string | Uint8Array>) => {
  const asked: string[] = []
  const get = async (url: string): Promise<Response> => {
    asked.push(url)
    const body = files[url]
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(body as BodyInit)
  }
  return { get, asked }
}
const show = (data: unknown) => JSON.stringify(data)

describe('a link that opens a show', () => {
  it('takes only plain folder names, as the site does', () => {
    expect(linkedShowId('demo')).toBe('demo')
    expect(linkedShowId('my_show-2')).toBe('my_show-2')
    for (const bad of ['', '../demo', 'a/b', 'demo.json', 'a b', '%2e%2e']) expect(linkedShowId(bad)).toBeNull()
  })

  it('fetches show.json and each file it names once, from /shows/<id>/', async () => {
    const { get, asked } = server({
      '/shows/x/show.json': show({ title: 'X', audio: 'mix.wav', voices: [{ name: 'A', tele: 'a.tele', melody: 'm.json' }, { name: 'B', melody: 'm.json' }, null] }),
      '/shows/x/mix.wav': 'w', '/shows/x/a.tele': 't', '/shows/x/m.json': '{}',
    })
    const files = await fetchShowFiles('x', get)
    expect(files.map(f => f.name)).toEqual(['show.json', 'mix.wav', 'a.tele', 'm.json'])
    expect(asked).toEqual(['/shows/x/show.json', '/shows/x/mix.wav', '/shows/x/a.tele', '/shows/x/m.json'])
    expect(await files[1].text()).toBe('w')
  })

  it('never fetches a file outside the show folder', async () => {
    const { get, asked } = server({ '/shows/x/show.json': show({ audio: '../../secret.wav', voices: [] }) })
    await expect(fetchShowFiles('x', get)).rejects.toThrow(/not a file in the show's folder/)
    expect(asked).toEqual(['/shows/x/show.json'])
  })

  it('opens the files through the given import, and says nothing', async () => {
    const { get } = server({ '/shows/x/show.json': show({ audio: 'a.wav', voices: [] }), '/shows/x/a.wav': 'w' })
    const open = vi.fn(async (_: File[]) => {}), say = vi.fn()
    await openShowLink('x', open, say, get)
    expect(open.mock.calls[0][0].map(f => f.name)).toEqual(['show.json', 'a.wav'])
    expect(say).not.toHaveBeenCalled()
  })

  it('says there is no such show for an unknown or unusable id, and opens nothing', async () => {
    const { get } = server({})
    for (const id of ['nope', '../x']) {
      const open = vi.fn(async (_: File[]) => {}), say = vi.fn()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await openShowLink(id, open, say, get)
      expect(open).not.toHaveBeenCalled()
      expect(say).toHaveBeenCalledWith(`There is no show called “${id}”.`)
    }
  })

  it('says a broken show could not open: a missing file, bad JSON, or a folder the importer refuses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = [
      { '/shows/b/show.json': show({ audio: 'gone.wav', voices: [] }) },
      { '/shows/b/show.json': '{ not json' },
    ]
    for (const files of broken) {
      const say = vi.fn(), open = vi.fn(async (_: File[]) => {})
      await openShowLink('b', open, say, server(files).get)
      expect(open).not.toHaveBeenCalled()
      expect(say).toHaveBeenCalledWith('The show “b” could not open: a file in it is missing or unreadable.')
    }
    const say = vi.fn()
    await openShowLink('b', importShow as unknown as (f: File[]) => Promise<void>, say, server({ '/shows/b/show.json': show({ audio: 'a.wav', voices: [] }), '/shows/b/a.wav': 'w' }).get)
    expect(say).toHaveBeenCalledWith('The show “b” could not open: a file in it is missing or unreadable.')
  })

  it('the hosted demo show imports: two voices with their notes, readings and the mix', async () => {
    const dir = new URL('../../../../public/shows/demo/', import.meta.url)
    const get = async (url: string): Promise<Response> => {
      try { return new Response(readFileSync(new URL(url.replace('/shows/demo/', ''), dir))) } catch { return new Response('', { status: 404 }) }
    }
    const parsed = await importShow(await fetchShowFiles('demo', get))
    expect(parsed.title).toBe('Demo duet')
    expect(parsed.audio.sampleRate).toBe(48000)
    expect(parsed.audio.durationSec).toBeGreaterThan(3)
    expect(parsed.voices.map(v => [v.name, v.lyrics, v.notes.length, v.needsSyllabification])).toEqual([
      ['Lower', 'do re mi fa', 4, true], ['Upper', 'so la ti la', 4, true],
    ])
    for (const v of parsed.voices) expect(TeleTrack.parse(v.teleBytes!).frames).toBeGreaterThan(100)
  })
})
