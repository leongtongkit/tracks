import { t } from '../../i18n/i18n'
// Every control the CHIMERA site has on its Play page (VoiceControls.tsx at 9ce7771), in pages:
// Voice, Tone, Pitch, Mouth, Tongue, Throat. Each one drives the same engine value with the same range
// and the same 0 to 1000 travel (Pitch and Glide on a log scale), shown the same way. Above them, the
// site's Breathe and Whisper; the Vowels and Head pages load their views when opened. Loaded
// only when "More voice controls" is opened.

import type { DawApp } from '../daw-app'
import type { VoicePatch } from '../project'
import { bodyMix } from '../voice/plan'
import type { PlayArticKey, PlaySourceKey } from '../voice/controls'
import { voiceState } from '../voice/voice-state'

import './voice-speech.css'

let vowelMap: typeof import('./vowel-map') | null = null
let headCutaway: typeof import('./head-cutaway') | null = null

type Shown = { value: string; unit: string }
type Field = { source: PlaySourceKey } | { artic: PlayArticKey } | { voice: 'brightness' | 'breathiness' | 'epilarynx' } | { rounding: true }
interface Control { id: string; label: string; field: Field; min: number; max: number; log?: boolean; format: (v: number) => Shown }

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const noteName = (hz: number): string => { const m = Math.round(69 + 12 * Math.log2(hz / 440)); return `${NOTES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}` }
const pct = (v: number): Shown => ({ value: String(Math.round(v * 100)), unit: '%' })
const cm = (v: number): Shown => ({ value: v.toFixed(1), unit: 'cm' })
const signedCm = (v: number): Shown => ({ value: `${v >= 0 ? '+' : ''}${v.toFixed(1)}`, unit: 'cm' })

function pages(): { id: string; name: string; controls: Control[] }[] {
  return [
    { id: 'voice', name: t('Voice'), controls: [
      { id: 'pitch', label: t('Pitch'), field: { source: 'f0' }, min: 40, max: 1100, log: true, format: v => ({ value: v.toFixed(0), unit: `Hz ${noteName(v)}` }) },
      { id: 'breath', label: t('Breath'), field: { source: 'pressure' }, min: 2, max: 22, format: v => ({ value: v.toFixed(1), unit: 'cmH₂O' }) },
      { id: 'pressed', label: t('Pressed'), field: { source: 'tension' }, min: 0, max: 1, format: pct },
      { id: 'vibrato', label: t('Vibrato'), field: { source: 'vibratoDepth' }, min: 0, max: 120, format: v => ({ value: v.toFixed(0), unit: t('cents') }) },
    ] },
    { id: 'tone', name: t('Tone'), controls: [
      { id: 'bright', label: t('Bright'), field: { voice: 'brightness' }, min: 0, max: 1, format: pct },
      { id: 'breathy', label: t('Breathy'), field: { voice: 'breathiness' }, min: 0, max: 1, format: pct },
      { id: 'rough', label: t('Rough'), field: { source: 'roughness' }, min: 0, max: 1, format: pct },
      { id: 'fry', label: t('Fry'), field: { source: 'fry' }, min: 0, max: 1, format: pct },
    ] },
    { id: 'pitch', name: t('Pitch'), controls: [
      { id: 'glide', label: t('Glide'), field: { source: 'glide' }, min: 0.005, max: 0.6, log: true, format: v => ({ value: (v * 1e3).toFixed(0), unit: 'ms' }) },
    ] },
    { id: 'mouth', name: t('Mouth'), controls: [
      { id: 'rounding', label: t('Rounding'), field: { rounding: true }, min: 0, max: 1, format: pct },
      { id: 'lips_open', label: t('Lips open'), field: { artic: 'lipAp' }, min: -0.3, max: 2.2, format: cm },
      { id: 'protrude', label: t('Protrude'), field: { artic: 'lipProt' }, min: -0.1, max: 1.4, format: cm },
      { id: 'jaw', label: t('Jaw'), field: { artic: 'jaw' }, min: 0, max: 2.4, format: cm },
    ] },
    { id: 'tongue', name: t('Tongue'), controls: [
      { id: 'root', label: t('Root'), field: { artic: 'root' }, min: -0.9, max: 0.9, format: signedCm },
      { id: 'tip_curl', label: t('Tip curl'), field: { artic: 'ttCurl' }, min: 0, max: 1, format: pct },
    ] },
    { id: 'throat', name: t('Throat'), controls: [
      { id: 'soft_palate', label: t('Soft palate'), field: { artic: 'velum' }, min: -0.25, max: 1.2, format: v => (v <= 0 ? { value: t('Shut'), unit: '' } : { value: v.toFixed(2), unit: 'cm²' }) },
      { id: 'larynx', label: t('Larynx'), field: { artic: 'larynx' }, min: -1.5, max: 1.5, format: signedCm },
      { id: 'twang', label: t('Twang'), field: { voice: 'epilarynx' }, min: 0, max: 1, format: pct },
      { id: 'false_folds', label: t('False folds'), field: { artic: 'ventricular' }, min: 0, max: 1, format: pct },
    ] },
    // the vowel map, drawn by vowel-map.ts
    { id: 'vowels', name: t('Vowels'), controls: [] },
    { id: 'head', name: t('Head'), controls: [] },
  ]
}

