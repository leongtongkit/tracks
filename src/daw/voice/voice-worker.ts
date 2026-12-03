// The singing voice's own thread: loads the engine and the pronouncing dictionary once, then
// answers the renderer: lyrics to syllables, and voice clips to samples.

import wasmUrl from '../../vendor/chimera/chimera.wasm?url'
import dictionaryUrl from '../../vendor/chimera/cmudict.txt.gz?url'
import mandarinUrl from '../../vendor/chimera/mandarin.txt.gz?url'
import { areasOf, transferOf, benchmarkLive, creatureCatalog, demoSongs, formants, headFrame, loadEngine, loadMandarin, lyricsToSyllables, padPlan, planSpeech, renderJobWith, skippedIpa, speechLines, vowelTable } from './engine'
import { call } from '../../vendor/chimera/chimera'
import type { CreatureTelemetry } from '../../vendor/chimera/types'
import { syllableReader } from './mandarin'
import type { VoiceRequest, VoiceResponse } from './renderer'

async function gzipText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    // the file is gzip; a server may already have unpacked it on the way
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes)
    return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
  } catch {
    return null
  }
}

const dictionary = (): Promise<string | null> => gzipText(dictionaryUrl)
const readSyllables = syllableReader(() => gzipText(mandarinUrl), loadMandarin, lyricsToSyllables)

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
    .then(async () => {
      if (req.type === 'syllables') {
        reply({ id: req.id, ok: true, syllables: await readSyllables(req.texts, req.lang) })
      } else if (req.type === 'catalog') {
        reply({ id: req.id, ok: true, demos: demoSongs() })
      } else if (req.type === 'creatures') {
        reply({ id: req.id, ok: true, creatures: creatureCatalog() })
      } else if (req.type === 'creaturePreview') {
        reply({ id: req.id, ok: true, preview: call<CreatureTelemetry>('creaturePreview', { id: req.creature, params: req.params }) })
      } else if (req.type === 'vowels') {
        reply({ id: req.id, ok: true, vowels: vowelTable() })
      } else if (req.type === 'formants') {
        reply({ id: req.id, ok: true, formants: formants(req, req.artic) })
      } else if (req.type === 'transfer') {
        reply({ id: req.id, ok: true, transfer: transferOf(req, req.artic) })
      } else if (req.type === 'areas') {
        reply({ id: req.id, ok: true, areas: areasOf(req, req.artic) })
      } else if (req.type === 'head') {
        reply({ id: req.id, ok: true, head: headFrame(req, req.artic, req.placed) })
      } else if (req.type === 'benchmark') {
        reply({ id: req.id, ok: true, elapsed: benchmarkLive() })
      } else if (req.type === 'pad') {
        reply({ id: req.id, ok: true, pad: padPlan(req.consonant, req.vowel, req) })
      } else if (req.type === 'speech') {
        const { lines, plans } = speechLines(req)
        const plan = planSpeech(req.from > 0 ? lines.slice(req.from).join('\n') : req.text, req)
        reply({ id: req.id, ok: true, speech: { lines, linePlans: plans.map(p => p.plan), transcription: plan?.transcription ?? '', plan: plan?.plan ?? null, ...(req.ipa ? { skipped: skippedIpa(req.text) } : {}) } })
      } else {
        const { samples, message, tele } = renderJobWith(req.job)
        reply({ id: req.id, ok: true, samples, ...(message ? { message } : {}), ...(tele ? { tele } : {}) }, tele ? [samples.buffer, tele] : [samples.buffer])
      }
    })
    .catch((err: unknown) => reply({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) }))
}
