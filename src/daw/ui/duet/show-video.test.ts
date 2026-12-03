import { afterEach, expect, it, vi } from 'vitest'
import { pickMimeType, ShowRecorder } from './show-video'
import type { DawApp } from '../../daw-app'

vi.mock('../../persist', () => ({ downloadBlob: vi.fn() }))
vi.mock('../../library', () => ({ fileBase: (name: string) => name.replace(/\W+/g, '-') }))
import { downloadBlob } from '../../persist'

class CanvasStub {
  dataset: Record<string, string> = {}; width = 0; height = 0
  captureStream() { return { getAudioTracks: () => [], addTrack() {} } }
  getContext() { return null }
}

class FakeRecorder {
  static last: FakeRecorder | null = null
  static supported = new Set(['video/webm;codecs="vp9,opus"', 'video/webm'])
  static isTypeSupported(type: string) { return FakeRecorder.supported.has(type) }
  mimeType = ''
  state = 'inactive'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() { FakeRecorder.last = this }
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive'; this.onstop?.() }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); FakeRecorder.last = null })

it('prefers mp4 with H.264 and AAC, then plain mp4, then the webm variants', () => {
  expect(pickMimeType(type => type.startsWith('video/mp4;codecs="avc1'))).toBe('video/mp4;codecs="avc1.42E01E,mp4a.40.2"')
  expect(pickMimeType(type => type === 'video/mp4')).toBe('video/mp4')
  expect(pickMimeType(type => type.includes('vp9'))).toBe('video/webm;codecs="vp9,opus"')
  expect(pickMimeType(type => type === 'video/webm')).toBe('video/webm')
  expect(pickMimeType(() => false)).toBe('')
})

it('save downloads the chunks as one file, cancel leaves nothing', () => {
  vi.stubGlobal('document', { createElement: () => new CanvasStub(), documentElement: null })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  const app = { audioCtx: () => null, project: { name: 'My Show' }, song: null } as unknown as DawApp
  const rec = new ShowRecorder(app, () => {})
  expect(rec.start()).toBe(true)
  expect(rec.active).toBe(true)
  FakeRecorder.last!.ondataavailable?.({ data: new Blob(['a']) })
  rec.cancel()
  expect(downloadBlob).not.toHaveBeenCalled()

  const rec2 = new ShowRecorder(app, () => {})
  expect(rec2.start()).toBe(true)
  FakeRecorder.last!.ondataavailable?.({ data: new Blob(['b']) })
  FakeRecorder.last!.ondataavailable?.({ data: new Blob(['c']) })
  rec2.save()
  expect(downloadBlob).toHaveBeenCalledTimes(1)
  const [blob, name] = vi.mocked(downloadBlob).mock.calls[0]
  expect(name).toBe('My-Show-show.webm')
  expect(blob).toBeInstanceOf(Blob)
})
