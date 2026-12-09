import { describe, expect, it } from 'vitest'
import type { Gesture, Syllable } from '../../vendor/chimera/types'
import { bestLiveBenchmark, fastEnough, LiveLegato, SyllableCursor } from './live-logic'

const syl = (text: string): Syllable => ({ text, onset: [], nucleus: { ipa: 'a' }, coda: [], wordEnd: true, phraseEnd: false })
describe('live singing', () => {
  it('seeks the next syllable for a specific key', () => {
    const c = new SyllableCursor(), la = syl('la'), words = [syl('one'), syl('two')]
    c.seek('a', 1)
    expect(c.next('a', words, la).text).toBe('two')
    expect(c.next('b', words, la).text).toBe('one')
  })
  it('advances in order, wraps, falls back to la, and resets for another clip', () => {
    const c = new SyllableCursor(), la = syl('la'), words = [syl('one'), syl('two')]
    expect([c.next('a', words, la), c.next('a', words, la), c.next('a', words, la)].map(s => s.text)).toEqual(['one', 'two', 'one'])
    expect(c.next('b', [], la).text).toBe('la')
    expect(c.next('a', words, la).text).toBe('one')
  })
  it('scales the fastest of three renders to one second', () => {
    expect(bestLiveBenchmark([220, 90, 160])).toBe(270)
  })
  it('requires less than 500 ms', () => {
    expect(fastEnough(499.99)).toBe(true)
    expect(fastEnough(500)).toBe(false)
  })
})


describe('live legato messages', () => {
  const body = { female: 0, child: 0 }
  const voice = { type: 'voice' as const, pitch: 48, ...body, breathiness: 1 }
  const g = (label: string, tag?: number): Gesture => ({ t0: 0, t1: 1, rampIn: 0, rampOut: 0, strength: 1, targets: label === 'breath' ? { breath: 1 } : {}, label, tag })
  function setup() {
    const messages: any[] = [], calls: any[] = []
    const logic = new LiveLegato(m => messages.push(m), {
      noteOn: (s, midi, opts) => { calls.push({ s, midi, opts }); return [g('breath', opts.tag), g('pitch', opts.tag + 1)] },
      melisma: (_midi, opts) => [g('pitch', opts.tag + 1)],
      noteOff: () => [g('coda'), g('exhale')],
    }, 'exhale')
    const syllables = [syl('hello'), syl('lo'), syl('world')]
    const press = (midi: number, i: number, velocity = 96) => logic.press(midi, velocity, syllables, i, body, 35, voice)
    return { logic, messages, calls, syllables, press }
  }
  it('releases both tags for overlapping syllables and ignores an older key release', () => {
    const { logic, messages, calls, press } = setup()
    press(48, 0); press(50, 1); logic.release(48, false, body); press(52, 2)
    expect(messages.map(m => m.type === 'release' ? `release ${m.tag}` : m.type)).toEqual(['voice', 'schedule', 'release 2', 'release 3', 'voice', 'schedule', 'release 4', 'release 5', 'voice', 'schedule'])
    expect(calls[2].opts.legatoFrom).toEqual({ syl: syl('lo'), midi: 50 })
  })
  it('schedules detached tails and releases their breath on the next onset', () => {
    const { logic, messages, press } = setup()
    press(48, 0); logic.release(48, false, body); press(50, 1)
    expect(messages.map(m => m.type === 'release' ? `release ${m.tag}` : m.type)).toEqual(['voice', 'schedule', 'release 2', 'release 3', 'schedule', 'rest', 'release 5', 'voice', 'schedule'])
    expect(messages[4].gestures.map((x: Gesture) => x.tag)).toEqual([4, 5])
  })
  it('glides back to the most recently held key and stops', () => {
    const { logic, messages, press } = setup()
    press(48, 0); press(50, 1); logic.release(50, false, body)
    expect(messages.slice(-2).map(m => m.type === 'release' ? `release ${m.tag}` : m.type)).toEqual(['release 5', 'schedule'])
    expect(messages.at(-1).gestures[0].tag).toBe(5)
    logic.stop(); expect(messages.at(-1)).toEqual({ type: 'off' })
  })
  it('scales breath by velocity', () => {
    const { messages, press } = setup(); press(48, 0); press(50, 1, 127)
    expect(messages[1].gestures[0].targets.breath).toBeCloseTo(1.02)
    expect(messages.at(-1).gestures[0].targets.breath).toBeCloseTo(1.14)
  })
  it('glides for a held melisma and sings the parent without onset when detached', () => {
    const { logic, messages, calls, syllables, press } = setup()
    syllables[1] = { ...syl('-'), melisma: true }; syllables[0].onset = [{ ipa: 'h' }]
    press(48, 0); press(50, 1)
    expect(messages.slice(-3).map(m => m.type)).toEqual(['release', 'voice', 'schedule'])
    logic.release(50, true, body); logic.release(48, true, body); press(52, 1)
    expect(calls.at(-1).s).toMatchObject({ text: 'hello', onset: [] })
  })
  it('starts the held note again on a rebuilt engine: its vowel, key, vibrato and breath, under a new tag', () => {
    const { logic, messages, calls, syllables, press } = setup()
    logic.rebuilt()
    expect(messages).toEqual([])
    syllables[0].onset = [{ ipa: 'h' }]
    press(48, 0, 127); logic.setVibrato(80)
    const before = messages.length
    logic.rebuilt()
    expect(messages.slice(before).map(m => m.type)).toEqual(['schedule'])
    expect(calls.at(-1)).toMatchObject({ s: { text: 'hello', onset: [] }, midi: 48, opts: { body, vibrato: 80, tag: 4 } })
    expect(calls.at(-1).opts.legatoFrom).toBeUndefined()
    expect(messages.at(-1).gestures[0].targets.breath).toBeCloseTo(messages[1].gestures[0].targets.breath)
    logic.release(48, false, body)
    expect(messages.slice(before + 1, before + 3)).toEqual([{ type: 'release', tag: 4 }, { type: 'release', tag: 5 }])
    logic.rebuilt()
    expect(messages.at(-1)).toEqual({ type: 'rest' })
  })
  it('sends a vibrato change to the held note only, once, and glides on with it', () => {
    const { logic, messages, press } = setup()
    const melismas: number[] = []
    ;(logic as any).plan.melisma = (_midi: number, opts: { vibrato: number; tag: number }) => { melismas.push(opts.vibrato); return [g('pitch', opts.tag + 1)] }
    logic.setVibrato(80)
    expect(messages).toEqual([])
    press(48, 0); press(50, 1)
    logic.setVibrato(80); logic.setVibrato(80)
    expect(messages.filter(m => m.type === 'sungVibrato')).toEqual([{ type: 'sungVibrato', cents: 80 }])
    logic.release(50, false, body)
    expect(melismas).toEqual([80])
    logic.release(48, false, body)
    const before = messages.length
    logic.setVibrato(10)
    expect(messages.length).toBe(before)
  })
})

