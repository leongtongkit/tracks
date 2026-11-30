import { describe, expect, it } from 'vitest'
import { isFirstVisit } from './first-visit'

const fresh = { tipDismissed: false, keptSongs: 0, pendingSong: false, search: '', savedSession: false }

describe('first visit', () => {
  it('recognizes a fresh profile', () => expect(isFirstVisit(fresh)).toBe(true))
  it.each([
    { tipDismissed: true }, { keptSongs: 1 }, { pendingSong: true },
    { search: '?template=lofi' }, { search: '?template=' },
    { search: '?from=sheet-music' }, { savedSession: true },
  ])('excludes existing or incoming work: %o', change => {
    expect(isFirstVisit({ ...fresh, ...change })).toBe(false)
  })
  it('allows unrelated URL parameters', () => expect(isFirstVisit({ ...fresh, search: '?from=other' })).toBe(true))
})
