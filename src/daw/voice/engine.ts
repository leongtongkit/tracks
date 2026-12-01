// The singing voice engine (CHIMERA by Jameson Hodge, MIT; vendored in src/vendor/chimera):
// lyrics to syllables, and one clip's notes to samples. It runs in the voice worker (and in the
// tests), never on the page's main thread.

import { call, chimeraModule, initChimera } from '../../vendor/chimera/chimera'
import type { DemoSong, Gesture, Syllable } from '../../vendor/chimera/types'
import { writeGestures } from '../../vendor/chimera/wire'
import type { VoiceLang } from '../project'
import { VOICE_RATE, type VoiceJob } from './plan'
import { bestLiveBenchmark } from './live-logic'

const TAIL_SEC = 0.4 // the last breath after the plan ends
const BLOCK = 4096 // largest render request the engine takes
const MAX_RECORDS = 4000 // gestures per schedule call
const BOOK_AHEAD_SEC = 1 // each phrase is booked this long before it starts

type Fn = (...a: number[]) => number
interface VoiceExports {
  memory: WebAssembly.Memory
  engine_new: Fn
  engine_free: Fn
  engine_set_body: Fn
  engine_values: Fn
  engine_set_source: Fn
  engine_set_artic: Fn
  engine_records: Fn
  engine_schedule: Fn
  engine_render: Fn
}

let voice: VoiceExports | null = null

/** Load the engine and, when given, the pronouncing dictionary (without it, words are read letter by letter). */
export async function loadEngine(wasm: BufferSource, dictionary: string | null): Promise<void> {
  await initChimera(wasm)
  if (dictionary) {
    try {
      call('g2pLoad', { text: dictionary })
    } catch {
      // the letter-to-sound rules still read every word
    }
  }
}

/** Lyrics to syllables. `lang` only says how Latin-script words are read (English unless 'tr' or 'fi'); other scripts are detected. */
export function lyricsToSyllables(text: string, lang?: VoiceLang): Syllable[] {
  return call<Syllable[]>('lyricsToSyllables', lang ? { text, lang } : { text })
}

/** Give the engine the Mandarin word list (the unzipped text of mandarin.txt.gz). */
export function loadMandarin(text: string): void {
  call('zhLoad', { text })
}

export function demoSongs(): DemoSong[] {
  return call<{ demoSongs: DemoSong[] }>('catalog', {}).demoSongs.filter(d => ['Made of air', 'Twinkle, twinkle', 'Daisy Bell', 'Ночной ветер', 'さくら さくら', '送别'].includes(d.name))
}

/** Render one clip's singing, mono, at VOICE_RATE. */
export function renderJob(job: VoiceJob): Float32Array<ArrayBuffer> {
  const body = { female: job.female, child: job.child }
  const plans = job.phrases.map(p => ({
    t0: p.t0,
    ...call<{ gestures: Gesture[]; end: number }>('planSong', { notes: p.notes, options: { body, bpm: 60, t0: p.t0, vibrato: job.vibrato } }),
  }))
  const end = plans.reduce((e, p) => Math.max(e, p.end), 0) + TAIL_SEC
  const total = Math.ceil(end * VOICE_RATE)
  const out = new Float32Array(total)

  voice ??= new WebAssembly.Instance(chimeraModule(), {}).exports as unknown as VoiceExports
  const v = voice
  const h = v.engine_new(VOICE_RATE)
  try {
    v.engine_set_body(h, job.female, job.child)
    // the source: NaN leaves a value as it is (f0, glide, pressure, breathiness, tension, …, voiced)
    const values = new Float64Array(v.memory.buffer, v.engine_values(h), 32).fill(NaN)
    values[0] = job.firstHz
    values[2] = 9
    values[3] = job.breathiness
    values[4] = 0.55
    values[10] = 1
    if (job.vibratoRate !== undefined && job.vibratoRate !== 6) values[8] = job.vibratoRate
    if (job.brightness !== undefined && job.brightness !== 0.25) values[11] = job.brightness
    v.engine_set_source(h)
    if (job.epilarynx !== undefined && job.epilarynx !== 0) {
      values.fill(NaN); values[13] = job.epilarynx
      v.engine_set_artic(h, 2)
    }
    let pos = 0
    let next = 0
    while (pos < total) {
      const now = pos / VOICE_RATE
      while (next < plans.length && plans[next].t0 - BOOK_AHEAD_SEC <= now) {
        const gestures = plans[next++].gestures
        for (let i = 0; i < gestures.length; i += MAX_RECORDS) {
          const n = writeGestures(v.memory.buffer, v.engine_records(h), gestures.slice(i, i + MAX_RECORDS), MAX_RECORDS)
          v.engine_schedule(h, n, -now, 0) // lead -now: the gestures keep their times on the sample
        }
      }
      const k = Math.min(BLOCK, total - pos)
      out.set(new Float32Array(v.memory.buffer, v.engine_render(h, k), k), pos)
      pos += k
    }
  } catch (e) {
    voice = null // a trapped instance is not used again
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
  return out
}

/** Estimate one second of sounding audio from the fastest of three renders. */
export function benchmarkLive(): number {
  const syl = lyricsToSyllables('la')[0]
  const plan = call<{ gestures: Gesture[] }>('planSong', { notes: [{ midi: 60, beats: 1, syl }], options: { body: { female: 0, child: 0 }, bpm: 60, t0: 0.2, vibrato: 0 } })
  voice ??= new WebAssembly.Instance(chimeraModule(), {}).exports as unknown as VoiceExports
  const v = voice
  const prepare = (): number => {
    const h = v.engine_new(VOICE_RATE)
    v.engine_set_body(h, 0, 0)
    const values = new Float64Array(v.memory.buffer, v.engine_values(h), 32).fill(NaN)
    values[0] = 261.63; values[2] = 9; values[3] = 0.15; values[4] = 0.55; values[10] = 1
    v.engine_set_source(h)
    for (let i = 0; i < plan.gestures.length; i += MAX_RECORDS) {
      const n = writeGestures(v.memory.buffer, v.engine_records(h), plan.gestures.slice(i, i + MAX_RECORDS), MAX_RECORDS)
      v.engine_schedule(h, n, 0, 0)
    }
    return h
  }
  const warm = prepare()
  try {
    for (let pos = 0; pos < VOICE_RATE / 2; pos += 128) v.engine_render(warm, Math.min(128, VOICE_RATE / 2 - pos))
  } finally { v.engine_free(warm) }
  const elapsed: number[] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    const h = prepare()
    try {
      const start = performance.now()
      for (let pos = 0; pos < VOICE_RATE / 3; pos += 128) v.engine_render(h, Math.min(128, VOICE_RATE / 3 - pos))
      elapsed.push(performance.now() - start)
    } finally { v.engine_free(h) }
  }
  return bestLiveBenchmark(elapsed)
}
