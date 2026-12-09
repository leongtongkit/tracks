import type { BodyMix, Gesture, Syllable } from '../../vendor/chimera/types'

/** What a live key sings when there are no words, as on the site (src/ui/singing.ts:39 at 9ce7771): an open "ah". */
export const AH: Syllable = { text: 'ah', onset: [], nucleus: { ipa: 'ɑ', stress: 1 }, coda: [], wordEnd: true, phraseEnd: false }

export class SyllableCursor {
  private index = 0
  private key = ''
  seek(key: string, index: number): void { this.key = key; this.index = Math.max(0, Math.trunc(index)) }
  take(key: string, syllables: Syllable[], fallback: Syllable = AH): { syllables: Syllable[]; index: number } {
    if (key !== this.key) { this.key = key; this.index = 0 }
    const list = syllables.length ? syllables : [fallback]
    const index = this.index++ % list.length
    return { syllables: list, index }
  }
  next(key: string, syllables: Syllable[], fallback: Syllable = AH): Syllable {
    const item = this.take(key, syllables, fallback)
    return item.syllables[item.index]
  }
  peek(key: string, syllables: Syllable[]): Syllable | undefined {
    return syllables.length ? syllables[this.at(key, syllables.length)] : undefined
  }
  /** Which of `length` syllables the next key on `key` sings. */
  at(key: string, length: number): number { return length ? (key === this.key ? this.index : 0) % length : 0 }
}

type VoiceMessage = { type: 'voice'; pitch: number; female: number; child: number; breathiness: number; vibratoRate?: number; epilarynx?: number; brightness?: number }
type Message = VoiceMessage | { type: 'sungVibrato'; cents: number } | { type: 'release'; tag: number } | { type: 'schedule'; gestures: Gesture[]; lead: number } | { type: 'rest' | 'off' }
type Plan = {
  noteOn(syl: Syllable, midi: number, options: { body: BodyMix; vibrato: number; tag: number; legatoFrom?: { syl: Syllable; midi: number } }): Gesture[]
  melisma(midi: number, options: { vibrato: number; tag: number }): Gesture[]
  noteOff(syl: Syllable, midi: number, body: BodyMix): Gesture[]
}

