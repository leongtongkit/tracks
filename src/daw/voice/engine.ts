import { TELE_HEADER, telemetryLength, type Branches } from './telemetry'
// The singing voice engine (CHIMERA by Jameson Hodge, MIT; vendored in src/vendor/chimera):
// lyrics to syllables, and one clip's notes to samples. It runs in the voice worker (and in the
// tests), never on the page's main thread.

import { call, chimeraModule, initChimera } from '../../vendor/chimera/chimera'
import type { CallDef, CreatureDef, DemoSong, Gesture, Syllable, HumanFrame, HumanBody } from '../../vendor/chimera/types'
import { writeGestures, writeSteps } from '../../vendor/chimera/wire'
import type { VoiceLang } from '../project'
import { ARTIC_SLOTS, SOURCE_SLOTS, NEUTRAL_ARTIC, fillSlots, type ArticSlot } from './voice-state'
import { articFlag, tipPlaced } from './controls'
import { BEAT_LEAD_SEC, VOICE_RATE, type AnyVoiceJob, type BeatJob, type CreatureJob, type PlayJob, type SpeechJob, type VoiceJob } from './plan'
import { bestLiveBenchmark } from './live-logic'
import type { VowelCatalog } from './vowel-space'
import type { BeatStep } from './beat-format'
import { ipaPhraseTexts, keyBend, textLines, transcribe, type SkippedIpa, type SpeechPhrase, type SpeechSegment } from './speech'

const TAIL_SEC = 0.4 // the last breath after the plan ends
const BLOCK = 4096 // largest render request the engine takes
const MAX_RECORDS = 4000 // gestures per schedule call
const BOOK_AHEAD_SEC = 1 // each phrase is booked this long before it starts
const PLAY_TAIL_SEC = 0.6 // the breath dying away after a Play clip's last note
const BEAT_TAIL_SEC = 0.8 // the last beatbox sound dying away (the crash's hiss is the longest)
const TELE_HOP = 768 // a reading every 6 × 128 samples: the live voice's cadence (processor.ts:200-206, render.rs TELE_HOP at 9ce7771)
const TELE_SCOPE = 32 // every 8th point of the 256-point glottal scope (render.rs TELE_SCOPE)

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
  engine_telemetry: Fn
  engine_set_gate: Fn
  engine_set_beat: Fn
  engine_beat_hit: Fn
  engine_beat_step: Fn
  engine_set_creature: Fn
  engine_creature_param: Fn
  engine_play_call: Fn
  engine_stop_call: Fn
  chimera_alloc: Fn
  chimera_free: Fn
  chimera_result_ptr: Fn
  chimera_result_len: Fn
}

let voice: VoiceExports | null = null

// the airway models of recent bodies, most recent last, for the vowel map's formants (the site keeps 8)
type Model = { model: number; body: HumanBody; nPh: number; nOr: number } & Branches
const models = new Map<string, Model>()

/** The vowel map's catalog: each preset's calibrated vowels and the engine's neutral mouth. */
export function vowelTable(): VowelCatalog {
  const c = call('catalog') as VowelCatalog
  return { vowels: c.vowels, vowelTargets: c.vowelTargets, neutral: c.neutral }
}

function modelFor(body: { female: number; child: number }): Model {
  const key = `${body.female},${body.child}`
  let model = models.get(key)
  if (model === undefined) model = call<Model>('model', { body: { female: body.female, child: body.child }, sampleRate: 48000 })
  models.delete(key)
  models.set(key, model)
  if (models.size > 8) {
    const [oldest, old] = models.entries().next().value!
    models.delete(oldest)
    call('dropModel', { model: old.model })
  }
  return model
}

export type Transfer = { freqs: number[]; db: number[]; formants: number[] }
export type Areas = { phAreas: number[]; orAreas: number[]; phLen: number; orLen: number }

export function transferOf(body: { female: number; child: number }, artic: Record<string, number>): Transfer {
  return call<Transfer>('transfer', { model: modelFor(body).model, artic })
}

export function areasOf(body: { female: number; child: number }, artic: Record<string, number>): Areas {
  return call<Areas>('apply', { model: modelFor(body).model, artic })
}

/** The formants of a mouth shape in this body (the site's VoiceModel.transfer, at 48 kHz). */
export function formants(body: { female: number; child: number }, artic: Record<string, number>): number[] {
  return transferOf(body, artic).formants
}

