import { call, chimeraModule, initChimera } from '../../vendor/chimera/chimera'
import type { Gesture, Syllable } from '../../vendor/chimera/types'
import workletUrl from './live-worklet.ts?worker&url'
import type { VoicePatch } from '../project'
import { lyricSlots, lyricTexts, mayDifferUnderRules2, type SlotSource } from './lyrics'
import { assignSyllables, bodyMix, lyricNoteCount } from './plan'
import { fastEnough, shiftGestures, SyllableCursor } from './live-logic'
import { liveBenchmark, syllablesForWords } from './renderer'
import { setLiveBenchmarkMs, setLiveVoiceSlow, setVoiceStatus, voiceStatus } from './voice-clips'

export class LiveSinging {
  private readonly cursor = new SyllableCursor()
  private ready: Promise<AudioWorkletNode | null> | null = null
  private node: AudioWorkletNode | null = null
  private readonly words = new Map<string, { text: string; rules: 1 | 2; value?: Syllable[]; pending: Promise<Syllable[]> }>()
  private la: Syllable[] | null = null
  private laPending: Promise<Syllable[]> | null = null
  private serial = 0
  private activePitch: number | null = null
  constructor(private ctx: AudioContext, private input: AudioNode) {}

  private prepare(): Promise<AudioWorkletNode | null> {
    return this.ready ??= (async () => {
      const loading = { state: 'loading' as const, message: 'Loading the singing voice…' }
      setVoiceStatus(loading)
      try {
        const elapsed = await liveBenchmark()
        setLiveBenchmarkMs(elapsed)
        if (!fastEnough(elapsed)) setLiveVoiceSlow()
        await Promise.all([initChimera(), this.ctx.audioWorklet.addModule(workletUrl)])
        const node = new AudioWorkletNode(this.ctx, 'live-voice', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { module: chimeraModule() } })
        node.connect(this.input)
        this.node = node
        return node
      } finally {
        if (voiceStatus() === loading) setVoiceStatus({ state: 'ready', message: '' })
      }
    })()
  }

  refreshWords(key: string, text: string, rules: 1 | 2 = 1): Promise<Syllable[]> {
    const current = this.words.get(key)
    if (current?.text === text && current.rules === rules) return current.pending
    const entry: { text: string; rules: 1 | 2; value?: Syllable[]; pending: Promise<Syllable[]> } = {
      text, rules,
      pending: (rules === 2 && mayDifferUnderRules2(text) ? (async () => {
        const texts = lyricTexts(text)
        const results = await Promise.all(texts.map(syllablesForWords))
        const lookup = new Map(texts.map((t, i) => [t, results[i]]))
        const slots = lyricSlots(text, t => lookup.get(t) ?? [], rules)
        const fallback = results.flat()[0]
        return fallback ? assignSyllables([{ notes: lyricNoteCount(text, t => lookup.get(t) ?? [], rules), slots }], fallback)[0].flatMap(n => n.syllables) : []
      })() : syllablesForWords(text)).then(value => { entry.value = value; return value }).catch(error => {
        if (this.words.get(key) === entry) this.words.delete(key)
        throw error
      }),
    }
    this.words.set(key, entry)
    return entry.pending
  }

  /** From the start: the next live key sings this clip's first syllable. */
  seekStart(key: string, words: string, rules: 1 | 2): void {
    this.cursor.seek(key + '\0' + rules + '\0' + words, 0)
  }

  seekWord(key: string, words: string, rules: 1 | 2, source: { clipId: string; src: SlotSource } | null | undefined, label: string): void {
    const entry = this.words.get(key)
    if (source?.clipId !== key || source.src.kind !== 'syllable' || entry?.text !== words || entry.rules !== rules || !entry.value || label.startsWith('~')) return
    let word = 0, index = 0
    for (let i = 0; i < entry.value.length; i++) {
      const syllable = entry.value[i]
      if (syllable.melisma) continue
      if (word === source.src.word && index === source.src.index) {
        if (syllable.text === label.split(/\s+/)[0]) this.cursor.seek(key + '\0' + rules + '\0' + words, i)
        return
      }
      if (syllable.wordEnd) { word++; index = 0 } else index++
    }
  }

  on(pitch: number, key: string, words: string, voice: VoicePatch): void | Promise<void> {
    const serial = ++this.serial
    this.activePitch = pitch
    const entry = this.words.get(key)
    if (this.node && entry?.text === words && entry.rules === (voice.lyricRules ?? 1) && entry.value && this.la) {
      this.postOn(this.node, pitch, key, words, voice, entry.value, this.la)
      return
    }
    const la = this.laPending ??= syllablesForWords('la').then(value => { this.la = value; return value }).catch(error => {
      this.laPending = null
      throw error
    })
    return Promise.all([this.prepare(), this.refreshWords(key, words, voice.lyricRules ?? 1), la]).then(([node, syllables, fallback]) => {
      if (node && serial === this.serial) this.postOn(node, pitch, key, words, voice, syllables, fallback)
    }).catch(e => { console.error('Live singing could not start', e) })
  }

  private postOn(node: AudioWorkletNode, pitch: number, key: string, words: string, voice: VoicePatch, syllables: Syllable[], la: Syllable[]): void {
    const syl = this.cursor.next(key + '\0' + (voice.lyricRules ?? 1) + '\0' + words, syllables, la[0])
    const body = bodyMix(voice)
    const plan = call<{ gestures: Gesture[] }>('planSong', { notes: [{ midi: pitch, beats: 30, syl }], options: { body, bpm: 60, t0: 0, vibrato: voice.vibrato } })
    node.port.postMessage({ type: 'on', pitch, ...body, breathiness: voice.breathiness, vibratoRate: voice.vibratoRate, epilarynx: voice.epilarynx, brightness: voice.brightness, gestures: shiftGestures(plan.gestures, 0) })
  }
  off(pitch: number): void {
    if (this.activePitch !== pitch) return
    this.activePitch = null
    ++this.serial
    if (this.node) this.node.port.postMessage({ type: 'off' })
    else void this.ready?.then(node => node?.port.postMessage({ type: 'off' }))
  }
}
