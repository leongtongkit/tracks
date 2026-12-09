import { describe, expect, it } from 'vitest'
import { LoopRecorder, roundTripLatency, sliceLoop, type MicHandle, type RecorderDeps } from './recorder'
import type { StereoLayer } from './timing'

function fakeDeps(over: Partial<RecorderDeps> = {}): RecorderDeps & { beat: number } {
  const d = {
    beat: 0,
    positionBeat: () => d.beat,
    beatToTime: (b: number) => b * 0.5, // 120 bpm
    bpm: () => 120,
    barBeats: () => 4,
    sampleRate: () => 48000,
    latency: () => 0,
    startMic: async () => null,
    songLoop: () => null,
    now: () => 0,
    ...over,
  } as RecorderDeps & { beat: number }
  return d
}

const tone: StereoLayer = [
  Float32Array.from({ length: 48000 * 4 }, (_, i) => Math.sin(i / 8)),
  Float32Array.from({ length: 48000 * 4 }, () => 0),
]

function micHandle(startedAt: number, capture: StereoLayer): MicHandle {
  return { startedAt, stop: () => ({ toChannels: () => capture }) }
}

describe('roundTripLatency', () => {
  it('sums non-negative base and output latency', () => {
    expect(roundTripLatency({ baseLatency: 0.005, outputLatency: 0.01 })).toBeCloseTo(0.015, 9)
    expect(roundTripLatency({})).toBe(0)
    expect(roundTripLatency({ baseLatency: -1 })).toBe(0)
  })
})

describe('sliceLoop', () => {
  it('cuts an exact frame count and zero-pads a late start', () => {
    const cut = sliceLoop(tone, -240, 480)
    expect(cut[0].length).toBe(480)
    expect([...cut[0].slice(0, 240)]).toEqual(Array(240).fill(0))
    expect(cut[0][240]).toBe(tone[0][0])
    expect(cut[0][479]).toBe(tone[0][239])
  })
  it('pads the tail with silence when the capture runs short', () => {
    const short: StereoLayer = [Float32Array.from({ length: 100 }, () => 0.5), Float32Array.from({ length: 100 }, () => -0.5)]
    const cut = sliceLoop(short, 0, 480)
    expect(cut[0][99]).toBe(0.5)
    expect([...cut[0].slice(100)]).toEqual(Array(380).fill(0))
  })
})

describe('LoopRecorder — mic pass', () => {
  it('arms on the next bar, records, and cuts exactly loopFrames from the bar time', async () => {
    const deps = fakeDeps({ latency: () => 0.01, startMic: async () => micHandle(100.0, tone) })
    const rec = new LoopRecorder(deps)
    deps.beat = 201.5 // pressing mid-bar 202 → loop starts at beat 204 = t 102
    expect(await rec.press('mic', 2)).toBe('armed')
    expect(rec.loopStart).toBe(204)
    rec.begin()
    deps.beat = 206 // second press: 2 bars requested fixed
    const pass = rec.finish()!
    expect(pass.kind).toBe('audio')
    if (pass.kind !== 'audio') return
    expect(pass.startBeat).toBe(204)
    expect(pass.lengthBeats).toBe(8) // 2 bars
    expect(pass.frames).toBe(192000) // 2 bars × 4 beats × 0.5 s × 48000
    expect(pass.layer[0].length).toBe(192000)
    // frame0 = (102 − 100 − 0.01)·48000 = 95 520: the loop begins with capture sample 95520
    expect(pass.layer[0][0]).toBe(tone[0][95520])
    expect(rec.state).toBe('idle')
  })

  it('re-quantizes to the following bar when the mic warms up past the first one', async () => {
    let now = 199.9
    const deps = fakeDeps({
      startMic: async () => {
        now = 200.5 // the mic took a moment; bar 200 already passed
        return micHandle(100.25, tone)
      },
      positionBeat: () => now,
    })
    const rec = new LoopRecorder(deps)
    await rec.press('mic', 1)
    expect(rec.loopStart).toBe(204) // next bar AFTER the mic is live
  })

  it('returns null when the mic was denied', async () => {
    const rec = new LoopRecorder(fakeDeps())
    expect(await rec.press('mic')).toBe('idle')
  })

  it('returns null if the pass never began recording (armed, then finished)', async () => {
    const deps = fakeDeps({ startMic: async () => micHandle(100, tone) })
    const rec = new LoopRecorder(deps)
    deps.beat = 201
    await rec.press('mic', 1)
    expect(rec.finish()).toBeNull()
  })

  it('open length rounds the second press up to whole bars', async () => {
    const deps = fakeDeps({ startMic: async () => micHandle(100, tone) })
    const rec = new LoopRecorder(deps)
    deps.beat = 201.5
    await rec.press('mic')
    rec.begin()
    deps.beat = 204 + 4.5 // pressed 4.5 beats in: one full bar + tail → 2 bars
    expect(rec.stopLengthNow()).toBe(8)
    deps.beat = 204 + 0.5
    expect(rec.stopLengthNow()).toBe(4)
  })
})

