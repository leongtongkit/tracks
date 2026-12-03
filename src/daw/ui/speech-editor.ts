import { engineLoadLine } from './engine-load'
import { t } from '../../i18n/i18n'
// A speech clip's panel, as CHIMERA's Speak has it (SpeakPanel.tsx at 9ce7771): Say, the examples,
// Rate, the language or Text is IPA, the words (Cmd/Ctrl+Enter says them), the transcription, the
// notice naming IPA symbols the voice leaves out, and the lines the notes say, with From the start.
// Loaded only when a speech clip is opened.

import type { DawApp } from '../daw-app'
import { featureUse } from '../analytics'
import { bodyMix, engineState } from '../voice/plan'
import { padPlanOf, speechPreview, type SpeechAsk, type SpeechPlan, type SpeechReply } from '../voice/renderer'
import { EXAMPLES, skippedLines, textForLang, type SpeechLang } from '../voice/speech'
import { SPEECH_RATE, type VoiceLang } from '../project'
import { buildSpeechScore } from './speech-score'
import './voice-speech.css'

const replies = new Map<string, Promise<SpeechReply>>()
// kept while the panel is rebuilt (every edit redraws the clip tab)
let speaking: { clipId: string; until: number; start: number; plan: SpeechPlan } | null = null
let speechRequest = 0
let currentScore: { clipId: string; score: ReturnType<typeof buildSpeechScore> } | null = null
let refocus: { clipId: string; start: number; end: number } | null = null
let draft: { clipId: string; base: string; text: string } | null = null

function askFor(app: DawApp, trackId: string, clipId: string): SpeechAsk | null {
  const voice = app.track(trackId)?.voice
  const speech = app.clip({ trackId, clipId })?.speech
  if (!voice || !speech) return null
  return { text: speech.text, ...(speech.lang ? { lang: speech.lang } : {}), ...(speech.ipa ? { ipa: true as const } : {}), ...bodyMix(voice), rate: speech.rate, f0: engineState(voice).f0, from: speech.from ?? 0 }
}

/** The plan for these words and this voice, asked of the voice worker once. */
function preview(ask: SpeechAsk): Promise<SpeechReply> {
  const key = JSON.stringify(ask)
  let reply = replies.get(key)
  if (!reply) {
    reply = speechPreview(ask)
    reply.catch(() => replies.delete(key))
    replies.set(key, reply)
    if (replies.size > 32) replies.delete(replies.keys().next().value!)
  }
  return reply
}

/** A plain line instead of silence: no words, or words the voice cannot read. */
const nothingToSay = (text: string, ipa = false): string => !text.trim()
  ? (ipa ? t('Nothing to say yet. Type IPA, for example ˈhɛloʊ') : t('Nothing to say yet. Type a sentence or pick an example.'))
  : ipa ? t('Nothing to say: the voice has no sound for these symbols.') : t('The voice cannot read these words. Type them in English, Turkish or Finnish.')

