import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../i18n/i18n', () => ({ t: (value: string) => value, translateDom: () => {} }))
vi.mock('../daw/analytics', () => ({ track: () => {} }))

const media = vi.hoisted(() => ({ fail: false }))
vi.mock('mediabunny', () => ({
  MP4: {}, OGG: {}, BufferSource: class {},
  Input: class { async getPrimaryAudioTrack() { return {} }; dispose() {} },
  AudioBufferSink: class { async *buffers() { if (media.fail) throw new Error('fallback failed'); yield { buffer: { length: 200, numberOfChannels: 1, sampleRate: 100, getChannelData: () => new Float32Array(200) } } } },
}))

let ws: { onmessage: (event: { data: string }) => void }
let elements: Record<string, Record<string, unknown>>
let click: () => void
let starts: ReturnType<typeof vi.fn>
let nativeDecode: ReturnType<typeof vi.fn>
let audio: { currentTime: number }
let onSourceCreate: () => void
let onSourceConnect: () => void
let sources: Record<string, unknown>[]
const param = () => ({ value: 0, setTargetAtTime: () => {} })
const node = () => ({ connect: () => {}, disconnect: () => {}, gain: param(), frequency: param(), Q: param(), delayTime: param() })

beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(10000); media.fail = false
  starts = vi.fn(); nativeDecode = vi.fn().mockResolvedValue({ duration: 2 }); sources = []; onSourceCreate = () => {}; onSourceConnect = () => {}
  elements = {}
  for (const id of ['live-root', 'song', 'count', 'state', 'play', 'volume']) elements[id] = { dataset: {}, value: '1', addEventListener: (name: string, fn: () => void) => { if (id === 'play' && name === 'click') click = fn } }
  elements['live-root'].dataset = { code: 'ABCDEFGH' } // a room page always carries its code
  vi.stubGlobal('document', { querySelector: (selector: string) => elements[selector.slice(1)] })
  vi.stubGlobal('location', { protocol: 'https:', host: 'example.test' })
  vi.stubGlobal('WebSocket', class { static OPEN = 1; readyState = 1; onmessage = () => {}; constructor() { ws = this }; send() {}; close() {} })
  vi.stubGlobal('AudioContext', class {
    state = 'running'; currentTime = 1; destination = node()
    constructor() { audio = this }
    createGain = node; createBiquadFilter = node; createDelay = node
    createBufferSource() { onSourceCreate(); const source = { connect: () => onSourceConnect(), disconnect: () => {}, start: starts, stop: () => {}, playbackRate: { value: 1, setValueAtTime: () => {} } }; sources.push(source); return source }
    createBuffer(_channels: number, length: number, rate: number) { return { duration: length / rate, length, sampleRate: rate, copyToChannel: () => {} } }
    decodeAudioData = nativeDecode
    resume() { return Promise.resolve() }
  })
  await import('./live-page')
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const receive = (message: unknown) => ws.onmessage({ data: JSON.stringify(message) })
const flush = async () => { await vi.dynamicImportSettled(); for (let i = 0; i < 30; i++) await Promise.resolve() }
async function join() {
  receive({ type: 'seed', loops: [], stateSnapshot: { play: { type: 'launch', slot: 'a', atBeat: 0, seq: 1 } }, barClock: { doNow: 10000, beat: 10, bpm: 120 } })
  click(); await flush()
}
describe('late live loops', () => {
  it.each(['creation', 'connection'])('keeps the launch phase on the grid if the audio clock advances during source %s', async (during) => {
    await join()
    const block = 128 / 44100
    if (during === 'creation') onSourceCreate = () => { audio.currentTime += block }
    else onSourceConnect = () => { audio.currentTime += block }
    receive({ type: 'loop', slot: 'a', clipId: 'x', lengthBeats: 4, origBpm: 120, format: 'opus', b64: 'AA==', seq: 2 })
    await flush()
    expect(starts).toHaveBeenCalledOnce()
    expect(starts.mock.calls[0][0]).toBeCloseTo(1 + block, 8)
    expect(starts.mock.calls[0][1]).toBeCloseTo(1 + block, 8)
  })
  it('starts a loop supplied with a launch in the seed', async () => {
    receive({ type: 'seed', loops: [{ type: 'loop', slot: 'a', clipId: 'x', lengthBeats: 4, origBpm: 120, format: 'opus', b64: 'AA==', seq: 2 }], stateSnapshot: { play: { type: 'launch', slot: 'a', atBeat: 0, seq: 1 } }, barClock: { doNow: 10000, beat: 10, bpm: 120 } })
    click(); await flush()
    expect(nativeDecode).toHaveBeenCalledOnce()
    expect(starts).toHaveBeenCalledWith(1, 1)
  })
  it.each([[4, 1], [32, 5]])('starts a %i beat loop at its current phase', async (lengthBeats, offset) => {
    await join()
    nativeDecode.mockResolvedValue({ duration: lengthBeats / 2 })
    receive({ type: 'loop', slot: 'a', clipId: 'x', lengthBeats, origBpm: 120, format: 'opus', b64: 'AA==', seq: 2 })
    await flush()
    expect(starts).toHaveBeenCalledOnce()
    expect(starts).toHaveBeenCalledWith(1, offset)
  })
  it('loops a decode that came out short on its musical length, and starts it part way through on the grid', async () => {
    await join()
    nativeDecode.mockResolvedValue({ duration: 1.8, length: 180, sampleRate: 100, numberOfChannels: 1, getChannelData: () => new Float32Array(180) })
    receive({ type: 'loop', slot: 'a', clipId: 'x', lengthBeats: 4, origBpm: 120, format: 'm4a', b64: 'AA==', seq: 2 })
    await flush()
    // beat 10 of a 4 beat (2 s) loop is half way: 1 s in, not half of the short 1.8 s decode
    expect(starts).toHaveBeenCalledWith(1, 1)
    expect(sources[0].loopEnd).toBe(2)
  })
  it('logs native decode rejection and starts using the fallback', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    nativeDecode.mockRejectedValue(new Error('native failed'))
    await join(); receive({ type: 'loop', slot: 'a', clipId: 'x', lengthBeats: 4, origBpm: 120, format: 'opus', b64: 'AA==', seq: 2 }); await flush()
    expect(log).toHaveBeenCalledWith('Live loop decodeAudioData failed', expect.objectContaining({ slot: 'a' }))
    expect(starts).toHaveBeenCalledWith(1, 1)
  })
  it('logs fallback failure without retrying it every tick', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    nativeDecode.mockRejectedValue(new Error('native failed')); media.fail = true
    await join(); receive({ type: 'loop', slot: 'a', clipId: 'x', lengthBeats: 4, origBpm: 120, format: 'opus', b64: 'AA==', seq: 2 }); await flush()
    vi.advanceTimersByTime(500); await flush()
    expect(log).toHaveBeenCalledWith('Live loop decode failed', expect.objectContaining({ slot: 'a' }))
    expect(nativeDecode).toHaveBeenCalledOnce(); expect(starts).not.toHaveBeenCalled()
  })
})
describe('the listener grid', () => {
  const loop = (slot: string, seq: number) => ({ type: 'loop', slot, clipId: slot, lengthBeats: 4, origBpm: 120, format: 'opus', b64: 'AA==', seq })
  it('keeps the loops playing when the performer re-anchors at the same tempo, and restarts them on a new tempo', async () => {
    await join(); receive(loop('a', 2)); await flush()
    expect(starts).toHaveBeenCalledOnce()
    receive({ type: 'tempo', bpm: 120, beat: 10.02, seq: 3 }); await flush()
    expect(starts).toHaveBeenCalledOnce()
    receive({ type: 'tempo', bpm: 100, beat: 10, seq: 4 }); await flush()
    expect(starts).toHaveBeenCalledTimes(2)
  })
  it('starts a loop launched after the page lost audio time on the grid of the loop already playing', async () => {
    await join(); receive(loop('a', 2)); await flush() // grid: beat 10 at audio time 1, two beats a second
    receive(loop('b', 3)); receive({ type: 'launch', slot: 'b', atBeat: 12, seq: 4 }); await flush()
    expect(starts).toHaveBeenCalledOnce() // its first beat is a second away: not started yet
    vi.setSystemTime(10_000 + 800 + 40); audio.currentTime = 1.85 // 0.85 s on, of which the audio clock lost 40 ms
    vi.advanceTimersByTime(50); await flush()
    expect(starts).toHaveBeenCalledTimes(2)
    // beat 12 sits at audio time 2 on the grid loop a plays on; placing it by the wall clock would put it 40 ms early
    expect(Math.abs(starts.mock.calls[1][0] - 2)).toBeLessThan(0.002)
  })
  it('keeps the room clock when a pong sat in a busy tab, so the loops play on', async () => {
    await join(); receive(loop('a', 2)); await flush()
    receive({ type: 'pong', t: Date.now() - 20, doNow: Date.now() - 10 }) // a quick round trip: the room clock is this page's
    // a pong that waited 4 s in a busy tab reads the room 2 s behind; averaging it in would move the grid past a restart
    receive({ type: 'pong', t: Date.now() - 4000, doNow: Date.now() - 4000 })
    vi.advanceTimersByTime(50); await flush()
    expect(starts).toHaveBeenCalledOnce()
  })
  it('anchors a re-anchor on the room time it carries, so one that reached a busy tab late restarts nothing', async () => {
    await join(); receive(loop('a', 2)); await flush()
    // the room got beat 9.2 400 ms ago: where it is now is beat 10, the grid loop a already plays on
    receive({ type: 'tempo', bpm: 120, beat: 9.2, doNow: Date.now() - 400, seq: 3 })
    vi.advanceTimersByTime(50); await flush()
    expect(starts).toHaveBeenCalledOnce()
  })
})
describe('a page with no room code', () => {
  it('says the session has ended and opens no socket', async () => {
    vi.resetModules()
    let sockets = 0
    vi.stubGlobal('WebSocket', class { constructor() { sockets++ } })
    for (const name of ['badge', 'label', 'audience']) elements[name] = { style: {} }
    elements['live-root'].dataset = {}
    await import('./live-page')
    expect(elements.state.textContent).toBe('This live session has ended.')
    expect(sockets).toBe(0)
  })
})