/** The body's head geometry for a mouth shape. */
export function headFrame(body: { female: number; child: number }, artic: Partial<Record<ArticSlot, number>>, placed: boolean): { frame: HumanFrame; body: HumanBody; artic: Record<ArticSlot, number>; nPh: number; nOr: number; branches: Branches } {
  const full = { ...NEUTRAL_ARTIC, ...artic }
  if (!placed) {
    const tip = call<{ x: number; y: number }>('restTip', { jaw: full.jaw, tbX: full.tbX, tbY: full.tbY })
    full.ttX = tip.x; full.ttY = tip.y
  }
  const model = modelFor(body)
  return { frame: call<HumanFrame>('frame', { model: model.model, artic: full }), body: model.body, artic: full, nPh: model.nPh, nOr: model.nOr, branches: { pharynxBranches: model.pharynxBranches, oralBranches: model.oralBranches, glottisPort: model.glottisPort } }
}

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

/** Render one voice clip (sung, spoken or played), mono, at VOICE_RATE. */
export function renderJob(job: AnyVoiceJob): Float32Array<ArrayBuffer> {
  return renderJobWith(job).samples
}

/** The same, with a plain message when the clip asks for something the engine does not have (a creature call it lacks),
 *  and the engine's readings over the clip (sung, spoken, played and beat clips) in CHIMERA's show telemetry layout. */
export function renderJobWith(job: AnyVoiceJob): Rendered & { message?: string } {
  return 'kind' in job && job.kind === 'creature' ? renderCreature(job) : renderPlain(job)
}

type Rendered = { samples: Float32Array<ArrayBuffer>; tele?: ArrayBuffer }
const silent = (): Rendered => ({ samples: new Float32Array(0) })

function renderPlain(job: Exclude<AnyVoiceJob, CreatureJob>): Rendered {
  if ('kind' in job) return job.kind === 'speech' ? renderSpeech(job) : job.kind === 'beat' ? renderBeat(job) : renderPlay(job)
  return renderSung(job)
}

/** The voice's readings over a render, in CHIMERA's show telemetry file ("CHTL", render.rs TeleRecorder at 9ce7771): frame i
 *  is the state at sample i·hop, frame 0 before any sound, and a last part hop gets no frame. Taking a reading changes
 *  nothing but its RMS levels, so the sound is the same. */
class TeleRecorder {
  private data = new Float32Array(0)
  private frames = 0
  private len = 0
  private counts = [0, 0, 0] // nArtic, nPh, nOr
  constructor(private readonly v: VoiceExports, private readonly h: number, private readonly total: number, private readonly body: { female: number; child: number }) { this.snap() }
  snap(): void {
    const p = this.v.engine_telemetry(this.h), memory = this.v.memory.buffer
    const head = new Float64Array(memory, p, TELE_HEADER)
    const [nArtic, nPh, nOr, nScope] = [head[11], head[12], head[13], head[14]]
    if (!this.len) {
      this.counts = [nArtic, nPh, nOr]
      this.len = 11 + nArtic + 3 * (nPh + nOr) + 2 * TELE_SCOPE
      this.data = new Float32Array((Math.floor(this.total / TELE_HOP) + 1) * this.len)
    } else if (nArtic !== this.counts[0] || nPh !== this.counts[1] || nOr !== this.counts[2]) throw new Error('the airway changed during the render')
    const block = new Float64Array(memory, p, telemetryLength(head)), d = this.data, arrays = nArtic + 3 * (nPh + nOr)
    let o = this.frames++ * this.len
    d.set(block.subarray(0, 11), o); o += 11
    d.set(block.subarray(TELE_HEADER, TELE_HEADER + arrays), o); o += arrays
    for (let k = 0, at = TELE_HEADER + arrays; k < 2; k++, at += nScope) for (let i = 0; i < TELE_SCOPE; i++) d[o++] = block[at + Math.floor((i * nScope) / TELE_SCOPE)]
  }
  bytes(): ArrayBuffer {
    const out = new ArrayBuffer(48 + 4 * this.frames * this.len), view = new DataView(out)
    for (let i = 0; i < 4; i++) view.setUint8(i, 'CHTL'.charCodeAt(i))
    ;[1, VOICE_RATE, TELE_HOP, this.frames, this.len, ...this.counts, TELE_SCOPE].forEach((x, i) => view.setUint32(4 + 4 * i, x, true))
    view.setFloat32(40, this.body.female, true); view.setFloat32(44, this.body.child, true)
    new Float32Array(out, 48).set(this.data.subarray(0, this.frames * this.len))
    return out
  }
}

