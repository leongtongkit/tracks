// Integrity-checked access to the vendored LV-Chordia assets: every file's
// SHA-256 is verified against the values pinned by the model's publishers
// before a single byte of it is used. Ported from the upstream runtime's
// assets.js (MIT) with the plan URLs resolved through vite's asset imports —
// the files are hashed at build time, so they cannot be swapped on the wire
// either.
import { hydratePlan, type HydratedPlan } from './cqt'

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Operation aborted', 'AbortError')
}

interface ManifestEntry { index: number, tuning: number, file: string, sha256: string, metadataSha256: string }
interface DspManifest { entries: ManifestEntry[], tuningEdges: number[] }

export interface Asset {
  url: string
  /** the publisher's pinned SHA-256 for this exact file */
  sha256: string
}

async function verifiedBytes(asset: Asset, signal?: AbortSignal): Promise<ArrayBuffer> {
  checkAbort(signal)
  const response = await fetch(asset.url, { signal })
  if (!response.ok) throw new Error(`LV artifact download failed: HTTP ${response.status}`)
  const bytes = await response.arrayBuffer()
  checkAbort(signal)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const actual = [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, '0')).join('')
  if (actual !== asset.sha256) throw new Error(`LV SHA256 mismatch for ${asset.url}`)
  checkAbort(signal)
  return bytes
}

interface PlanJson {
  binIndex: number
  tuning: number
  dataFile: string
  dataBytes: number
  dataSha256: string
}

/** Loads and caches the one tuning plan the analysed audio needs. */
export function planLoader(
  index: DspManifest,
  planUrls: Map<string, Asset>,
  signal?: AbortSignal,
): (binIndex: number) => Promise<HydratedPlan> {
  if (index.entries?.length !== 100 || index.tuningEdges?.length !== 101 ||
      !index.entries.every((entry, i) => entry.index === i && entry.tuning === index.tuningEdges[i]))
    throw new Error('Expected the complete ordered 100-bin LV DSP table')
  const cache = new Map<number, HydratedPlan>()
  return async (binIndex: number): Promise<HydratedPlan> => {
    if (!Number.isInteger(binIndex) || binIndex < 0 || binIndex >= 100) throw new RangeError('Invalid native tuning bin')
    const cached = cache.get(binIndex)
    if (cached) return cached
    const entry = index.entries[binIndex]!
    const metadataAsset = planUrls.get(entry.file)
    if (!metadataAsset) throw new Error(`LV DSP metadata missing: ${entry.file}`)
    const metadata = JSON.parse(new TextDecoder().decode(await verifiedBytes(metadataAsset, signal))) as PlanJson
    if (metadata.binIndex !== binIndex || metadata.tuning !== index.tuningEdges[binIndex] || metadata.dataSha256 !== entry.sha256)
      throw new Error('LV tuning-plan metadata mismatch')
    const kernelsAsset = planUrls.get(metadata.dataFile)
    if (!kernelsAsset) throw new Error(`LV DSP kernels missing: ${metadata.dataFile}`)
    const bytes = await verifiedBytes(kernelsAsset, signal)
    if (bytes.byteLength !== metadata.dataBytes) throw new Error('LV kernel byte count mismatch')
    const plan = hydratePlan(metadata as Parameters<typeof hydratePlan>[0], bytes)
    cache.set(binIndex, plan)
    return plan
  }
}
