import { describe, expect, it } from 'vitest'
import { buildTemplate } from '../templates'
import { clearTrackClips } from './starter-hint'

describe('clearTrackClips', () => {
  it('removes clips from every track without changing track settings', () => {
    const project = buildTemplate('lofi')
    project.tracks[0].session = [structuredClone(project.tracks[0].clips[0])]
    const before = structuredClone(project.tracks)
    expect(before.some(track => track.clips.length > 0)).toBe(true)
    expect(before[0].session).toHaveLength(1)
    clearTrackClips(project)
    expect(project.tracks).toHaveLength(before.length)
    expect(project.tracks).toEqual(before.map(track => ({ ...track, clips: [], session: [] })))
  })
})