/** Render `k` frames into `out` at `pos`; when recording, the calls end on each hop, where a reading is taken. */
function renderInto(v: VoiceExports, h: number, out: Float32Array, pos: number, k: number, rec: TeleRecorder | null): void {
  for (const end = pos + k; pos < end; ) {
    const n = (rec ? Math.min(end, (Math.floor(pos / TELE_HOP) + 1) * TELE_HOP) : end) - pos
    out.set(new Float32Array(v.memory.buffer, v.engine_render(h, n), n), pos)
    pos += n
    if (rec && pos % TELE_HOP === 0) rec.snap()
  }
}

function renderSung(job: VoiceJob): Rendered {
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
    // the Play controls, where set (a pitch among them is the notes' to set)
    for (const [key, value] of Object.entries(job.play?.source ?? {})) if (key !== 'f0' && value !== undefined) values[SOURCE_SLOTS.indexOf(key as never)] = value
    v.engine_set_source(h)
    const artic: Partial<Record<string, number>> = { ...job.play?.artic }
    if (job.epilarynx !== undefined && job.epilarynx !== 0) artic.epilarynx = job.epilarynx
    if (Object.keys(artic).length) {
      fillSlots(values, ARTIC_SLOTS, artic)
      v.engine_set_artic(h, tipPlaced(job.play) ? 0 : 2)
    }
    const rec = new TeleRecorder(v, h, total, body)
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
      renderInto(v, h, out, pos, k, rec)
      pos += k
    }
    return { samples: out, tele: rec.bytes() }
  } catch (e) {
    voice = null // a trapped instance is not used again
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
}

const instance = (): VoiceExports => (voice ??= new WebAssembly.Instance(chimeraModule(), {}).exports as unknown as VoiceExports)

/** A new engine holding the voice's whole state, as the site's does (the tip of the tongue at rest, free to follow the body). */
function stateEngine(v: VoiceExports, job: { female: number; child: number; source: number[]; artic: number[]; placed?: true }): { h: number; values: Float64Array } {
  const h = v.engine_new(VOICE_RATE)
  v.engine_set_body(h, job.female, job.child)
  const values = new Float64Array(v.memory.buffer, v.engine_values(h), 32)
  values.fill(NaN); values.set(job.source)
  v.engine_set_source(h)
  values.fill(NaN); values.set(job.artic)
  v.engine_set_artic(h, articFlag(job.placed === true))
  v.engine_set_gate(h, 0)
  return { h, values }
}

/** Render `total` frames, calling `at(now)` at each of `times` (seconds, ascending) on the way, and taking `rec`'s readings. */
function renderWith(v: VoiceExports, h: number, total: number, times: number[], at: (i: number, now: number) => void, rec: TeleRecorder | null = null): Float32Array<ArrayBuffer> {
  const out = new Float32Array(total)
  let pos = 0
  let next = 0
  while (pos < total) {
    while (next < times.length && Math.round(times[next] * VOICE_RATE) <= pos) at(next, pos / VOICE_RATE), next++
    const until = next < times.length ? Math.max(pos + 1, Math.round(times[next] * VOICE_RATE)) : total
    const k = Math.min(BLOCK, total - pos, until - pos)
    renderInto(v, h, out, pos, k, rec)
    pos += k
  }
  return out
}

export interface SpokenPlan { phrases: SpeechPhrase[]; plan: { gestures: Gesture[]; segments: unknown[]; end: number }; transcription: string }

export function padPlan(consonant: string, vowel: string, o: { female: number; child: number; rate: number; f0: number }): SpokenPlan['plan'] {
  return call<SpokenPlan['plan']>('planPhrases', {
    phrases: [{ segments: call('tokenizeIpa', { text: `ˈ${vowel}${consonant}${vowel}` }), intonation: 'flat' }],
    options: { body: { female: o.female, child: o.child }, rate: o.rate, f0: o.f0, t0: 0 },
  })
}

