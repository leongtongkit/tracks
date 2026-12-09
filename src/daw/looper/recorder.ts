// The looper's record pass: a small state machine (idle → armed → recording →
// committed) plus the slicing math that turns a raw mic capture into a
// sample-exact loop. Precision comes from arithmetic on the audio clock, not
// from event timing: the mic captures continuously and the pass is cut at
// commit against beatToTime, so the loop lands on the bar to the frame.

import type { Note } from '../project'
import { loopFrames, quantizeUp, recordWindow, stopLength, type StereoLayer } from './timing'

export type PassState = 'idle' | 'armed' | 'recording'

/** input-latency policy, stated: a performer plays against what they hear, so
 *  the capture is trimmed by the round-trip (base + output) latency */
export function roundTripLatency(ctx: { baseLatency?: number; outputLatency?: number }): number {
  return Math.max(0, ctx.baseLatency ?? 0) + Math.max(0, ctx.outputLatency ?? 0)
}

export interface MicHandle {
  startedAt: number // ctx.currentTime when capture began
  stop(): { toChannels(): StereoLayer | null }
}

export interface RecorderDeps {
  positionBeat(): number
  beatToTime(beat: number): number
  bpm(): number
  barBeats(): number
  sampleRate(): number
  latency(): number
  startMic(): Promise<MicHandle | null> // null when denied/unavailable
  /** the song's loop, when on: beats wrap from end back to start */
  songLoop(): { start: number; end: number } | null
  /** the audio clock, for cutting a mic pass by elapsed time (wrap-proof) */
  now(): number
}

// cut `frames` frames starting at `frame0` out of a capture; negative starts
// zero-pad (a late mic), short tails pad with silence — the loop is ALWAYS
// exactly `frames` long, which is what makes the seam sample-exact
export function sliceLoop(capture: StereoLayer, frame0: number, frames: number): StereoLayer {
  const out: StereoLayer = [new Float32Array(frames), new Float32Array(frames)]
  for (let ch = 0; ch < 2; ch++) {
    const src = capture[ch]
    const dst = out[ch]
    for (let i = 0; i < frames; i++) {
      const at = frame0 + i
      if (at >= 0 && at < src.length) dst[i] = src[at]
    }
  }
  return out
}

export interface AudioPassResult {
  kind: 'audio'
  startBeat: number
  lengthBeats: number
  layer: StereoLayer
  frames: number
}

export interface NotePassResult {
  kind: 'notes'
  startBeat: number
  lengthBeats: number
  notes: Note[]
}

export type PassResult = AudioPassResult | NotePassResult

export class LoopRecorder {
  state: PassState = 'idle'
  private startBeat = 0
  private lengthBeats = 0
  private fixedBars: number | undefined
  private mic: MicHandle | null = null
  private readonly held = new Map<number, { at: number; vel: number }>()
  private notes: Note[] = []
  private startedAtSec = 0 // audio clock, when the pass began rolling

  constructor(private readonly deps: RecorderDeps) {}

  /** a beat as the pass sees it: a wrapped transport keeps counting forward
   *  from the pass's start, so notes played just after the song's loop end
   *  land where they were played instead of collapsing onto beat 0 */
  private unwrapped(beat: number): number {
    const loop = this.deps.songLoop()
    if (!loop || beat >= this.startBeat - 1e-9) return beat
    const len = loop.end - loop.start
    if (!(len > 0)) return beat
    let b = beat
    while (b < this.startBeat - 1e-9) b += len
    return b
  }

  /** press the record button. kind 'mic' prepares capture FIRST (permission
   *  settles during the count to the bar). Returns the state after the press,
   *  or 'idle' when the mic could not start (the surface shows the app's
   *  existing mic error instead). */
  async press(kind: 'mic' | 'notes', fixedBars?: number): Promise<PassState> {
    if (this.state === 'idle') {
      if (kind === 'mic') {
        this.mic = await this.deps.startMic()
        if (!this.mic) return 'idle'
      }
      const w = recordWindow(this.deps.positionBeat(), this.deps.barBeats(), fixedBars)
      // the bar may have passed while the mic warmed up: take the next one
      const now = this.deps.positionBeat()
      const late = now >= w.start ? Math.ceil((now - w.start) / this.deps.barBeats() - 1e-9) : 0
      this.startBeat = w.start + late * this.deps.barBeats()
      // when the song loops, the next bar line can sit past the loop end: the
      // wrap itself is that bar line, so the pass starts at the loop's top
      const loop = this.deps.songLoop()
      if (loop && this.startBeat >= loop.end - 1e-9) {
        const top = quantizeUp(loop.start, this.deps.barBeats())
        this.startBeat = top < loop.end - 1e-9 ? top : loop.start
      }
      this.lengthBeats = w.length
      this.fixedBars = fixedBars
      this.notes = []
      this.state = 'armed'
      return 'armed'
    }
    if (this.state === 'armed') {
      this.state = 'recording'
      return 'recording'
    }
    return this.state // a third press while recording does nothing; finish() ends the pass
  }

