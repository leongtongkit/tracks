import { trackOnce } from './analytics'

export type DeviceClass = 'low' | 'mid' | 'high'
export function deviceClass(cores?: number, memory?: number, width = 0, height = 0): DeviceClass {
  if ((cores !== undefined && cores <= 4) || (memory !== undefined && memory <= 4)) return 'low'
  if ((cores ?? 0) >= 8 && (memory === undefined || memory >= 8) && width * height >= 2560 * 1440) return 'high'
  return 'mid'
}

type Snapshot = { dropouts: number; slowFrames: number; playSeconds: number }
type AudioSource = { playbackStats?: { underrunEvents?: number }; getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number } }
type Environment = {
  now: () => number
  frame: (cb: FrameRequestCallback) => number
  cancelFrame: (id: number) => void
  interval: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
  clearInterval: (id: ReturnType<typeof setInterval>) => void
  hidden: () => boolean
  send: (name: string, props: Record<string, string | number>) => void
  device: DeviceClass
}

function browserEnvironment(): Environment {
  const nav = (typeof navigator === 'undefined' ? {} : navigator) as Partial<Navigator> & { deviceMemory?: number }
  return {
    now: () => performance.now(), frame: cb => requestAnimationFrame(cb), cancelFrame: id => cancelAnimationFrame(id),
    interval: (cb, ms) => setInterval(cb, ms), clearInterval: id => clearInterval(id),
    hidden: () => document.visibilityState === 'hidden', send: trackOnce,
    device: deviceClass(nav.hardwareConcurrency, nav.deviceMemory, typeof screen === 'undefined' ? 0 : screen.width, typeof screen === 'undefined' ? 0 : screen.height),
  }
}

export class PerfMonitor {
  onChange: ((snapshot: Snapshot) => void) | null = null
  private ctx: AudioSource | null = null
  private playing = false
  private startTime = 0
  private elapsed = 0
  private dropouts = 0
  private slowFrames = 0
  private frameId: number | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private lastFrame: number | null = null
  private statsStart: number | null = null
  private lastTimestamp: { contextTime: number; performanceTime: number } | null = null
  private reported = false

  constructor(private readonly env: Environment = browserEnvironment()) {}

  setAudioContext(ctx: AudioSource): void { this.ctx = ctx }

  start(): void {
    if (this.playing) return
    this.playing = true
    this.startTime = this.env.now()
    this.lastFrame = null
    this.statsStart = this.readStats()
    this.lastTimestamp = this.statsStart === null ? this.readTimestamp() : null
    this.frameId = this.env.frame(this.onFrame)
    this.timer = this.env.interval(() => this.tick(), 1000)
    this.changed()
  }

  stop(): void {
    if (!this.playing) return
    this.elapsed += Math.max(0, this.env.now() - this.startTime)
    this.collectStats()
    this.playing = false
    if (this.frameId !== null) this.env.cancelFrame(this.frameId)
    if (this.timer !== null) this.env.clearInterval(this.timer)
    this.frameId = null
    this.timer = null
    this.changed()
  }

  snapshot(): Snapshot {
    const pending = this.statsStart === null ? 0 : Math.max(0, (this.readStats() ?? this.statsStart) - this.statsStart)
    return { dropouts: this.dropouts + pending, slowFrames: this.slowFrames,
      playSeconds: (this.elapsed + (this.playing ? Math.max(0, this.env.now() - this.startTime) : 0)) / 1000 }
  }

  visibilityChanged(): void {
    this.lastFrame = null
    if (this.env.hidden()) this.report()
  }

  report(): void {
    const s = this.snapshot()
    if (this.reported || s.playSeconds < 20) return
    this.reported = true
    this.env.send('perf_report', { dropouts: Math.floor(s.dropouts), slow_frames: Math.floor(s.slowFrames),
      device_class: this.env.device, play_s: Math.floor(s.playSeconds) })
  }

  private onFrame = (time: number): void => {
    if (!this.playing) return
    if (this.env.hidden()) this.lastFrame = null
    else {
      if (this.lastFrame !== null && time - this.lastFrame > 50) { this.slowFrames++; this.changed() }
      this.lastFrame = time
    }
    this.frameId = this.env.frame(this.onFrame)
  }

  private tick(): void {
    if (this.statsStart === null) {
      const current = this.readTimestamp()
      if (current && this.lastTimestamp &&
          (current.performanceTime - this.lastTimestamp.performanceTime) - (current.contextTime - this.lastTimestamp.contextTime) * 1000 > 30) {
        this.dropouts++
      }
      this.lastTimestamp = current
    }
    this.changed()
    if (this.snapshot().playSeconds >= 300) this.report()
  }

  private readStats(): number | null {
    try {
      const n = this.ctx?.playbackStats?.underrunEvents
      return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
    } catch { return null }
  }

  private collectStats(): void {
    if (this.statsStart !== null) this.dropouts += Math.max(0, (this.readStats() ?? this.statsStart) - this.statsStart)
    this.statsStart = null
  }

  private readTimestamp(): { contextTime: number; performanceTime: number } | null {
    try {
      const t = this.ctx?.getOutputTimestamp?.()
      if (typeof t?.contextTime === 'number' && Number.isFinite(t.contextTime) && typeof t.performanceTime === 'number' && Number.isFinite(t.performanceTime))
        return { contextTime: t.contextTime, performanceTime: t.performanceTime }
    } catch { /* Audio timing is optional. */ }
    return null
  }

  private changed(): void { this.onChange?.(this.snapshot()) }
}
