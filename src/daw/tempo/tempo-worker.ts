// The tempo finder's worker: realtime-bpm-analyzer's whole-file reading (its tempogram engine, on
// plain samples, so no audio context is needed here), settled by the readings of 8 s windows (see
// settle in tempo-rules.ts). Loaded only by match-tempo.ts.

import { analyzeChannelData } from 'realtime-bpm-analyzer/node'
import type { TempoRequest, TempoResponse } from './match-tempo'
import { HOP_SECONDS, settle, WINDOW_SECONDS, type TempoReading } from './tempo-rules'

const post = (m: TempoResponse): void => (self as unknown as Worker).postMessage(m)

async function read(samples: Float32Array, rate: number): Promise<TempoReading | null> {
  const r = await analyzeChannelData(samples, rate)
  return r && { bpm: r.bpm, exact: r.bpmExact, confidence: r.confidence }
}

self.onmessage = async (e: MessageEvent<TempoRequest>) => {
  const { id, mono, rate } = e.data
  try {
    const whole = await read(mono, rate)
    const windows: (TempoReading | null)[] = []
    const win = Math.round(WINDOW_SECONDS * rate), hop = Math.round(HOP_SECONDS * rate)
    if (whole) for (let s = 0; s + win <= mono.length; s += hop) windows.push(await read(mono.subarray(s, s + win), rate))
    post({ id, ok: true, reading: settle(whole, windows) })
  } catch (err) {
    post({ id, ok: false, message: String(err) })
  }
}