/** The site's `speakText`: Turkish or Finnish spelling rules, or the English dictionary (with its letter-to-sound rules for unknown words), then the planner. Null when there is nothing to say. */
export function planSpeech(text: string, o: { lang?: VoiceLang; ipa?: true; female: number; child: number; rate: number; f0: number }): SpokenPlan | null {
  if (!text.trim()) return null
  const lang = o.lang ?? 'en'
  let phrases: SpeechPhrase[]
  if (o.ipa) {
    // the site's ipaToPhrases: each phrase as written, a statement, 0.3 s apart; nothing it can say, nothing to plan
    phrases = ipaPhraseTexts(text).map(p => ({ segments: call<SpeechSegment[]>('tokenizeIpa', { text: p }), intonation: 'statement', pause: 0.3, words: [] }))
    if (!phrases.some(p => p.segments.length)) return null
  } else {
    phrases = call<SpeechPhrase[]>(lang === 'tr' ? 'trPhrases' : lang === 'fi' ? 'fiPhrases' : 'g2pPhrases', { text })
    if (!phrases.length) return null
  }
  const plan = call<SpokenPlan['plan']>('planPhrases', {
    phrases: phrases.map(p => ({ segments: p.segments, intonation: p.intonation, pause: p.pause })),
    options: { ipa: !!o.ipa, lang, body: { female: o.female, child: o.child }, rate: o.rate, f0: o.f0, englishSpeech: !!o.ipa || lang === 'en', t0: 0 },
  })
  return { phrases, plan, transcription: transcribe(phrases) }
}

/** What the engine leaves out of IPA text, read as the site's Speak box reads it (its phrases joined by " | "). */
export function skippedIpa(text: string): SkippedIpa {
  return call<SkippedIpa>('skippedIpa', { text: ipaPhraseTexts(text).join(' | ') })
}

/** The lines a note can say (the plugin's: lines with something to say), and what the clip says first. */
export function speechLines(job: Pick<SpeechJob, 'text' | 'lang' | 'ipa' | 'female' | 'child' | 'rate' | 'f0'>): { lines: string[]; plans: SpokenPlan[] } {
  const lines: string[] = []
  const plans: SpokenPlan[] = []
  for (const line of textLines(job.text)) {
    const p = planSpeech(line, job)
    if (p) { lines.push(line); plans.push(p) }
  }
  return { lines, plans }
}

/** What a speech clip says: its text from line `from` at its start, or a line per note. */
export function speechUtterances(job: SpeechJob): { t: number; semis: number; plan: SpokenPlan }[] {
  if (!job.notes) {
    const text = job.from > 0 ? speechLines(job).lines.slice(job.from).join('\n') : job.text
    const plan = planSpeech(text, job)
    return plan ? [{ t: 0.5, semis: 0, plan }] : []
  }
  const { plans } = speechLines(job)
  if (!plans.length) return []
  let cursor = Math.min(job.from, plans.length - 1)
  return job.notes.map(n => {
    const plan = plans[cursor]
    cursor = (cursor + 1) % plans.length
    return { t: n.t, semis: n.semis, plan }
  })
}

/** The plugin's key bend, offline: the line's pitch targets and the voice's own pitch, moved together. */
export function bentGestures(gestures: Gesture[], bend: number): Gesture[] {
  return bend === 1 ? gestures : gestures.map(g => ('f0' in g.targets ? { ...g, targets: { ...g.targets, f0: (g.targets as Record<string, number>).f0 * bend } } : g))
}

/** A render that keeps its readings: `go(total, rec)` renders `total` frames. */
function recorded(v: VoiceExports, h: number, end: number, body: { female: number; child: number }, go: (total: number, rec: TeleRecorder) => Float32Array<ArrayBuffer>): Rendered {
  const total = Math.ceil(end * VOICE_RATE), rec = new TeleRecorder(v, h, total, body)
  return { samples: go(total, rec), tele: rec.bytes() }
}