describe('LoopRecorder — notes pass', () => {
  it('captures notes relative to the loop start and clamps to the loop length', async () => {
    const deps = fakeDeps()
    const rec = new LoopRecorder(deps)
    deps.beat = 201.5
    await rec.press('notes', 1)
    deps.beat = 204.25
    rec.begin()
    deps.beat = 205
    rec.noteOn(60, 0.8)
    deps.beat = 206.5
    rec.noteOff(60)
    deps.beat = 207.75
    rec.noteOn(67, 0.5) // held past the end: closed at the stop bar
    const pass = rec.finish()!
    expect(pass.kind).toBe('notes')
    if (pass.kind !== 'notes') return
    expect(pass.startBeat).toBe(204)
    expect(pass.lengthBeats).toBe(4)
    expect(pass.notes).toEqual([
      { start: 1, dur: 1.5, pitch: 60, vel: 0.8 },
      { start: 3.75, dur: 0.25, pitch: 67, vel: 0.5 },
    ])
  })

  it('wraps notes played past the loop window into it (mc-4 F)', async () => {
    const deps = fakeDeps()
    const rec = new LoopRecorder(deps)
    deps.beat = 3.5
    await rec.press('notes', 1)
    deps.beat = 4
    rec.begin()
    deps.beat = 5
    rec.noteOn(60, 0.5)
    deps.beat = 5.5
    rec.noteOff(60)
    deps.beat = 9 // a note started at 9 is past the 4-beat loop: it wraps in
    rec.noteOn(72, 0.5)
    deps.beat = 9.5
    rec.noteOff(72)
    const pass = rec.finish()!
    if (pass.kind !== 'notes') throw new Error('expected notes pass')
    expect(pass.notes).toEqual([
      { start: 1, dur: 0.5, pitch: 60, vel: 0.5 },
      { start: 9 % 4, dur: 0.5, pitch: 72, vel: 0.5 },
    ])
  })

  it('cancel clears held state', async () => {
    const deps = fakeDeps()
    const rec = new LoopRecorder(deps)
    deps.beat = 1
    await rec.press('notes', 1)
    rec.noteOn(60, 0.5)
    rec.cancel()
    expect(rec.state).toBe('idle')
    expect(rec.finish()).toBeNull()
  })
})

