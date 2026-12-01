// The singing voice's own thread: loads the engine and the pronouncing dictionary once, then
// answers the renderer: lyrics to syllables, and voice clips to samples.

import wasmUrl from '../../vendor/chimera/chimera.wasm?url'
import dictionaryUrl from '../../vendor/chimera/cmudict.txt.gz?url'
import { benchmarkLive, demoSongs, loadEngine, lyricsToSyllables, renderJob } from './engine'
import type { VoiceRequest, VoiceResponse } from './renderer'

async function dictionary(): Promise<string | null> {
  try {
    const res = await fetch(dictionaryUrl)
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    // the file is gzip; a server may already have unpacked it on the way
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes)
    return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
  } catch {
    return null
  }
}

const ready = (async () => {
  const [wasm, words] = await Promise.all([
    fetch(wasmUrl).then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.arrayBuffer()
    }),
    dictionary(),
  ])
  await loadEngine(wasm, words)
})()

const reply = (msg: VoiceResponse, transfer: Transferable[] = []): void => self.postMessage(msg, { transfer })

self.onmessage = (e: MessageEvent<VoiceRequest>) => {
  const req = e.data
  void ready
    .then(() => {
      if (req.type === 'syllables') {
        reply({ id: req.id, ok: true, syllables: req.texts.map(lyricsToSyllables) })
      } else if (req.type === 'catalog') {
        reply({ id: req.id, ok: true, demos: demoSongs() })
      } else if (req.type === 'benchmark') {
        reply({ id: req.id, ok: true, elapsed: benchmarkLive() })
      } else {
        const samples = renderJob(req.job)
        reply({ id: req.id, ok: true, samples }, [samples.buffer])
      }
    })
    .catch((err: unknown) => reply({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) }))
}