// the page shown, kept while the panel is rebuilt
let page = 0

/** The site's knob travel: 0 to 1000 steps from min to max, linear or logarithmic. */
export const toValue = (c: { min: number; max: number; log?: boolean }, step: number): number => {
  const x = Math.min(1, Math.max(0, step / 1000))
  return c.log ? Math.exp(Math.log(c.min) + x * (Math.log(c.max) - Math.log(c.min))) : c.min + x * (c.max - c.min)
}
const toStep = (c: Control, v: number): number => Math.round(1000 * Math.min(1, Math.max(0, c.log ? (Math.log(v) - Math.log(c.min)) / (Math.log(c.max) - Math.log(c.min)) : (v - c.min) / (c.max - c.min))))

function current(voice: VoicePatch, f: Field): number {
  const s = voiceState({ ...bodyMix(voice), breathiness: voice.breathiness, vibratoRate: voice.vibratoRate, brightness: voice.brightness, epilarynx: voice.epilarynx, play: voice.play })
  if ('source' in f) return s.source[f.source]
  if ('artic' in f) return s.artic[f.artic]
  if ('voice' in f) return f.voice === 'breathiness' ? s.source.breathiness : f.voice === 'brightness' ? s.source.brightness : s.artic.epilarynx
  return 1 - s.artic.lipWidth
}

/** What one control at `v` changes on the voice. */
function patchFor(voice: VoicePatch, f: Field, v: number): Partial<VoicePatch> {
  if ('voice' in f) return { [f.voice]: v }
  const play = { source: { ...voice.play?.source }, artic: { ...voice.play?.artic } }
  if ('source' in f) play.source[f.source] = v
  else if ('artic' in f) play.artic[f.artic] = v
  else play.artic.lipWidth = 1 - v
  return { play }
}

export function buildVoiceControls(app: DawApp, trackId: string): HTMLElement {
  const root = document.createElement('div')
  root.className = 'voice-controls'
  const all = pages()
  const tabs = document.createElement('div')
  tabs.className = 'voice-control-tabs'
  tabs.setAttribute('role', 'group')
  tabs.setAttribute('aria-label', t('Voice control pages'))
  const row = document.createElement('div')
  row.className = 'voice-control-row'
  row.setAttribute('role', 'group')
  const show = (): void => {
    const voice = app.track(trackId)?.voice
    if (!voice) return
    const p = all[Math.min(page, all.length - 1)]
    tabs.querySelectorAll<HTMLButtonElement>('button').forEach((b, i) => { b.setAttribute('aria-pressed', String(i === page)); b.classList.toggle('seg-on', i === page) })
    row.setAttribute('aria-label', p.name)
    row.classList.toggle('voice-control-map', p.id === 'vowels' || p.id === 'head')
    if (p.id === 'head') {
      if (headCutaway) return row.replaceChildren(headCutaway.buildHeadCutaway(app, trackId))
      row.replaceChildren()
      void import('./head-cutaway').then(m => { headCutaway = m; if (all[page]?.id === 'head' && row.isConnected) row.replaceChildren(m.buildHeadCutaway(app, trackId)) })
      return
    }
    if (p.id !== 'vowels') return row.replaceChildren(...p.controls.map(c => control(app, trackId, voice, c)))
    // once loaded, a redraw mounts the map at once (no blank frame, and the keys keep their focus)
    if (vowelMap) return row.replaceChildren(vowelMap.buildVowelMap(app, trackId))
    row.replaceChildren()
    void import('./vowel-map').then(m => { vowelMap = m; if (all[page]?.id === 'vowels' && row.isConnected) row.replaceChildren(m.buildVowelMap(app, trackId)) })
  }
  all.forEach((p, i) => {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'seg-btn'; b.textContent = p.name; b.dataset.track = `voice.control_page.${p.id}`
    b.addEventListener('click', () => { page = i; show() })
    tabs.append(b)
  })
  show()
  root.append(actions(app, trackId), tabs, row)
  return root
}