describe('LoopRecorder — mc-4 staging findings', () => {
  it('A: an open pass takes its length from the second press, not one flat bar', async () => {
    const deps = fakeDeps()
    const rec = new LoopRecorder(deps)
    deps.beat = 22.42
    await rec.press('notes') // open length
    deps.beat = 24.06
    rec.begin()
    deps.beat = 24.72
    rec.noteOn(60, 0.8)
    deps.beat = 25.4
    rec.noteOff(60)
    deps.beat = 29.13
    rec.noteOn(62, 0.8)
    deps.beat = 29.9
    rec.noteOff(62)
    deps.beat = 33.53
    rec.noteOn(64, 0.8)
    deps.beat = 34.2
    rec.noteOff(64)
    deps.beat = 35.01 // the second press, 2.75 bars in
    rec.requestStop()
    const pass = rec.finish()!
    if (pass.kind !== 'notes') throw new Error('expected notes pass')
    expect(pass.startBeat).toBe(24)
    expect(pass.lengthBeats).toBe(12) // 3 bars, rounded up
    expect(pass.notes.map(n => n.pitch)).toEqual([60, 62, 64]) // nothing lost
    expect(pass.notes.map(n => Math.round(n.start * 100))).toEqual([72, 513, 953])
  })

  it('C: a pass near the song loop end keeps notes where they were played', async () => {
    let loop: { start: number; end: number } | null = { start: 0, end: 32 }
    const deps = fakeDeps({ songLoop: () => loop })
    const rec = new LoopRecorder(deps)
    deps.beat = 31.6 // press just before the wrap; the next bar is the loop's top
    await rec.press('notes')
    expect(rec.loopStart).toBe(0) // the wrap is the bar line
    deps.beat = 0.03 // transport wrapped
    rec.begin()
    deps.beat = 0.7
    rec.noteOn(41, 0.7)
    deps.beat = 1.4
    rec.noteOff(41)
    deps.beat = 5.1
    rec.noteOn(43, 0.7)
    deps.beat = 5.8
    rec.noteOff(43)
    loop = null // song loop off before finishing
    deps.beat = 9.9
    rec.requestStop()
    const pass = rec.finish()!
    if (pass.kind !== 'notes') throw new Error('expected notes pass')
    expect(pass.startBeat).toBe(0)
    expect(pass.lengthBeats).toBe(12)
    expect(pass.notes.map(n => [n.start, n.pitch])).toEqual([[0.7, 41], [5.1, 43]]) // on their beats, not beat 0
  })

  it('C (mic): the cut uses the audio-clock roll moment, not beatToTime across a wrap', async () => {
    // beatToTime is deliberately WRONG here (as after a wrap): the roll moment on the audio clock governs
    const deps = fakeDeps({
      songLoop: () => ({ start: 0, end: 32 }),
      now: () => 100.0,
      beatToTime: () => 999.0,
      startMic: async () => micHandle(99.0, tone),
    })
    const rec = new LoopRecorder(deps)
    deps.beat = 31.9
    await rec.press('mic', 1)
    deps.beat = 0.03
    rec.begin() // rolls at audio-clock 100.0, mic started at 99.0
    const pass = rec.finish()!
    if (pass.kind !== 'audio') throw new Error('expected audio pass')
    expect(pass.frames).toBe(96000) // 1 bar at 48 kHz
    // frame0 = (100 − 99 − 0)·48000 = 48000, inside the 4 s capture
    expect(pass.layer[0][0]).toBe(tone[0][48000])
  })
})

describe('LoopRecorder — mc-4 second round', () => {
  it('E: a slightly early note is early, with the song loop on and off', async () => {
    // loop OFF: an early downbeat lands on beat 0 (unchanged behaviour)
    const off = fakeDeps()
    const recOff = new LoopRecorder(off)
    off.beat = 3.93
    await recOff.press('notes', 1)
    off.beat = 3.93
    recOff.noteOn(60, 0.8) // played 50 ms before the bar
    off.beat = 4
    recOff.begin()
    off.beat = 6
    recOff.noteOff(60)
    const a = recOff.finish()!
    if (a.kind !== 'notes') throw new Error('notes')
    expect(a.notes.map(n => [n.start, n.pitch])).toEqual([[0, 60]])

    // loop ON 0-32, pass mid-song: no wrap has happened, so the early note is
    // NOT lifted a whole loop late
    const on = fakeDeps({ songLoop: () => ({ start: 0, end: 32 }) })
    const recOn = new LoopRecorder(on)
    on.beat = 3.93
    await recOn.press('notes', 1)
    recOn.noteOn(60, 0.8)
    on.beat = 4
    recOn.begin()
    on.beat = 6
    recOn.noteOff(60)
    on.beat = 6.1
    recOn.noteOn(62, 0.8)
    on.beat = 7
    recOn.noteOff(62)
    const b = recOn.finish()!
    if (b.kind !== 'notes') throw new Error('notes')
    expect(b.notes.map(n => n.pitch)).toEqual([60, 62]) // both notes survive
    expect(b.notes[0].start).toBe(0)
  })

  it('E: a note just before the wrap lands on beat 0 of a pass at the loop top', async () => {
    const on = fakeDeps({ songLoop: () => ({ start: 0, end: 32 }) })
    const rec = new LoopRecorder(on)
    on.beat = 31.2
    await rec.press('notes', 2) // arms at the loop top (beat 0)
    expect(rec.loopStart).toBe(0)
    on.beat = 31.93 // a note played 50 ms before the wrap
    rec.noteOn(60, 0.8)
    on.beat = 0.03 // the wrap: the pass begins
    rec.begin()
    on.beat = 2
    rec.noteOff(60)
    const pass = rec.finish()!
    if (pass.kind !== 'notes') throw new Error('notes')
    expect(pass.notes.map(n => [n.start, n.pitch])).toEqual([[0, 60]])
  })

  it('F: notes played past a one-bar loop wrap into it (the overdub math)', async () => {
    const deps = fakeDeps()
    const rec = new LoopRecorder(deps)
    deps.beat = 3.5
    await rec.press('notes', 1) // a one-bar loop, like the slot being overdubbed
    deps.beat = 4
    rec.begin()
    for (const [at, pitch] of [[4.52, 62], [9.02, 64]] as const) {
      deps.beat = at
      rec.noteOn(pitch, 0.8)
      deps.beat = at + 0.5
      rec.noteOff(pitch)
    }
    const pass = rec.finish()!
    if (pass.kind !== 'notes') throw new Error('notes')
    expect(pass.lengthBeats).toBe(4)
    expect(pass.notes.map(n => [Math.round(n.start * 100), n.pitch]).sort((x, y) => x[0] - y[0])).toEqual([[52, 62], [102, 64]])
  })
})

