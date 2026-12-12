// The page scanner's own thread. On the first scan it loads the ONNX runtime and the two detector
// models (only now, never with the editor); then it levels the photo, finds the staves, runs the
// detector, reads the notes and the printed tempo. The photo stays in this browser: nothing is sent anywhere.
import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import trunkUrl from '../../vendor/copista/copista2m_trunk.onnx?url'
import verifierUrl from '../../vendor/copista/copista2m_verifier.onnx?url'
import { createDetector, PINNED } from './detect'
import { preparePage } from './prep'
import { findStaves } from './staves'
import { readPage } from './read'
import { readTempo } from './tempo'
import type { ScanRequest, ScanResponse } from './types'

ort.env.wasm.numThreads = 1 // the page is not cross-origin isolated, so no shared-memory threads
ort.env.wasm.wasmPaths = { wasm: wasmUrl }

const reply = (msg: ScanResponse): void => self.postMessage(msg)

// held across scans; a failed load is tried again next time (createDetector resets itself)
const detector = createDetector(ort, {
  trunk: { url: trunkUrl, sha256: PINNED.trunk },
  verifier: { url: verifierUrl, sha256: PINNED.verifier },
})

const running = new Map<number, AbortController>()
const isAbort = (c: AbortController, err: unknown): boolean =>
  c.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')

self.onmessage = async (e: MessageEvent<ScanRequest>) => {
  const msg = e.data
  if (msg.type === 'cancel') {
    running.get(msg.id)?.abort()
    return
  }
  const { id } = msg
  const controller = new AbortController()
  running.set(id, controller)
  try {
    try {
      await detector.preload(controller.signal, (_stage, frac) => reply({ id, type: 'progress', stage: 'model', frac }))
    } catch (err) {
      if (isAbort(controller, err)) reply({ id, type: 'aborted' })
      else reply({ id, type: 'error', stage: 'load', message: String(err) })
      return
    }
    try {
      reply({ id, type: 'progress', stage: 'read', frac: 0 })
      const page = preparePage(msg.gray, msg.width, msg.height)
      const map = findStaves(page.gray, page.w, page.h)
      if (!map.staves.length) {
        reply({ id, type: 'done', result: { ok: false, kind: 'unreadable' } })
        return
      }
      reply({ id, type: 'progress', stage: 'read', frac: 0.05 })
      const dets = await detector.detect(page.gray, page.w, page.h, map.spacing, {
        signal: controller.signal,
        onProgress: f => reply({ id, type: 'progress', stage: 'read', frac: 0.05 + f * 0.9 }),
      })
      // the tempo printed above the first staff, when there is one that reads for sure; else the default
      const bpm = readTempo(page.gray, page.w, page.h, map.staves[0], map.spacing) ?? undefined
      const result = readPage(map.staves, dets, { bpm })
      reply({ id, type: 'progress', stage: 'read', frac: 1 })
      reply({ id, type: 'done', result })
    } catch (err) {
      if (isAbort(controller, err)) reply({ id, type: 'aborted' })
      else reply({ id, type: 'error', stage: 'run', message: String(err) })
    }
  } finally {
    running.delete(id)
  }
}