/** Breathe (the voice sounds with no key down) and Whisper (Play keys and Breathe go voiceless). */
function actions(app: DawApp, trackId: string): HTMLElement {
  const box = document.createElement('div')
  box.className = 'voice-control-tabs'
  const breathe = document.createElement('button')
  breathe.type = 'button'; breathe.className = 'seg-btn'; breathe.dataset.track = 'voice.breathe'
  breathe.title = t('The voice sounds with no key down; keys still set its pitch')
  let shown = false
  const showBreath = (): void => {
    shown ||= breathe.isConnected
    const on = app.breathing(trackId)
    breathe.textContent = on ? t('Stop breathing') : t('Breathe')
    breathe.setAttribute('aria-pressed', String(on)); breathe.classList.toggle('seg-on', on)
  }
  showBreath()
  const off = app.onBreathChange(() => { if (breathe.isConnected) showBreath(); else if (shown) off() })
  breathe.addEventListener('click', () => { void app.breathe(trackId, !app.breathing(trackId)).finally(showBreath) })
  const whisper = document.createElement('button')
  const whispering = app.track(trackId)?.voice?.whisper === true
  whisper.type = 'button'; whisper.className = 'seg-btn'; whisper.dataset.track = 'voice.whisper'
  whisper.textContent = t('Whisper')
  whisper.title = t('Play keys and Breathe come out whispered (sung and spoken clips stay voiced)')
  whisper.setAttribute('aria-pressed', String(whispering)); whisper.classList.toggle('seg-on', whispering)
  whisper.addEventListener('click', () => {
    app.setVoice(trackId, { whisper: whispering ? undefined : true })
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.voice-controls [data-track="voice.whisper"]')?.focus({ preventScroll: true }))
  })
  box.append(breathe, whisper)
  return box
}

function control(app: DawApp, trackId: string, voice: VoicePatch, c: Control): HTMLElement {
  const label = document.createElement('label')
  label.className = 'voice-control'
  const name = document.createElement('span')
  name.textContent = c.label
  const input = document.createElement('input')
  input.type = 'range'; input.min = '0'; input.max = '1000'; input.step = '1'
  input.dataset.track = `voice.control.${c.id}`
  input.dataset.control = c.id
  const value = current(voice, c.field)
  input.value = String(toStep(c, value))
  const out = document.createElement('output')
  const shown = (v: number): void => {
    const s = c.format(v)
    out.textContent = `${s.value} ${s.unit}`.trim()
    input.setAttribute('aria-valuetext', out.textContent)
  }
  shown(value)
  // while it moves, a key held on a Play or speech clip follows it; letting go keeps it in the song
  input.addEventListener('input', () => {
    const v = toValue(c, Number(input.value))
    shown(v)
    const now = app.track(trackId)?.voice
    if (now) app.previewVoice(trackId, { ...now, ...patchFor(now, c.field, v) })
  })
  input.addEventListener('change', () => {
    const now = app.track(trackId)?.voice
    if (!now) return
    app.setVoice(trackId, patchFor(now, c.field, toValue(c, Number(input.value))))
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`.voice-controls [data-control="${c.id}"]`)?.focus({ preventScroll: true }))
  })
  label.append(name, input, out)
  return label
}
