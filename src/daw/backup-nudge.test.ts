import { describe, expect, it } from 'vitest'
import { BackupNudge } from './backup-nudge'

function setup(raw = '{}') {
  let stored = raw
  let shown = 0
  const storage = { getItem: () => stored, setItem: (_: string, value: string) => { stored = value } }
  const nudge = new BackupNudge(storage, 0, true, () => shown++)
  return { nudge, data: () => JSON.parse(stored), shown: () => shown }
}

describe('backup reminder', () => {
  it('counts visible time only and stops after two minutes idle', () => {
    const x = setup(); x.nudge.change(0, 'a', true)
    x.nudge.tick(60_000, 'a', false); x.nudge.tick(90_000, 'a', true)
    x.nudge.tick(180_000, 'a', true)
    expect(x.data().a.s).toBe(90)
  })
  it('shows at twenty active minutes once per song', () => {
    const x = setup()
    for (let t = 0; t < 1_200_000; t += 60_000) x.nudge.change(t, 'a', true)
    x.nudge.tick  (1_200_000, 'a', true)
    expect(x.shown()).toBe(1); expect(x.data().a.shown).toBe(true)
    x.nudge.change(1_201_000, 'b', true); x.nudge.change(1_202_000, 'a', true)
    x.nudge.tick(1_300_000, 'a', true); expect(x.shown()).toBe(1)
  })
  it('save restarts only an unshown song', () => {
    const x = setup(); x.nudge.change(0, 'a', true); x.nudge.save(60_000, 'a', true)
    expect(x.data().a.s).toBe(0)
    x.nudge.tick(90_000, 'a', true); expect(x.data().a.s).toBe(30)
  })
  it('keeps the fifty most recently updated songs', () => {
    const x = setup()
    for (let i = 0; i < 51; i++) x.nudge.save(i, String(i), true)
    expect(Object.keys(x.data())).toHaveLength(50); expect(x.data()['0']).toBeUndefined()
  })
  it('handles corrupt storage and skips missing song ids', () => {
    const x = setup('{oops'); x.nudge.change(0, null, true); x.nudge.tick(60_000, null, true)
    x.nudge.save(60_000, 'a', true); expect(x.data()).toEqual({ a: { s: 0 } })
  })
})