export class LiveLegato {
  private keys: number[] = []
  private nextTag = 2
  private tails: number[] = []
  private exhalesLive = false
  private sounding: { midi: number; syl: Syllable; tag: number; vibrato: number; body: BodyMix; breath: number } | null = null
  constructor(private send: (msg: Message) => void, private plan: Plan, private exhaleLabel: string) {}
  private schedule(gestures: Gesture[]): void { this.send({ type: 'schedule', gestures, lead: 0.006 }) }
  private breathed(gestures: Gesture[], breath: number): Gesture[] {
    for (const g of gestures) if (g.targets.breath !== undefined) g.targets = { ...g.targets, breath: g.targets.breath * breath }
    return gestures
  }
  private glide(midi: number, vibrato: number, voice?: VoiceMessage): void {
    const s = this.sounding!
    this.send({ type: 'release', tag: s.tag + 1 })
    if (voice) this.send(voice)
    this.schedule(this.plan.melisma(midi, { vibrato, tag: s.tag }))
    s.midi = midi; s.vibrato = vibrato
  }
  press(midi: number, velocity: number, syls: Syllable[], index: number, body: BodyMix, vibrato: number, voice: VoiceMessage, fallback: Syllable = syls[0]): void {
    this.keys = this.keys.filter(k => k !== midi).concat(midi)
    const syl = syls[index]
    if (syl.melisma && this.sounding) { this.glide(midi, vibrato, voice); return }
    let parent = fallback
    for (let k = index; k >= 0; k--) if (!syls[k].melisma) { parent = syls[k]; break }
    const chosen = syl.melisma ? { ...parent, onset: [] } : syl
    const tag = this.nextTag; this.nextTag += 2
    if (this.exhalesLive) for (const t of this.tails) this.send({ type: 'release', tag: t + 1 })
    this.exhalesLive = false
    const from = this.sounding
    if (from) { this.send({ type: 'release', tag: from.tag }); this.send({ type: 'release', tag: from.tag + 1 }) }
    const breath = 0.62 + 0.4 * Math.min(1, Math.max(0, velocity / 96)) + 0.12 * Math.max(0, (velocity - 96) / 31)
    const gs = this.breathed(this.plan.noteOn(chosen, midi, { body, vibrato, tag, legatoFrom: from ? { syl: from.syl, midi: from.midi } : undefined }), breath)
    this.send(voice); this.schedule(gs)
    this.sounding = { midi, syl: chosen, tag, vibrato, body, breath }
  }
  /** The worklet built the engine again (the lighter rate) and the new one starts empty: the note still held
   *  sounds on there, from its vowel, at its pitch, vibrato and breath. */
  rebuilt(): void {
    const s = this.sounding
    if (!s) return
    const tag = this.nextTag; this.nextTag += 2
    this.schedule(this.breathed(this.plan.noteOn({ ...s.syl, onset: [] }, s.midi, { body: s.body, vibrato: s.vibrato, tag }), s.breath))
    s.tag = tag
  }
  release(midi: number, nextIsMelisma: boolean, body: BodyMix): void {
    this.keys = this.keys.filter(k => k !== midi)
    const s = this.sounding
    if (!s || s.midi !== midi) return
    if (this.keys.length) { this.glide(this.keys[this.keys.length - 1], s.vibrato); return }
    this.send({ type: 'release', tag: s.tag }); this.send({ type: 'release', tag: s.tag + 1 })
    this.sounding = null
    if (!nextIsMelisma) {
      const gs = this.plan.noteOff(s.syl, midi, body)
      if (gs.length) {
        const tag = this.nextTag; this.nextTag += 2
        this.schedule(gs.map(g => ({ ...g, tag: g.label === this.exhaleLabel ? tag + 1 : tag })))
        this.tails.push(tag); if (this.tails.length > 8) this.tails.shift()
        this.exhalesLive = true
      }
    }
    this.send({ type: 'rest' })
  }
  /** A vibrato change while a note is held reaches that note (and the notes it glides into), not just the next press. */
  setVibrato(cents: number): void {
    const s = this.sounding
    if (!s || s.vibrato === cents) return
    s.vibrato = cents
    this.send({ type: 'sungVibrato', cents })
  }
  stop(): void { this.keys = []; this.sounding = null; this.tails = []; this.exhalesLive = false; this.send({ type: 'off' }) }
}
export const fastEnough = (elapsed: number): boolean => elapsed < 500
export const bestLiveBenchmark = (elapsed: readonly number[]): number => Math.min(...elapsed) * 3

// Whether the live voice keeps up, and when it falls back to the lighter rate: CHIMERA's watchLoad, setOverloaded and
// rebuildLighter (src/audio/AudioEngine.ts:196-238 at 9ce7771), line for line, with the site's numbers.
const LIGHT_RATE = 32000 // a device whose full rate is already this low never goes lighter
const OVERLOADED = 0.9
const KEEPING_UP = 0.6
const AVERAGE_S = 2
const MOST = 1.5
const WARM_UP_MS = 2000
export class LoadWatch {
  private slowLoad = 0
  private loadAt = 0
  private builtAt = 0
  private rebuilding = false
  private triedLighter = false
  private _load = 0
  private _light = false
  private _overloaded = false
  constructor(private _rate: number) {}
  get load(): number { return this._load }
  get light(): boolean { return this._light }
  get overloaded(): boolean { return this._overloaded }
  get rate(): number { return this._rate }
  built(now: number): void { this.builtAt = this.loadAt = now; this.slowLoad = 0 }
  reading(load: number, now: number): 'lighter' | null {
    this._load = load
    const dt = Math.min(0.1, (now - this.loadAt) / 1000)
    this.loadAt = now
    if (now - this.builtAt < WARM_UP_MS || this.rebuilding) return null
    this.slowLoad += ((Math.min(MOST, load) - this.slowLoad) * dt) / AVERAGE_S
    if (this.slowLoad > OVERLOADED && this._rate > LIGHT_RATE && !this.triedLighter) {
      this.rebuilding = this.triedLighter = true
      return 'lighter'
    } else if (this.slowLoad > OVERLOADED) this._overloaded = true
    else if (this.slowLoad < KEEPING_UP) this._overloaded = false
    return null
  }
  rebuilt(rate: number, now: number): void { this.rebuilding = false; this.triedLighter = true; this._light = true; this._rate = rate; this.built(now) }
  rebuildFailed(): void { this.rebuilding = false }
}
