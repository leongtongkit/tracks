// The voice cleaner's own thread. On first use it loads the DPDFNet model and
// the ONNX runtime that plays it (only now, never with the studio); then it
// cleans the audio it is sent. The audio stays in this browser: nothing is
// sent anywhere.
import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import modelUrl from '../../vendor/dpdfnet/dpdfnet2_48khz_hr.onnx?url'
import { createCleaner, PINNED } from './dpdfnet'
import type { CleanupRequest, CleanupResponse } from './cleanup'

ort.env.wasm.numThreads = 1 // the page is not cross-origin isolated, so no shared-memory threads
ort.env.wasm.wasmPaths = { wasm: wasmUrl }

const reply = (msg: CleanupResponse): void => self.postMessage(msg)

let cleanerLoading: Promise<ReturnType<typeof createCleaner>> | null = null

function getCleaner(): Promise<ReturnType<typeof createCleaner>> {
  cleanerLoading ??= Promise.resolve(createCleaner(ort, { url: modelUrl, sha256: PINNED.model }))
  cleanerLoading.catch(() => (cleanerLoading = null)) // a failed load is tried again next time
  return cleanerLoading
}

const running = new Map<number, AbortController>()

self.onmessage = async (e: MessageEvent<CleanupRequest>) => {
  const msg = e.data
  if (msg.type === 'cancel') {
    running.get(msg.id)?.abort()
    return
  }
  const { id, channels, rate } = msg
  const controller = new AbortController()
  running.set(id, controller)
  let made: ReturnType<typeof createCleaner>
  try {
    made = await getCleaner()
    // load the model here, in the load phase: a download failure must say
    // "could not load", not "went wrong"
    await made.preload(controller.signal, (stage, frac) => reply({ id, type: 'progress', stage, frac }))
  } catch (err) {
    running.delete(id)
    const aborted = controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
    if (aborted) reply({ id, type: 'aborted', message: 'abort' })
    else reply({ id, type: 'error', stage: 'load' as const, message: String(err) })
    return
  }
  try {
    const result = await made.clean(channels, rate, {
      signal: controller.signal,
      onProgress: (stage, frac) => reply({ id, type: 'progress', stage, frac }),
    })
    reply({ id, type: 'done', channels: result.channels, rate: 48000 })
  } catch (err) {
    const aborted = controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
    if (aborted) reply({ id, type: 'aborted', message: String(err) })
    else reply({ id, type: 'error', stage: 'run' as const, message: String(err) })
  } finally {
    running.delete(id)
  }
}
