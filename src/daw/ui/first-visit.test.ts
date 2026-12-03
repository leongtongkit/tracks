import { describe, expect, it } from 'vitest'
import { isFirstVisit, tipSteps } from './first-visit'

const fresh = { tipDismissed: false, keptSongs: 0, pendingSong: false, search: '', savedSession: false }

describe('first visit', () => {
  it('recognizes a fresh profile', () => expect(isFirstVisit(fresh)).toBe(true))
  it.each([
    { tipDismissed: true }, { keptSongs: 1 }, { pendingSong: true },
    { search: '?template=lofi' }, { search: '?template=' },
    { search: '?from=sheet-music' }, { search: '?show=demo' }, { savedSession: true },
  ])('excludes existing or incoming work: %o', change => {
    expect(isFirstVisit({ ...fresh, ...change })).toBe(false)
  })
  it('allows unrelated URL parameters', () => expect(isFirstVisit({ ...fresh, search: '?from=other' })).toBe(true))
})

describe('tip steps', () => {
  it('gives editing instructions for the ready beat', () => {
    expect(tipSteps(true)).toEqual([
      'Press Space to stop or play.',
      'Click a clip to see its notes below.',
      'Click in the piano roll to add notes; double-click a note to remove it. The loop plays your change.',
      'To build your own: Songs, then New empty song.',
    ])
  })
  it('keeps the original instructions for other visits', () => {
    expect(tipSteps(false)).toEqual([
      'Click + Drums to add a drum track.',
      'Double-click an empty spot in its lane to create a clip, then click the clip to edit it.',
      'Click the Kick and Snare rows in the grid to add notes.',
      'Press Space to play or stop.',
    ])
  })
})