  /** the bar line arrived: the pass is officially rolling */
  begin(): void {
    if (this.state === 'armed') {
      this.state = 'recording'
      this.startedAtSec = this.deps.now()
    }
  }

  /** second press while recording, open length: the end rounds up to bars */
  requestStop(): void {
    if (this.state !== 'recording' || this.fixedBars) return
    this.lengthBeats = stopLength(this.unwrapped(this.deps.positionBeat()), this.startBeat, this.deps.barBeats())
  }

  /** live note while a notes pass is armed/recording (beat-relative capture) */
  noteOn(pitch: number, vel: number): void {
    if (this.state === 'idle') return
    this.held.set(pitch, { at: this.unwrapped(this.deps.positionBeat()), vel })
  }

  noteOff(pitch: number): void {
    const h = this.held.get(pitch)
    if (!h) return
    this.held.delete(pitch)
    this.captureNote(pitch, h.at, this.unwrapped(this.deps.positionBeat()), h.vel)
  }

  /** close anything still held at the stop bar */
  private releaseHeld(endBeat: number): void {
    for (const [pitch, h] of this.held) {
      this.held.delete(pitch)
      this.captureNote(pitch, h.at, endBeat, h.vel)
    }
  }

  private captureNote(pitch: number, fromBeat: number, toBeat: number, vel: number): void {
    const start = Math.max(0, fromBeat - this.startBeat)
    const dur = Math.max(toBeat - fromBeat, 0.05)
    if (start < 0 || dur <= 0) return
    // captured RAW: an open pass does not know its length yet, so notes are
    // never dropped mid-take; finish() clamps to the final loop length
    this.notes.push({ start, dur, pitch, vel })
  }

  /** clamp the raw capture to the loop the stop press chose */
  private clampNotes(len: number): Note[] {
    const out: Note[] = []
    for (const n of this.notes) {
      if (n.start >= len) continue
      out.push(n.start + n.dur <= len ? n : { ...n, dur: len - n.start })
    }
    return out
  }

  /** second press while recording (open length): the end rounds up to bars */
  stopLengthNow(): number {
    return stopLength(this.unwrapped(this.deps.positionBeat()), this.startBeat, this.deps.barBeats())
  }

  /** end the pass and cut the loop; null when nothing usable was captured */
  finish(): PassResult | null {
    if (this.state === 'idle') return null
    const wasRecording = this.state === 'recording'
    this.state = 'idle'
    if (this.mic) {
      const startedAt = this.mic.startedAt
      const capture = this.mic.stop().toChannels()
      this.mic = null
      if (!capture || !wasRecording) return null
      // open length: the stop press sets lengthBeats via requestStop; fall
      // back to the clock for anything that slipped through (never 1 flat bar)
      const bars = this.fixedBars ?? Math.max(1, Math.round(this.lengthBeats / this.deps.barBeats()))
      const frames = loopFrames(bars, this.deps.barBeats(), this.deps.bpm(), this.deps.sampleRate())
      if (frames <= 0) return null
      // cut on the AUDIO clock from the pass's own start moment: beatToTime
      // cannot be trusted across a song-loop wrap, but elapsed time can
      const startSec = this.startedAtSec || this.deps.beatToTime(this.startBeat)
      const frame0 = Math.round((startSec - startedAt - this.deps.latency()) * this.deps.sampleRate())
      return { kind: 'audio', startBeat: this.startBeat, lengthBeats: bars * this.deps.barBeats(), layer: sliceLoop(capture, frame0, frames), frames }
    }
    if (!wasRecording) return null
    const bars = this.fixedBars ?? Math.max(1, Math.round(this.lengthBeats / this.deps.barBeats()))
    this.releaseHeld(this.startBeat + bars * this.deps.barBeats())
    const notes = this.clampNotes(bars * this.deps.barBeats())
    this.notes = []
    if (notes.length === 0) return null
    return { kind: 'notes', startBeat: this.startBeat, lengthBeats: bars * this.deps.barBeats(), notes }
  }

  /** abandon the pass (mode left, transport stopped) */
  cancel(): void {
    if (this.mic) {
      this.mic.stop()
      this.mic = null
    }
    this.held.clear()
    this.notes = []
    this.state = 'idle'
  }

  get loopStart(): number {
    return this.startBeat
  }
}
