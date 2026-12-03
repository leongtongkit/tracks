// Records the Show panel's heads as a 9:16 video with the master audio, for
// row 28 of the CHIMERA parity plan. Browsers differ in what MediaRecorder
// writes: Safari records mp4 (H.264 + AAC), Chrome and Firefox record webm
// (VP9 or VP8 + Opus), so the first supported type on this ladder wins and
// the saved file's extension follows it.
import type { DawApp } from '../../daw-app'
import { downloadBlob } from '../../persist'
import { fileBase } from '../../library'

export const VIDEO_MIME_LADDER = [
  'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
  'video/mp4;codecs="avc1,mp4a.40.2"',
  'video/mp4',
  'video/webm;codecs="vp9,opus"',
  'video/webm;codecs="vp8,opus"',
  'video/webm',
] as const

export function pickMimeType(isSupported: (type: string) => boolean): string {
  return VIDEO_MIME_LADDER.find(isSupported) ?? ''
}

const theme = (): Record<string, string> => {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string): string => css.getPropertyValue(name).trim() || fallback
  return { panel: v('--panel-grey', '#eae9e4'), edge: v('--edge', '#c4c3ba'), ink: v('--ink', '#1d1d1b'), accent: v('--accent', '#ff4d00') }
}

export class ShowRecorder {
  private rec: MediaRecorder | null = null
  private chunks: Blob[] = []
  private audioDest: MediaStreamAudioDestinationNode | null = null
  private frame: number | null = null
  private discard = false
  startedAt = 0
  readonly canvas = document.createElement('canvas')
  constructor(private readonly app: DawApp, private readonly draw: (ctx: CanvasRenderingContext2D, theme: Record<string, string>) => void, private readonly suffix = 'show') {
    this.canvas.width = 720; this.canvas.height = 1280
  }
  get active(): boolean { return this.rec !== null && this.rec.state === 'recording' }
  start(): boolean {
    if (this.active) return true
    if (typeof MediaRecorder === 'undefined') return false
    const ctx = this.app.audioCtx()
    const stream = this.canvas.captureStream(30)
    if (ctx) {
      // tap the master bus; the show's own tracks play through it
      this.audioDest = ctx.createMediaStreamDestination()
      this.app.song?.masterGain.connect(this.audioDest)
      for (const tr of this.audioDest.stream.getAudioTracks()) stream.addTrack(tr)
    }
    const mimeType = pickMimeType(type => MediaRecorder.isTypeSupported(type))
    let rec: MediaRecorder
    try {
      rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 5_000_000, audioBitsPerSecond: 160_000 })
    } catch { this.cleanup(); return false }
    rec.ondataavailable = e => { if (e.data.size > 0) this.chunks.push(e.data) }
    // a fatal recorder error must not leak the paint loop or the master-bus tap
    rec.onerror = () => { this.discard = true; this.stopRec() }
    rec.onstop = () => {
      if (!this.discard && this.chunks.length > 0) {
        const type = rec.mimeType || mimeType || 'video/webm'
        const ext = type.includes('mp4') ? 'mp4' : 'webm'
        downloadBlob(new Blob(this.chunks, { type }), `${fileBase(this.app.project.name)}-${this.suffix}.${ext}`)
      }
      this.chunks = []
    }
    this.rec = rec
    this.discard = false
    this.startedAt = performance.now()
    rec.start(500)
    this.paint()
    return true
  }
  private paint(): void {
    const ctx = this.canvas.getContext('2d')
    if (ctx) { ctx.fillStyle = '#111113'; ctx.fillRect(0, 0, 720, 1280); this.draw(ctx, theme()) }
    this.frame = requestAnimationFrame(() => this.paint())
  }
  cancel(): void { this.discard = true; this.stopRec() }
  save(): void { this.discard = false; this.stopRec() }
  private stopRec(): void {
    if (this.rec && this.rec.state !== 'inactive') { try { this.rec.stop() } catch { /* already gone */ } }
    this.cleanup()
  }
  private cleanup(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    if (this.audioDest) { try { this.app.song?.masterGain.disconnect(this.audioDest) } catch { /* engine already rebuilt */ } this.audioDest = null }
    this.rec = null
  }
}
