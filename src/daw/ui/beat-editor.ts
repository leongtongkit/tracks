import { engineLoadLine } from './engine-load'
import { t } from '../../i18n/i18n'
// A beat clip's panel: CHIMERA's Beatbox (BeatboxPanel.tsx at 9ce7771) in the studio's own look. The
// ten pads (keys 1 to 0), the pattern presets, the song's tempo, swing and Mic FX, a 10-row step grid
// paged by bar, and the beat as text. Loaded only when a beat clip is opened.

import type { DawApp } from '../daw-app'
import { frameDue } from '../light-mode'
import { formatBeat, MAX_BEAT_STEPS, MAX_SWING, type BeatStep } from '../voice/beat-format'
import { BEAT_BPM, BEAT_PRESETS, BEAT_SOUNDS, readBeat, resizeSteps, toggleStep } from '../voice/beat'
import './beat-editor.css'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']
const PAGE = 16
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const noteName = (n: number): string => `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`

// kept while the panel is rebuilt (every edit redraws the clip tab)
const pages = new Map<string, number>()
let draft: { clipId: string; text: string; error: string } | null = null
let notice: { clipId: string; text: string } | null = null

function errorText(r: Exclude<ReturnType<typeof readBeat>, { ok: true }>): string {
  if (r.error === 'empty') return t('Type at least one sound or rest.')
  if (r.error === 'note') return t('“{word}”: a hum note goes from 0 to 127.', { word: r.word ?? '' })
  return t('“{word}” is not a beatbox sound. Use B t tss Pf K ^K ! P! kch m, and . for a rest.', { word: r.word ?? '' })
}

function rangeRow(label: string, track: string, min: number, max: number, value: number, fmt: (v: number) => string, commit: (v: number) => void): HTMLElement {
  const row = document.createElement('label')
  row.className = 'voice-slider beat-range'
  const name = document.createElement('span')
  name.textContent = label
  const input = document.createElement('input')
  input.dataset.track = track
  input.type = 'range'
  input.min = String(min)
  input.max = String(max)
  input.step = '1'
  input.value = String(value)
  input.setAttribute('aria-label', label)
  const out = document.createElement('output')
  out.textContent = fmt(value)
  input.addEventListener('input', () => (out.textContent = fmt(Number(input.value))))
  input.addEventListener('change', () => commit(Number(input.value)))
  row.append(name, input, out)
  return row
}