describe('LoopRecorder — mc-4 third round', () => {
  it('G: a pass at the top of a short song loop keeps bar 2 and the stop length', async () => {
    const deps = fakeDeps({ songLoop: () => ({ start: 0, end: 8 }) })
    const rec = new LoopRecorder(deps)
    deps.beat = 5.2 // pressed in bar 2: the wrap is the next bar line
    await rec.press('notes') // open
    expect(rec.loopStart).toBe(0)
    deps.beat = 0.03
    rec.begin()
    deps.beat = 1
    rec.noteOn(60, 0.8)
    deps.beat = 1.6
    rec.noteOff(60)
    deps.beat = 5
    rec.noteOn(64, 0.8)
    deps.beat = 5.6
    rec.noteOff(64)
    deps.beat = 6.11 // the stop press, still before any wrap
    rec.requestStop()
    const pass = rec.finish()!
    if (pass.kind !== 'notes') throw new Error('notes')
    expect(pass.lengthBeats).toBe(8) // two bars, not one
    expect(pass.notes.map(n => [n.start, n.pitch])).toEqual([[1, 60], [5, 64]]) // bar 2 kept
  })

  it('F: foldLayer sums a long capture into the loop\'s frames', async () => {
    const { foldLayer } = await import('./timing')
    const layer: StereoLayer = [Float32Array.from([1, 2, 3, 4, 5, 6, 7]), Float32Array.from([0, 0, 0, 0, 0, 0, 0])]
    const folded = foldLayer(layer, 3)
    expect([...folded[0]]).toEqual([1 + 4 + 7, 2 + 5, 3 + 6]) // 7 frames folded into one 3-frame lap
    expect(folded[0].length).toBe(3)
  })

  it('H: foldLayer rotated by the playing phase lands where it was heard', async () => {
    const { foldLayer } = await import('./timing')
    // a 2-bar loop of 8 frames; the overdub began at the loop's bar 2 (phase 4)
    const layer: StereoLayer = [Float32Array.from([10, 20, 30]), Float32Array.from([0, 0, 0])]
    const folded = foldLayer(layer, 8, 4)
    const out = [...folded[0]]
    expect(out[4]).toBe(10) // the pass's first frame lands at the phase, not at 0
    expect(out[5]).toBe(20)
    expect(out[6]).toBe(30)
    expect(out.slice(0, 4).every(v => v === 0)).toBe(true)
    // the same capture folded with no phase lands from frame 0
    const noPhase = foldLayer(layer, 8, 0)
    expect([...noPhase[0]][0]).toBe(10)
  })
})
