import { describe, expect, it, vi } from 'vitest'
import { deviceClass, PerfMonitor } from '../../src/daw/perf-monitor'

function setup() {
  let time = 0
  let hidden = false
  let callback: FrameRequestCallback = () => {}
  let tick = () => {}
  const send = vi.fn()
  const env = {
    now: () => time, frame: (cb: FrameRequestCallback) => { callback = cb; return 1 }, cancelFrame: vi.fn(),
    interval: (cb: () => void) => { tick = cb; return 1 as unknown as ReturnType<typeof setInterval> },
    clearInterval: vi.fn(), hidden: () => hidden, send, device: 'high' as const,
  }
  const monitor = new PerfMonitor(env)
  return { monitor, send, frame: (gap: number) => { time += gap; callback(time) },
    advance: (ms: number) => { time += ms }, tick: () => tick(),
    hide: (value: boolean) => { hidden = value; monitor.visibilityChanged() } }
}

describe('performance monitor', () => {
  it('counts slow visible frame gaps and skips starts and hidden gaps', () => {
    const f = setup(); const change = vi.fn(); f.monitor.onChange = change; f.monitor.start()
    f.frame(16); f.frame(16); f.frame(49); f.frame(51); f.frame(200)
    f.hide(true); f.frame(1000); f.hide(false); f.frame(200); f.frame(16)
    expect(f.monitor.snapshot().slowFrames).toBe(2)
    f.monitor.stop(); f.monitor.start(); f.frame(200)
    expect(f.monitor.snapshot().slowFrames).toBe(2)
    expect(change).toHaveBeenCalled()
  })
  it('adds playbackStats differences across play periods', () => {
    const f = setup(); const stats = { underrunEvents: 10 }; f.monitor.setAudioContext({ playbackStats: stats })
    f.monitor.start(); stats.underrunEvents = 13; expect(f.monitor.snapshot().dropouts).toBe(3)
    f.monitor.stop(); stats.underrunEvents = 20; f.monitor.start(); stats.underrunEvents = 22; f.monitor.stop()
    expect(f.monitor.snapshot().dropouts).toBe(5)
  })
  it('counts timestamp clock lag once per sample and tolerates unavailable timing', () => {
    const f = setup(); let audio = 0; let wall = 0
    f.monitor.setAudioContext({ getOutputTimestamp: () => ({ contextTime: audio, performanceTime: wall }) })
    f.monitor.start(); wall += 1000; audio += 0.96; f.tick(); wall += 1000; audio += 0.98; f.tick()
    expect(f.monitor.snapshot().dropouts).toBe(1)
    f.monitor.stop(); f.monitor.setAudioContext({ getOutputTimestamp: () => { throw Error('unavailable') } })
    expect(() => { f.monitor.start(); f.tick(); f.monitor.stop() }).not.toThrow()
  })
  it('classifies devices from cores, memory and screen', () => {
    expect(deviceClass(4, undefined, 1366, 768)).toBe('low')
    expect(deviceClass(10, undefined, 2560, 1440)).toBe('high')
    expect(deviceClass(10, 4, 2560, 1440)).toBe('low')
    expect(deviceClass(6, 8, 1920, 1080)).toBe('mid')
  })
  it('reports once after 20 seconds across play periods with fixed fields', () => {
    const f = setup(); f.monitor.start(); f.advance(19999); f.hide(true); expect(f.send).not.toHaveBeenCalled()
    f.monitor.stop(); f.hide(false); f.monitor.start(); f.advance(1001); f.hide(true); f.monitor.report()
    expect(f.send).toHaveBeenCalledTimes(1)
    const [name, props] = f.send.mock.calls[0]
    expect(name).toBe('perf_report'); expect(props).toEqual({ dropouts: 0, slow_frames: 0, device_class: 'high', play_s: 21 })
    expect(['low', 'mid', 'high']).toContain(props.device_class)
    for (const value of [props.dropouts, props.slow_frames, props.play_s]) expect(Number.isInteger(value)).toBe(true)
  })
  it('reports at five minutes while playing', () => {
    const f = setup(); f.monitor.start(); f.advance(300000); f.tick(); f.tick()
    expect(f.send).toHaveBeenCalledTimes(1); expect(f.send.mock.calls[0][1].play_s).toBe(300)
  })
})