import { LoadWatch } from './live-logic'
describe('load watch', () => {
  it('matches the upstream fallback threshold after warm-up', () => {
    const w = new LoadWatch(48000); w.built(0)
    let slow = 0, previous = 0, expected = 0, actual = 0
    for (let t = 0; t < 10000; t += 16) {
      const dt = Math.min(0.1, (t - previous) / 1000); previous = t
      if (t >= 2000) slow += ((1.5 - slow) * dt) / 2
      if (!expected && slow > 0.9) expected = t
      const result = w.reading(1.5, t)
      if (result) { actual = t; break }
    }
    expect(actual).toBe(expected); expect(actual).toBeGreaterThan(3800); expect(actual).toBeLessThan(3900)
  })
  it('ignores low load, reports overload after rebuilding, and clears it', () => {
    const w = new LoadWatch(48000); w.built(0)
    for (let t = 0; t <= 60000; t += 16) expect(w.reading(0.35, t)).toBeNull()
    expect(w.overloaded).toBe(false)
    w.rebuilt(32000, 60000)
    for (let t = 60016; t <= 66000; t += 16) expect(w.reading(1.5, t)).toBeNull()
    expect(w.overloaded).toBe(true)
    for (let t = 66016; t <= 76000; t += 16) w.reading(0, t)
    expect(w.overloaded).toBe(false)
  })
  it('waits while rebuilding, and after a failed rebuild says it cannot keep up instead of trying again', () => {
    const w = new LoadWatch(48000); w.built(0)
    let t = 0
    for (; w.reading(1.5, t) !== 'lighter'; t += 16) expect(t).toBeLessThan(10000)
    for (let i = 0; i < 100; i++) expect(w.reading(1.5, (t += 16))).toBeNull()
    expect(w.overloaded).toBe(false) // nothing is judged while the lighter voice is being built
    w.rebuildFailed()
    for (let i = 0; i < 20; i++) expect(w.reading(1.5, (t += 16))).toBeNull()
    expect(w.overloaded).toBe(true)
    expect(w.light).toBe(false)
  })
  it('never falls back at 32000 and caps gaps', () => {
    const w = new LoadWatch(32000); w.built(0)
    for (let t = 0; t < 10000; t += 16) expect(w.reading(1.5, t)).toBeNull()
    const gap = new LoadWatch(48000); gap.built(0)
    expect(gap.reading(1.5, 5000)).toBeNull()
    expect(gap.overloaded).toBe(false)
  })
})