export function buildSpeechEditor(app: DawApp, trackId: string, clipId: string): Element[] {
  const clip = app.clip({ trackId, clipId })
  const speech = clip?.speech
  if (!clip || !speech) return []
  const lang: SpeechLang = speech.lang ?? 'en'
  const ipa = speech.ipa === true

  const say = document.createElement('button')
  say.type = 'button'; say.className = 'seg-btn voice-say'; say.dataset.track = 'voice.speech_say'
  const showSay = (): void => {
    const on = speaking?.clipId === clipId && performance.now() < speaking.until
    say.textContent = on ? t('Stop') : t('Say')
    say.setAttribute('aria-pressed', String(on))
    say.classList.toggle('seg-on', on)
  }
  showSay()

  const examples = document.createElement('select')
  examples.dataset.track = 'voice.speech_example'
  examples.setAttribute('aria-label', t('Examples'))
  const head = document.createElement('option')
  head.value = ''; head.textContent = t('Examples'); head.disabled = true; head.selected = true
  examples.append(head, ...EXAMPLES[lang].map(line => { const o = document.createElement('option'); o.value = o.textContent = line; return o }))
  // an example is words, so the box stops reading IPA (as the site's)
  examples.addEventListener('change', () => { if (examples.value) app.setClipSpeech(trackId, clipId, { text: examples.value, from: 0, ipa: undefined }, false) })

  const rate = document.createElement('label')
  rate.className = 'voice-slider voice-rate'
  const rateName = document.createElement('span')
  rateName.textContent = t('Rate')
  const rateInput = document.createElement('input')
  // the site's travel: 0 to 1000 steps from 0.5× to 1.8×
  const [slow, fast] = SPEECH_RATE
  const rateAt = (): number => slow + (Number(rateInput.value) / 1000) * (fast - slow)
  rateInput.type = 'range'; rateInput.dataset.track = 'voice.speech_rate'
  rateInput.min = '0'; rateInput.max = '1000'; rateInput.step = '1'
  rateInput.value = String(Math.round(Math.min(1, Math.max(0, (speech.rate - slow) / (fast - slow))) * 1000))
  rateInput.setAttribute('aria-label', t('Rate'))
  const rateOut = document.createElement('output')
  const showRate = (rate: number): void => { rateOut.textContent = `${rate.toFixed(2)}×`; rateInput.setAttribute('aria-valuetext', rateOut.textContent) }
  showRate(speech.rate)
  rateInput.addEventListener('input', () => showRate(rateAt()))
  rateInput.addEventListener('change', () => app.setClipSpeech(trackId, clipId, { rate: rateAt() }))
  rate.append(rateName, rateInput, rateOut)

  const text = document.createElement('textarea')
  const langs = document.createElement('div')
  langs.className = 'voice-speech-langs'
  langs.setAttribute('role', 'group')
  langs.setAttribute('aria-label', t('Language'))
  for (const [id, label, name] of [['en', 'EN', t('English')], ['tr', 'TR', t('Turkish')], ['fi', 'FI', t('Finnish')]] as const) {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'seg-btn'; b.dataset.track = `voice.speech_lang_${id}`; b.textContent = label
    b.title = name; b.setAttribute('aria-label', name)
    // reading IPA, no language is in use: picking one reads words again (the site's)
    b.setAttribute('aria-pressed', String(!ipa && id === lang)); b.classList.toggle('seg-on', !ipa && id === lang)
    b.addEventListener('click', () => {
      if (id === lang && !ipa) return
      // an example in the old language gives way to the new one's first, as on the site
      const words = textForLang(text.value, lang, id)
      app.setClipSpeech(trackId, clipId, { lang: id === 'en' ? undefined : (id as VoiceLang), ipa: undefined, ...(words !== speech.text ? { text: words, from: 0 } : {}) }, false)
    })
    langs.append(b)
  }
  const ipaButton = document.createElement('button')
  ipaButton.type = 'button'; ipaButton.className = 'seg-btn voice-speech-ipa'; ipaButton.dataset.track = 'voice.speech_ipa'
  ipaButton.textContent = t('Text is IPA')
  ipaButton.title = t('Read the text as IPA symbols, as written')
  ipaButton.setAttribute('aria-pressed', String(ipa)); ipaButton.classList.toggle('seg-on', ipa)
  ipaButton.addEventListener('click', () => {
    commit()
    app.setClipSpeech(trackId, clipId, { ipa: ipa ? undefined : true }, false)
  })

  text.className = 'voice-speech-text'
  text.dataset.track = 'voice.speech_text'
  text.rows = 2
  text.maxLength = 500
  // words typed but not kept yet survive a redraw (one can land between typing and Say)
  text.value = draft?.clipId === clipId && draft.base === speech.text ? draft.text : speech.text
  text.addEventListener('input', () => { draft = { clipId, base: speech.text, text: text.value } })
  if (!ipa) text.lang = lang
  text.spellcheck = !ipa
  text.placeholder = ipa ? t('Type IPA, for example ˈhɛloʊ') : t('Type something for the voice to say')
  text.setAttribute('aria-label', ipa ? t('IPA to speak') : t('Text to speak'))
  const commit = (): void => {
    draft = null
    const now = app.clip({ trackId, clipId })?.speech
    if (now && text.value !== now.text) app.setClipSpeech(trackId, clipId, { text: text.value, from: 0 }, false)
  }
  text.addEventListener('change', commit)
  // typing carries on across the redraw an edit causes
  let pendingFocus: { start: number; end: number } | null = null
  if (refocus?.clipId === clipId) {
    pendingFocus = { start: refocus.start, end: refocus.end }
    refocus = null
    requestAnimationFrame(() => {
      if (!pendingFocus || !text.isConnected) return
      text.focus({ preventScroll: true })
      text.setSelectionRange(pendingFocus.start, pendingFocus.end)
      pendingFocus = null
    })
  }
  const keepFocus = (): void => {
    if (pendingFocus) refocus = { clipId, ...pendingFocus }
    else if (document.activeElement === text) refocus = { clipId, start: text.selectionStart, end: text.selectionEnd }
  }
  text.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      refocus = { clipId, start: text.selectionStart, end: text.selectionEnd }
      commit()
      void speak('key')
    }
  })

  const read = document.createElement('p')
  read.className = 'voice-speech-read'
  read.setAttribute('aria-live', 'polite')
  const score = buildSpeechScore()
  currentScore = { clipId, score }
  // reading IPA: the symbols in the box the voice will not say, a line per kind (the site's notice)
  const skipped = document.createElement('div')
  skipped.className = 'voice-speech-skipped'
  skipped.setAttribute('aria-live', 'polite')
  skipped.hidden = true
  const lines = document.createElement('div')
  lines.className = 'voice-speech-lines'
  lines.setAttribute('role', 'group')
  lines.setAttribute('aria-label', t('Lines. Each note says the marked one; choose another to start there.'))
  const hint = document.createElement('p')
  hint.className = 'voice-hint voice-speech-hint'
  hint.textContent = clip.notes.length
    ? t('Each note says the next line. C4 says it at the voice’s own pitch; other notes move it up or down.')
    : t('Says the words where the clip starts. Draw notes to say one line per note, at each note’s pitch.')

  const show = (reply: SpeechReply | null, failed = false): void => {
    if (!read.isConnected && reply) return
    const active = speaking?.clipId === clipId && performance.now() < speaking.until ? speaking : null
    score.draw(active?.plan ?? reply?.plan ?? null)
    if (active) score.play(active.start)
    const words = app.clip({ trackId, clipId })?.speech
    read.classList.toggle('voice-transcription', Boolean(reply?.transcription))
    read.textContent = failed ? t('Could not read the words. Please try again.') : reply ? (reply.transcription ? `/${reply.transcription}/` : nothingToSay(words?.text ?? '', words?.ipa)) : ''
    const what = { unknown: t('Not said'), noSound: t('No sound yet'), ignoredMarks: t('Mark ignored') }
    const notice = reply?.skipped ? skippedLines(reply.skipped) : []
    skipped.replaceChildren(...notice.map(l => {
      const line = document.createElement('p')
      const symbols = document.createElement('span')
      symbols.className = 'voice-speech-skipped-sym'
      symbols.textContent = l.symbols.join(' ')
      line.append(`${what[l.what]}: `, symbols)
      return line
    }))
    skipped.hidden = !notice.length
    const from = Math.min(words?.from ?? 0, Math.max(0, (reply?.lines.length ?? 1) - 1))
    lines.replaceChildren()
    for (const [i, line] of (reply?.lines ?? []).entries()) {
      const b = document.createElement('button')
      b.type = 'button'; b.className = 'voice-speech-line'; b.dataset.track = 'voice.speech_line'; b.textContent = line
      b.title = t('Say from “{line}”', { line })
      b.classList.toggle('next', i === from)
      if (i === from) b.setAttribute('aria-current', 'step')
      b.addEventListener('click', () => app.seekSpeechLine(trackId, clipId, i))
      lines.append(b)
    }
    if (reply && !reply.lines.length) {
      const none = document.createElement('span')
      none.className = 'voice-hint'
      none.textContent = t('No words: the notes say nothing.')
      lines.append(none)
    }
    const fromStart = document.createElement('button')
    fromStart.type = 'button'; fromStart.className = 'seg-btn voice-from-start'; fromStart.dataset.track = 'voice.speech_from_start'
    fromStart.textContent = t('From the start'); fromStart.disabled = from === 0
    fromStart.addEventListener('click', () => app.seekSpeechLine(trackId, clipId, 0))
    lines.append(fromStart)
    // a clip with no notes covers what it says
    if (reply?.plan && words && !app.clip({ trackId, clipId })?.notes.length) {
      keepFocus()
      if (!app.fitSpeechClip(trackId, clipId, reply.plan.end + 0.4)) refocus = null
    }
  }
  const ask = askFor(app, trackId, clipId)
  if (ask) preview(ask).then(show, () => show(null, true))

  async function speak(method: 'click' | 'key'): Promise<void> {
    const request = ++speechRequest
    const a = askFor(app, trackId, clipId)
    if (!a) return
    // the edit just kept may have redrawn the panel: write into the one on the page
    const tell = (message: string): void => { (document.querySelector('.voice-speech-read') ?? read).textContent = message }
    if (!a.text.trim()) { tell(nothingToSay('', a.ipa)); featureUse('speech', 'empty', method); return }
    let reply: SpeechReply
    try { reply = await preview(a) } catch { tell(t('Could not read the words. Please try again.')); return }
    if (request !== speechRequest) return
    if (!reply.plan) { tell(nothingToSay(a.text, a.ipa)); featureUse('speech', 'unreadable', method); return }
    const live = await app.liveVoiceFor(trackId)
    const voice = app.track(trackId)?.voice
    if (!live || !voice || request !== speechRequest) return
    await live.sayPlan(reply.plan, voice)
    if (request !== speechRequest) return
    const start = performance.now()
    speaking = { clipId, start, until: start + reply.plan.end * 1000 + 300, plan: reply.plan }
    if (currentScore?.clipId === clipId && currentScore.score.el.isConnected) {
      currentScore.score.draw(reply.plan)
      currentScore.score.play(start)
    }
    featureUse('speech', 'say', method)
    redrawSay()
    setTimeout(redrawSay, reply.plan.end * 1000 + 350)
  }
  const redrawSay = (): void => {
    const current = document.querySelector<HTMLButtonElement>('.voice-speech .voice-say')
    if (current) current.dispatchEvent(new Event('voice-say-state'))
  }
  say.addEventListener('voice-say-state', showSay)
  say.addEventListener('pointerdown', e => e.preventDefault()) // keeps the words box focused, so its edit is kept first
  say.addEventListener('click', () => {
    if (speaking?.clipId === clipId && performance.now() < speaking.until) {
      ++speechRequest
      speaking = null
      if (currentScore?.clipId === clipId) currentScore.score.play(null)
      void app.liveVoiceFor(trackId).then(live => live?.stopSpeech())
      featureUse('speech', 'stop', 'click')
      showSay()
      return
    }
    commit()
    void speak('click')
  })

  const chart = document.createElement('div')
  chart.className = 'consonant-host'
  void import('./consonant-chart').then(({ buildConsonantChart }) => {
    chart.append(buildConsonantChart({
      sounding: () => {
        if (!speaking || speaking.clipId !== clipId) return null
        const now = (performance.now() - speaking.start) / 1000
        const segments = speaking.plan.segments as { ipa: string; t0: number; t1: number }[]
        return segments.find(segment => segment.t0 <= now && now < segment.t1)?.ipa ?? null
      },
      onPad: (consonant, vowel) => {
        const request = ++speechRequest
        void (async () => {
          const voice = app.track(trackId)?.voice
          const speech = app.clip({ trackId, clipId })?.speech
          if (!voice || !speech) return
          const plan = await padPlanOf(consonant, vowel, { ...bodyMix(voice), rate: speech.rate, f0: engineState(voice).f0 })
          if (request !== speechRequest) return
          const live = await app.liveVoiceFor(trackId)
          const currentVoice = app.track(trackId)?.voice
          if (!live || !currentVoice || request !== speechRequest) return
          await live.sayPlan(plan, currentVoice)
          if (request !== speechRequest) return
          const start = performance.now()
          speaking = { clipId, start, until: start + plan.end * 1000 + 300, plan }
          if (currentScore?.clipId === clipId && currentScore.score.el.isConnected) {
            currentScore.score.draw(plan)
            currentScore.score.play(start)
          }
          featureUse('speech', 'say', 'pad')
          redrawSay()
          setTimeout(redrawSay, plan.end * 1000 + 350)
        })().catch(() => { read.textContent = t('Could not read the words. Please try again.') })
      },
    }))
  })

  const controls = document.createElement('div')
  controls.className = 'voice-speech-controls'
  controls.append(say, examples, rate, langs, ipaButton, hint, engineLoadLine())
  return [controls, text, skipped, read, score.el, chart, lines]
}
