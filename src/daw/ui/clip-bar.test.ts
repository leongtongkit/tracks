import { describe, expect, it, vi, afterEach } from 'vitest'
import { clipBarDismissed, dismissClipBar, shouldShowClipBar } from './clip-bar'

const ref = { trackId: 'track', clipId: 'clip' }
describe('clip bar', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('only shows for the selected new clip while not dismissed', () => {
    expect(shouldShowClipBar({ lastNewAudioClip: ref, selectedClip: ref, dismissed: false })).toBe(true)
    expect(shouldShowClipBar({ lastNewAudioClip: null, selectedClip: ref, dismissed: false })).toBe(false)
    expect(shouldShowClipBar({ lastNewAudioClip: ref, selectedClip: null, dismissed: false })).toBe(false)
    expect(shouldShowClipBar({ lastNewAudioClip: ref, selectedClip: { ...ref, trackId: 'other' }, dismissed: false })).toBe(false)
    expect(shouldShowClipBar({ lastNewAudioClip: ref, selectedClip: { ...ref, clipId: 'other' }, dismissed: false })).toBe(false)
    expect(shouldShowClipBar({ lastNewAudioClip: ref, selectedClip: ref, dismissed: true })).toBe(false)
  })
  it('remembers dismissal and tolerates unavailable storage', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
    expect(clipBarDismissed()).toBe(false)
    dismissClipBar()
    expect(values.get('tracks.clipbar.v1')).toBe('dismissed')
    expect(clipBarDismissed()).toBe(true)
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error() }, setItem: () => { throw new Error() } })
    expect(clipBarDismissed()).toBe(false)
    expect(() => dismissClipBar()).not.toThrow()
  })
})