function renderSpeech(job: SpeechJob): Rendered {
  const says = speechUtterances(job)
  if (!says.length) return silent()
  const end = says.reduce((e, s, i) => Math.max(e, i + 1 < says.length ? 0 : s.t + s.plan.plan.end), 0) + TAIL_SEC
  const v = instance()
  const { h, values } = stateEngine(v, job)
  try {
    return recorded(v, h, end, job, (total, rec) => renderWith(v, h, total, says.map(s => s.t), i => {
      const s = says[i]
      const bend = keyBend(60 + s.semis)
      values.fill(NaN); values[0] = job.f0 * bend
      v.engine_set_source(h)
      const gestures = bentGestures(s.plan.plan.gestures, bend)
      for (let k = 0; k < gestures.length; k += MAX_RECORDS) {
        const n = writeGestures(v.memory.buffer, v.engine_records(h), gestures.slice(k, k + MAX_RECORDS), MAX_RECORDS)
        v.engine_schedule(h, n, 0, k === 0 ? 1 : 0) // a new line cuts the one sounding
      }
    }, rec))
  } catch (e) {
    voice = null
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
}

function renderPlay(job: PlayJob): Rendered {
  if (!job.events.length) return silent()
  const end = job.events[job.events.length - 1].t + PLAY_TAIL_SEC
  const v = instance()
  const { h, values } = stateEngine(v, job)
  try {
    return recorded(v, h, end, job, (total, rec) => renderWith(v, h, total, job.events.map(e => e.t), i => {
      const e = job.events[i]
      if (e.f0 !== undefined) { values.fill(NaN); values[0] = e.f0; v.engine_set_source(h) }
      v.engine_set_gate(h, e.gate)
    }, rec))
  } catch (e) {
    voice = null
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
}

/** The beat player's clock (BeatPlayer at 9ce7771): step 0 at its horizon, each tempo from its step
 *  on (40 to 240 bpm), sixteenths, an odd step `swing` × half a step late. */
export function beatClock(job: Pick<BeatJob, 'tempo' | 'swing'>) {
  const segs: { step: number; d: number; t: number }[] = []
  for (const p of job.tempo) {
    const prev = segs[segs.length - 1]
    segs.push({ step: p.step, d: 60 / Math.min(240, Math.max(40, p.bpm)) / 4, t: prev ? prev.t + (p.step - prev.step) * prev.d : BEAT_LEAD_SEC })
  }
  const seg = (s: number) => segs.reduce((g, x) => (x.step <= s ? x : g), segs[0])
  const base = (s: number): number => { const g = seg(s); return g.t + (s - g.step) * g.d }
  return { seg, base, at: (s: number): number => base(s) + (s % 2 === 1 ? job.swing * 0.5 * seg(s).d : 0) }
}

/** The beatbox's ready pose (`beatReady`) on the voice's mouth, as the site's Beatbox mode sets it. */
export function beatArtic(job: Pick<BeatJob, 'female' | 'child' | 'artic'>): number[] {
  const ready = call<Partial<Record<string, number>>>('beatReady', { body: { female: job.female, child: job.child } })
  return ARTIC_SLOTS.map((k, i) => ready[k] ?? job.artic[i])
}

function renderBeat(job: BeatJob): Rendered {
  const n = job.steps.length
  let last = job.count - 1 // the last step that sounds
  while (last >= 0 && !job.steps[last % n]) last--
  if (last < 0) return silent()
  const clock = beatClock(job)
  // it lasts until the next sound, round the loop, as the player gives it
  let rests = 0
  while (rests < n - 1 && !job.steps[(last + 1 + rests) % n]) rests++
  const end = Math.max(clock.base(job.count), clock.at(last) + (1 + rests) * clock.seg(last).d) + BEAT_TAIL_SEC
  // the player books each step BEAT_LEAD_SEC before it sounds: a change made between two bookings starts at the second
  const between = (s: number): number => clock.base(s) - BEAT_LEAD_SEC - 0.35 * clock.seg(s - 1).d
  const v = instance()
  const { h } = stateEngine(v, { ...job, artic: beatArtic(job) })
  try {
    v.engine_set_beat(h, 1, writeSteps(v.memory.buffer, v.engine_records(h), job.steps), job.tempo[0].bpm, job.swing, 1)
    const changes = [
      ...job.tempo.slice(1).map(p => ({ t: between(p.step), run: () => v.engine_set_beat(h, 0, 0, p.bpm, NaN, 2) })),
      // the clip ends: the pattern goes quiet, and what already sounds dies away
      { t: between(job.count), run: () => v.engine_set_beat(h, 1, writeSteps(v.memory.buffer, v.engine_records(h), job.steps.map(() => null)), NaN, NaN, 2) },
    ]
    return recorded(v, h, end, job, (total, rec) => renderWith(v, h, total, changes.map(c => c.t), i => changes[i].run(), rec))
  } catch (e) {
    voice = null
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
}

/** One pad: the sound as soon as the mouth can make it (`engine_beat_hit`), from the voice's state. */
export function renderBeatHit(job: Pick<BeatJob, 'female' | 'child' | 'source' | 'artic' | 'placed'>, step: BeatStep, seconds = 1): Float32Array<ArrayBuffer> {
  const v = instance()
  const { h } = stateEngine(v, { ...job, artic: beatArtic(job) })
  try {
    writeSteps(v.memory.buffer, v.engine_records(h), [step])
    v.engine_beat_hit(h)
    return renderWith(v, h, Math.ceil(seconds * VOICE_RATE), [], () => {})
  } catch (e) {
    voice = null
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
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

/** The bestiary's creatures from the engine's catalog, without their drawing data. */
export type CreatureInfo = Omit<CreatureDef, 'visual' | 'calls'> & { calls: CallDef[] }
export function creatureCatalog(): CreatureInfo[] {
  const list = call<{ creatures: (CreatureDef & Record<string, unknown>)[] }>('catalog', {}).creatures
  return list.map(c => ({
    id: c.id, name: c.name, latin: c.latin, group: c.group, blurb: c.blurb, role: c.role, oversample: c.oversample,
    ...(c.gateTimes ? { gateTimes: c.gateTimes } : {}),
    params: c.params.map(p => ({ key: p.key, label: p.label, min: p.min, max: p.max, default: p.default, unit: p.unit, log: p.log, digits: p.digits, role: p.role })),
    calls: c.calls.map(k => ({ id: k.id, name: k.name, hint: k.hint, keys: k.keys, ...(k.pitchRef !== undefined ? { pitchRef: k.pitchRef } : {}) })),
  }))
}

const CALL_TAIL_SEC = 4.3 // the longest call (the seal's trill, 3.9 s) and its release
const CREATURE_TAIL_SEC = 0.8 // the held voice dying away

/** The creature's own engine, played as the site's keys play it. A call this creature does not have plays its notes as the held voice. */
function renderCreature(job: CreatureJob): { samples: Float32Array<ArrayBuffer>; message?: string } {
  const v = instance()
  const h = v.engine_new(VOICE_RATE)
  try {
    // the saved controls go in with the creature, as the site's worklet sends them (unknown keys are ignored by the engine)
    const json = new TextEncoder().encode(JSON.stringify({ id: job.creature, params: job.params }))
    const p = v.chimera_alloc(json.length)
    new Uint8Array(v.memory.buffer, p, json.length).set(json)
    const status = v.engine_set_creature(h, p, json.length)
    v.chimera_free(p, json.length)
    const info = JSON.parse(new TextDecoder().decode(new Uint8Array(v.memory.buffer, v.chimera_result_ptr(), v.chimera_result_len()))) as { error?: string; params: string[]; calls: string[] }
    if (status !== 0) throw new Error(info.error ?? `no creature ${job.creature}`)
    const callIndex = job.call === undefined ? -1 : info.calls.indexOf(job.call)
    let message: string | undefined
    if (job.call !== undefined && callIndex < 0) {
      const name = creatureCatalog().find(c => c.id === job.creature)?.name ?? job.creature
      message = `\u201c${job.call}\u201d is not one of the ${name}'s calls. Its notes play the held voice.`
    }
    const pitchIdx = info.params.indexOf('pitch')
    v.engine_set_gate(h, 0)
    const edits = callIndex >= 0
      ? job.starts.map(s => ({ t: s.t, run: () => void v.engine_play_call(h, callIndex, s.hz, NaN) }))
      : job.held.map(e => ({ t: e.t, run: () => { if (e.hz !== undefined && pitchIdx >= 0) v.engine_creature_param(h, pitchIdx, e.hz); v.engine_set_gate(h, e.gate) } }))
    if (!edits.length) return { samples: new Float32Array(0), ...(message ? { message } : {}) }
    const end = edits[edits.length - 1].t + (callIndex >= 0 ? CALL_TAIL_SEC : CREATURE_TAIL_SEC)
    const samples = renderWith(v, h, Math.ceil(end * VOICE_RATE), edits.map(e => e.t), i => edits[i].run())
    return { samples, ...(message ? { message } : {}) }
  } catch (e) {
    voice = null
    throw e
  } finally {
    if (voice) v.engine_free(h)
  }
}