/** The panel's parts, after the clip-kind buttons in the clip bar. */
export function buildBeatEditor(app: DawApp, trackId: string, clipId: string): HTMLElement[] {
  const clip = app.clip({ trackId, clipId })
  const beat = clip?.beat
  if (!clip || !beat) return []
  const steps = beat.steps
  const n = steps.length
  const set = (patch: Parameters<DawApp['setClipBeat']>[2], what: string): void => app.setClipBeat(trackId, clipId, patch, what)

  // ---- the controls row: pattern, tempo, swing, Mic FX, length
  const controls = document.createElement('div')
  controls.className = 'beat-controls'

  const presetLabel = document.createElement('label')
  presetLabel.className = 'beat-preset'
  presetLabel.textContent = t('Pattern') + ' '
  const preset = document.createElement('select')
  preset.dataset.track = 'voice.beat_preset'
  preset.setAttribute('aria-label', t('Pattern'))
  if (!beat.preset) {
    const own = document.createElement('option')
    own.value = ''
    own.textContent = t('Your own')
    own.disabled = true
    preset.append(own)
  }
  for (const p of BEAT_PRESETS) {
    const o = document.createElement('option')
    o.value = p.name
    o.textContent = t(p.name)
    preset.append(o)
  }
  preset.value = beat.preset ?? ''
  preset.addEventListener('change', () => {
    const p = BEAT_PRESETS.find(x => x.name === preset.value)
    const read = p && readBeat(p.text)
    if (!p || !read?.ok) return
    draft = null
    pages.delete(clipId)
    app.loadBeatPreset(trackId, clipId, { name: p.name, bpm: p.bpm, swing: p.swing, steps: read.steps })
  })
  presetLabel.append(preset)

  const tempo = rangeRow(t('Tempo'), 'voice.beat_tempo', BEAT_BPM[0], BEAT_BPM[1], Math.round(app.project.bpm), v => t('{bpm} BPM', { bpm: v }), v => app.setBpm(v))
  tempo.title = t('The song’s tempo: the beat plays in time with every track')
  const swing = rangeRow(t('Swing'), 'voice.beat_swing', 0, MAX_SWING * 100, Math.round(beat.swing * 100), v => `${v}%`, v => set({ swing: v / 100 }, 'swing'))
  swing.title = t('Off-beat sixteenths come later, for a shuffle')

  const mic = document.createElement('button')
  mic.type = 'button'
  mic.className = 'seg-btn beat-mic'
  mic.dataset.track = 'voice.beat_mic'
  mic.textContent = t('Mic FX')
  mic.title = t('A close-mic sound: more low end and punch, as into a microphone')
  mic.setAttribute('aria-pressed', String(beat.mic))
  mic.classList.toggle('seg-on', beat.mic)
  mic.addEventListener('click', () => set({ mic: !beat.mic }, 'mic'))

  const lengthLabel = document.createElement('label')
  lengthLabel.className = 'beat-length'
  lengthLabel.textContent = t('Length') + ' '
  const length = document.createElement('select')
  length.dataset.track = 'voice.beat_length'
  length.setAttribute('aria-label', t('Pattern length'))
  const lengths = new Set([...Array.from({ length: MAX_BEAT_STEPS / PAGE }, (_, i) => (i + 1) * PAGE), n])
  for (const steps of [...lengths].sort((a, b) => a - b)) {
    const o = document.createElement('option')
    o.value = String(steps)
    o.textContent = steps === PAGE ? t('1 bar') : steps % PAGE === 0 ? t('{bars} bars', { bars: steps / PAGE }) : t('{steps} steps', { steps })
    length.append(o)
  }
  length.value = String(n)
  length.addEventListener('change', () => set({ steps: resizeSteps(steps, Number(length.value)) }, 'length'))
  lengthLabel.append(length)

  controls.append(presetLabel, tempo, swing, mic, lengthLabel)

  // ---- the pads
  const pads = document.createElement('div')
  pads.className = 'beat-pads'
  pads.setAttribute('role', 'group')
  pads.setAttribute('aria-label', t('Beatbox pads'))
  BEAT_SOUNDS.forEach((s, i) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'beat-pad'
    b.dataset.track = 'voice.beat_pad'
    b.dataset.sound = s.id
    b.title = `${t(s.name)}: ${t(s.hint)} (${t(s.air)})`
    b.setAttribute('aria-label', t('{name}, key {key}', { name: t(s.name), key: KEYS[i] }))
    const key = document.createElement('span')
    key.className = 'beat-pad-key'
    key.textContent = KEYS[i]
    const name = document.createElement('span')
    name.className = 'beat-pad-name'
    name.textContent = t(s.name)
    const sym = document.createElement('span')
    sym.className = 'beat-pad-sym'
    sym.textContent = s.id
    b.append(key, name, sym)
    b.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      app.beatPad(trackId, s.id)
      flash(b)
    })
    b.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      app.beatPad(trackId, s.id)
      flash(b)
    })
    pads.append(b)
  })
  const keysHint = document.createElement('p')
  keysHint.className = 'voice-hint beat-keys-hint'
  keysHint.textContent = t('Keys 1 to 0 play the pads. The other keys hum the bass; a new hum step takes the last note you played ({note}).', { note: noteName(app.bassNote) })

  // ---- the step grid: one row per sound, a bar of sixteenths at a time
  const pageCount = Math.ceil(n / PAGE)
  let page = Math.min(pages.get(clipId) ?? 0, pageCount - 1)
  const grid = document.createElement('div')
  grid.className = 'sgrid beat-grid'
  const bar = document.createElement('div')
  bar.className = 'sgrid-bar'
  const hint = document.createElement('span')
  hint.className = 'sgrid-hint'
  hint.textContent = t('Click a square to put that sound on the step. Click a name to hear it.')
  bar.append(hint)
  if (pageCount > 1) {
    const label = document.createElement('span')
    label.className = 'sgrid-bar-label'
    label.textContent = t('Bar')
    bar.append(label)
    for (let p = 0; p < pageCount; p++) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'seg-btn'
      b.dataset.track = 'voice.beat_bar'
      b.textContent = String(p + 1)
      b.title = t('Show bar {bar} of this clip', { bar: p + 1 })
      b.setAttribute('aria-label', t('Show bar {bar}', { bar: p + 1 }))
      b.classList.toggle('seg-on', p === page)
      b.addEventListener('click', () => {
        pages.set(clipId, p)
        page = p
        bar.querySelectorAll('.seg-btn').forEach((x, i) => x.classList.toggle('seg-on', i === p))
        paint()
      })
      bar.append(b)
    }
  }
  const scroll = document.createElement('div')
  scroll.className = 'sgrid-scroll'
  const cells: HTMLButtonElement[][] = []
  const table = document.createElement('div')
  table.className = 'sgrid-grid'
  for (const s of BEAT_SOUNDS) {
    const name = document.createElement('button')
    name.type = 'button'
    name.className = 'sgrid-name'
    name.dataset.track = 'voice.beat_audition'
    name.textContent = t(s.name)
    name.title = t('Click to hear {label}', { label: t(s.name) })
    name.addEventListener('click', () => app.beatPad(trackId, s.id))
    table.append(name)
    const row: HTMLButtonElement[] = []
    for (let c = 0; c < PAGE; c++) {
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'seq-cell sgrid-cell beat-cell'
      cell.dataset.track = 'voice.beat_step'
      if (c % 4 === 0) cell.classList.add('seq-beat', 'sgrid-group')
      if (c % 4 === 0 && c > 0) cell.classList.add('sgrid-group-gap')
      cell.addEventListener('click', () => {
        const i = page * PAGE + c
        if (i >= n) return
        const next = toggleStep(steps, i, s.id, app.bassNote)
        if (next[i]) app.beatPad(trackId, s.id)
        set({ steps: next }, 'step')
      })
      table.append(cell)
      row.push(cell)
    }
    cells.push(row)
  }
  const paint = (): void => {
    BEAT_SOUNDS.forEach((s, r) => {
      for (let c = 0; c < PAGE; c++) {
        const i = page * PAGE + c
        const cell = cells[r][c]
        const step: BeatStep | null | undefined = steps[i]
        const on = i < n && step?.id === s.id
        cell.disabled = i >= n
        cell.classList.toggle('sgrid-past', i >= n)
        cell.classList.toggle('seq-on', on)
        cell.setAttribute('aria-pressed', String(on))
        cell.textContent = on && s.id === 'm' ? noteName(step!.note ?? 40) : on && step!.accent ? '>' : ''
        cell.setAttribute('aria-label', t('{label}, bar {bar}, step {step}', { label: t(s.name), bar: page + 1, step: c + 1 }))
      }
    })
  }
  paint()
  scroll.append(table)
  grid.append(bar, scroll)

  // the playhead: the step the song is on, while it plays inside this clip
  let lit = -1
  let lastDraw = -Infinity
  let shown = false
  let waits = 0
  const tick = (): void => {
    if (grid.isConnected) shown = true
    else if (shown || ++waits > 30) return
    const now = performance.now()
    if (frameDue(now, lastDraw, 66)) {
      lastDraw = now
      let col = -1
      const pos = app.transport.positionBeat() - clip.start
      if (app.transport.playing && pos >= 0 && pos < clip.length) {
        const i = Math.floor(pos * 4 + 1e-6) % n
        if (Math.floor(i / PAGE) === page) col = i % PAGE
      }
      if (col !== lit) {
        if (lit >= 0) for (const row of cells) row[lit].classList.remove('sgrid-head')
        if (col >= 0) for (const row of cells) row[col].classList.add('sgrid-head')
        lit = col
      }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  // ---- the beat as text: read on Enter or on leaving the box; a mistake leaves the beat as it was
  const textLabel = document.createElement('label')
  textLabel.className = 'beat-text'
  const textName = document.createElement('span')
  textName.textContent = t('Beat as text')
  const text = document.createElement('textarea')
  text.className = 'beat-text-box'
  text.dataset.track = 'voice.beat_text'
  text.rows = 2
  text.spellcheck = false
  text.setAttribute('aria-label', t('Beat as text'))
  const saved = formatBeat(steps)
  const own = draft?.clipId === clipId ? draft : null
  text.value = own ? own.text : saved
  const status = document.createElement('p')
  status.className = 'beat-text-status'
  status.setAttribute('role', 'status')
  status.textContent = own?.error || (notice?.clipId === clipId ? notice.text : '')
  status.classList.toggle('beat-text-error', !!own?.error)
  notice = null
  const apply = (): void => {
    if (text.value === saved) { draft = null; status.textContent = ''; status.classList.remove('beat-text-error'); return }
    const read = readBeat(text.value)
    if (!read.ok) {
      draft = { clipId, text: text.value, error: errorText(read) }
      status.textContent = draft.error
      status.classList.add('beat-text-error')
      return
    }
    draft = null
    // shown again after the panel redraws for the new beat
    notice = read.cut ? { clipId, text: t('Kept the first {max} steps: a beat is at most {max} steps long.', { max: MAX_BEAT_STEPS }) } : null
    set({ steps: read.steps }, 'text')
  }
  text.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); apply() }
  })
  text.addEventListener('change', apply)
  text.addEventListener('input', () => { if (draft?.clipId === clipId) draft.text = text.value; else draft = { clipId, text: text.value, error: '' } })
  const grammar = document.createElement('p')
  grammar.className = 'voice-hint beat-grammar'
  grammar.textContent = t('One sound or . per step, | between groups, > after a sound to accent it, m:43 to hum a note.')
  textLabel.append(textName, text)

  return [controls, pads, keysHint, engineLoadLine(), grid, textLabel, status, grammar]
}

function flash(b: HTMLElement): void {
  b.classList.remove('beat-pad-hit')
  void b.offsetWidth
  b.classList.add('beat-pad-hit')
}
