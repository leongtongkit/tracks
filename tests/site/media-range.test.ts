import { describe, expect, it } from 'vitest'
import worker from '../../worker.js'

const bytes = Uint8Array.from({ length: 200 }, (_, i) => i)

async function fetchAsset(path: string, range?: string, method = 'GET') {
  const request = new Request(`https://freetracks.app${path}`, {
    method,
    headers: range ? { Range: range } : {},
  })
  const env = { ASSETS: { fetch: async () => new Response(bytes, {
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': '200', ETag: '"test"', 'Cache-Control': 'public' },
  }) } }
  return worker.fetch(request, env)
}

describe('media ranges', () => {
  it.each([
    ['bytes=0-99', 'bytes 0-99/200', 100, 0],
    ['bytes=100-', 'bytes 100-199/200', 100, 100],
    ['bytes=-50', 'bytes 150-199/200', 50, 150],
  ])('serves %s', async (range, contentRange, length, first) => {
    const response = await fetchAsset('/media/video.mp4', range)
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe(contentRange)
    expect(response.headers.get('Content-Length')).toBe(String(length))
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.headers.get('ETag')).toBe('"test"')
    expect(response.headers.get('Cache-Control')).toBe('public')
    const body = new Uint8Array(await response.arrayBuffer())
    expect(body).toEqual(bytes.slice(first, first + length))
  })

  it.each(['bytes=200-', 'bytes=2-1', 'bytes=-0', 'bytes=abc', 'bytes=-'])('rejects %s', async range => {
    const response = await fetchAsset('/media/video.mp4', range)
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */200')
  })

  it('advertises ranges on a full response', async () => {
    const response = await fetchAsset('/media/video.mp4')
    expect(response.status).toBe(200)
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect((await response.arrayBuffer()).byteLength).toBe(200)
  })

  it('serves the full response for multiple ranges', async () => {
    const response = await fetchAsset('/media/video.mp4', 'bytes=0-9,20-29')
    expect(response.status).toBe(200)
    expect((await response.arrayBuffer()).byteLength).toBe(200)
  })

  it('leaves non-media range requests unchanged', async () => {
    const response = await fetchAsset('/other/video.mp4', 'bytes=0-99')
    expect(response.status).toBe(200)
    expect(response.headers.get('Accept-Ranges')).toBeNull()
    expect((await response.arrayBuffer()).byteLength).toBe(200)
  })

  it('does not read a body for HEAD with a range', async () => {
    const request = new Request('https://freetracks.app/media/video.mp4', { method: 'HEAD', headers: { Range: 'bytes=0-99' } })
    const asset = new Response(null, { headers: { 'Content-Length': '200' } })
    asset.arrayBuffer = () => { throw new Error('body read') }
    const response = await worker.fetch(request, { ASSETS: { fetch: async () => asset } })
    expect(response.status).toBe(200)
    expect(response.body).toBeNull()
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
  })

  it('sets the WebVTT content type', async () => {
    const response = await fetchAsset('/media/captions.vtt')
    expect(response.headers.get('Content-Type')).toBe('text/vtt; charset=utf-8')
  })
})
