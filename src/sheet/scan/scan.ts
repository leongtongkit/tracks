// "Scan a page": decodes a photo of printed music, turns it to grayscale and hands it to the
// page reader (scan-worker.ts). This module, the worker and the model load only when the visitor
// first presses Scan a page, and the photo never leaves the browser.

import type { ScanRequest, ScanResponse, ScanResult } from './types'

const MAX_SIDE = 4096

export interface ScanOptions {
  signal?: AbortSignal
  onProgress?: (stage: 'model' | 'read', frac: number) => void
}

let worker: Worker | null = null
let nextId = 1

/** Rejects with Error('abort') for the visitor's own stop, 'load' / 'run' for a failed worker, 'image' for a file that is no picture. */
export async function scanPhoto(file: File, opts: ScanOptions = {}): Promise<ScanResult> {
  const { signal, onProgress } = opts
  if (signal?.aborted) throw new Error('abort')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('image')
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff' // transparent pixels read as white paper
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const rgba = ctx.getImageData(0, 0, width, height).data
  canvas.width = canvas.height = 0
  const gray = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (rgba[p]! * 77 + rgba[p + 1]! * 150 + rgba[p + 2]! * 29) >> 8
  }
  if (signal?.aborted) throw new Error('abort')

  worker ??= new Worker(new URL('./scan-worker.ts', import.meta.url), { type: 'module' })
  const w = worker
  const id = nextId++
  return new Promise<ScanResult>((resolve, reject) => {
    const finish = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const onMessage = (e: MessageEvent<ScanResponse>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') return onProgress?.(m.stage, m.frac)
      finish()
      if (m.type === 'done') resolve(m.result)
      else reject(new Error(m.type === 'aborted' ? 'abort' : m.stage))
    }
    const onError = (e: ErrorEvent) => {
      // the worker's own code failed to load
      e.preventDefault()
      finish()
      w.terminate()
      if (worker === w) worker = null
      reject(new Error('load'))
    }
    const onAbort = () => w.postMessage({ id, type: 'cancel' } satisfies ScanRequest)
    w.addEventListener('message', onMessage)
    w.addEventListener('error', onError)
    signal?.addEventListener('abort', onAbort)
    w.postMessage({ id, type: 'scan', gray, width, height } satisfies ScanRequest, [gray.buffer])
  })
}
