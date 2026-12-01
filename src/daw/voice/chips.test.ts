import { describe, expect, it } from 'vitest'
import { sungNoteAt } from './chips'

describe('sung note at beat', () => {
  const notes = [{ start: 1, end: 2 }, { start: 2, end: 3 }, { start: 4, end: 5 }]
  it('uses the published intervals for notes, holds and rests', () => {
    expect([0, 1, 1.9, 2, 2.9, 3, 4, 5].map(b => sungNoteAt(notes, b))).toEqual([-1, 0, 0, 1, 1, -1, 2, -1])
  })
  it('uses the latest start for overlapping intervals and follows a wrapped position', () => {
    expect(sungNoteAt([{ start: 0, end: 2 }, { start: 1, end: 3 }], 1.5)).toBe(1)
    expect([4.5, 1.1].map(b => sungNoteAt(notes, b))).toEqual([2, 0])
  })
})
