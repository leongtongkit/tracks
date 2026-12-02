// The live voice's telemetry block and tract positions, as read by CHIMERA's analysis (9ce7771).
// Shared with the audio worklet, so it uses only APIs available there.
import { fromUtf8 } from '../../vendor/chimera/wire'
import type { VoiceTelemetry } from '../../vendor/chimera/types'

export const TELE_HEADER = 16
export const TELE_LABELS = 100

export function telemetryLength(head: Float64Array): number {
  const [nArtic, nPh, nOr, nScope] = [head[11], head[12], head[13], head[14]]
  return TELE_HEADER + nArtic + 3 * (nPh + nOr) + 2 * nScope
}

export function decodeTelemetry(block: Float64Array, labels: Uint8Array): { t: VoiceTelemetry; nPh: number; nOr: number } {
  const [phLen, orLen, velumPort, f0, voicing, pLung, outRms, noiseLevel, noiseNode, gate, clock, nArtic, nPh, nOr, nScope, nActive] = block
  let o = TELE_HEADER
  const take = (n: number) => Float32Array.from(block.subarray(o, (o += n)))
  const artic = take(nArtic), phAreas = take(nPh), orAreas = take(nOr), pressureRms = take(nPh + nOr), flow = take(nPh + nOr), glottalArea = take(nScope), glottalFlow = take(nScope)
  const active: string[] = []
  for (let i = 0; i < nActive; i++) active.push(fromUtf8(labels.subarray(i * 25 + 1, i * 25 + 1 + labels[i * 25])))
  return { t: { artic, phAreas, orAreas, phLen, orLen, pressureRms, flow, velumPort, glottalArea, glottalFlow, f0, voicing, pLung, outRms, noiseLevel, noiseNode, gate, clock, active }, nPh, nOr }
}

export function nodeS(nPh: number, nOr: number, phLen: number, orLen: number): Float64Array {
  const s = new Float64Array(nPh + nOr)
  for (let i = 0; i < nPh; i++) s[i] = ((i + 0.5) / nPh) * phLen
  for (let i = 0; i < nOr; i++) s[nPh + i] = phLen + ((i + 0.5) / nOr) * orLen
  return s
}

export type Branches = { pharynxBranches: { base: number; n: number }; oralBranches: { base: number; n: number }; glottisPort: number }
export function branchS(branches: Branches, branch: number, phLen: number, orLen: number): number {
  const ph = branches.pharynxBranches, or = branches.oralBranches
  if (branch >= ph.base && branch < ph.base + ph.n - 1) return ((branch - ph.base + 1) / ph.n) * phLen
  if (branch >= or.base && branch < or.base + or.n - 1) return phLen + ((branch - or.base + 1) / or.n) * orLen
  if (branch === branches.glottisPort) return 0.2
  return -1
}

export function pressureLevel(rms: number): number {
  if (!(rms > 0)) return 0
  const lo = Math.log10(40), hi = Math.log10(4000)
  return Math.max(0, Math.min(1, (Math.log10(rms) - lo) / (hi - lo)))
}
