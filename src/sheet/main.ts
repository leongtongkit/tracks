import { t, translateDom } from '../i18n/i18n'
// The sheet music editor (/sheet-music): a YuE2 score as sheet music and as
// ABC text side by side. Clicking a note picks it in both; the note buttons
// and keys change the text through yue-abc.ts so the score keeps YuE2's shape;
// typing re-checks and redraws as you go. Nothing leaves the browser.
import { featureUse, track } from '../daw/analytics'
import { installUiTracking } from '../daw/ui-tracking'
import { coffeeLink } from '../feedback/coffee'
import { watchLeave } from '../feedback/leave'
import type { DrawnSheet } from '../daw/sheet-render'
import { isPhone } from '../mobile-gate'
import { fromFile, isMidi, toFile } from './file'
import { sendScore, takeScore } from './handoff'
import { check, edit, locate, newScore, noteName, unitsOf, type Op, type Score, type Target, type VoiceName } from './yue-abc'

translateDom()
const intro = document.querySelector<HTMLElement>('.se-intro p')!
intro.innerHTML = t("Write sheet music in your browser: click a note to pick it, change it with the buttons or the keys, press Play to hear it, then print it or save it as a PDF. Your score is kept in this browser as you work. It also reads and writes ABC, the text format {yue} uses, and opens MIDI files: their Vocal and Ins parts become the score's two parts.", { yue: intro.querySelector('a')!.outerHTML })
const lyricsHelp = document.querySelectorAll<HTMLElement>('.se-lyrics p')[1]
lyricsHelp.innerHTML = t("Tick {sing}, next to Play, to hear the Vocal part sing them, one syllable per note (the tags aren't sung). Send to studio then brings the Vocal part in as a Singing voice track with these lyrics.", { sing: `<strong>${t('Sing lyrics')}</strong>` })
const keyHelp = document.querySelectorAll<HTMLElement>('.se-help p')[1]
keyHelp.innerHTML = t("The buttons change the text so that every bar stays the right length and the score stays in YuE2's format. Open a score with Open .abc / .mid, or drop an .abc or MIDI file on the page. MIDI notes snap to the nearest sixteenth note, and where notes overlap the top one is kept. The {guide} shows how to use the score you save.", { guide: keyHelp.querySelector('a')!.outerHTML })
installUiTracking()

const STORE = 'tracks.sheet.v1'
const EDITED = 'tracks.sheet.edited'
const EXAMPLE = `X:1
T:
M:4/4
L:1/16
Q:1/4=96
V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
V: Ins clef=treble name="Ins Melody" snm="Inst."
K:C
% verse
V: Vocal
"C"E4G4c4G4|"Am"A4c4e4c4|"F"f4e4d4c4|"G"B4d4"C"c8|
V: Ins
Z4|
`
const MAJOR_ORDER = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb']
const MINOR_ORDER = ['Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm', 'Abm']
const LENGTH_NAMES: Record<number, [string, string]> = {
  32: [t('thirty-second note'), t('thirty-second rest')],
  48: [t('dotted thirty-second note'), t('dotted thirty-second rest')],
  64: [t('sixteenth note'), t('sixteenth rest')],
  96: [t('dotted sixteenth note'), t('dotted sixteenth rest')],
  128: [t('eighth note'), t('eighth rest')],
  192: [t('dotted eighth note'), t('dotted eighth rest')],
  256: [t('quarter note'), t('quarter rest')],
  384: [t('dotted quarter note'), t('dotted quarter rest')],
  512: [t('half note'), t('half rest')],
  768: [t('dotted half note'), t('dotted half rest')],
  1024: [t('whole note'), t('whole rest')],
  1536: [t('dotted whole note'), t('dotted whole rest')],
  2048: [t('double whole note'), t('double whole rest')],
  3072: [t('dotted double whole note'), t('dotted double whole rest')],
}

declare global {
  interface Window { __tracksSheet?: { state: string; peak: number; seconds: number; renders: number; sung?: string[]; scan?: { state: 'idle' | 'loading' | 'reading' | 'done' | 'failed'; kind?: string; notes?: number }; vocal?: [number, number][]; voiceLevels?: () => Promise<number[]> } }
}

const $ = <T extends Element>(sel: string): T => document.querySelector<T>(sel)!
const view = $<HTMLElement>('.se-view')
const paper = $<HTMLElement>('.se-sheet')
const ta = $<HTMLTextAreaElement>('#se-text')
const mirror = $<HTMLElement>('.se-mirror')
const picked = $<HTMLElement>('.se-picked')
const verdict = $<HTMLElement>('.se-verdict')
const problemList = $<HTMLElement>('.se-problems')
const nameEl = $<HTMLElement>('.se-name')
const scanInput = $<HTMLInputElement>('.se-scan-input')
const scanBtn = $<HTMLButtonElement>('[data-act=scan]')
const scanEl = $<HTMLElement>('.se-scan')
const keptEl = $<HTMLElement>('.se-kept')
const fileInput = $<HTMLInputElement>('.se-files input[type=file]')
// the "how was it?" card as a desktop visitor leaves, only once they have edited or played
const leaving = watchLeave('sheet')
const coffee = coffeeLink('sheet', t('Buy the creator a coffee'))
coffee.className = 'se-btn'
document.querySelector('[data-act=feedback]')!.after(coffee)
const playBtn = $<HTMLButtonElement>('[data-act=play]')
const studioBtn = $<HTMLButtonElement>('[data-act=studio]')
const chordInput = $<HTMLInputElement>('.se-chord input')
const lyrics = $<HTMLTextAreaElement>('.se-lyrics textarea')
const singBox = $<HTMLInputElement>('.se-sing input')
const newDialog = $<HTMLDialogElement>('.se-new')
window.__tracksSheet = { state: 'stopped', peak: 0, seconds: 0, renders: 0, scan: { state: 'idle' } }

interface Snap { text: string; sel: Range | null }
interface Range { start: number; end: number }
let text = ''
let name = 'score.abc'
let score: Score = check('')
let sel: Range | null = null
const undos: Snap[] = []
let redos: Snap[] = []
let typedAt = 0
let drawn: DrawnSheet | null = null
let draws = 0
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let storeTimer: ReturnType<typeof setTimeout> | undefined
let editTimer: ReturnType<typeof setTimeout> | undefined
let noteTimer: ReturnType<typeof setTimeout> | undefined

// ---- the score, its check, and the two views ----------------------------

/** Replace the whole score (a button edit, a new or opened score), keeping the old one in Undo. */
function commit(next: string, nextSel: Range | null, kind: 'edit' | 'load'): void {
  if (next !== text) { undos.push({ text, sel }); redos = [] }
  typedAt = 0
  text = next
  sel = nextSel
  if (ta.value !== text) ta.value = text
  if (kind === 'edit') edited()
  refresh(true)
}

function refresh(scrollText = false): void {
  clearTimeout(refreshTimer)
  stopPlaying()
  score = check(text)
  if (sel && (sel.end > text.length || !locate(score, sel.start, sel.end))) sel = null
  if (document.activeElement === ta) followCaret()
  showCheck()
  showMirror()
  if (scrollText) revealInText()
  showPicked()
  void draw()
  remember()
}

async function draw(): Promise<void> {
  const mine = ++draws
  const { drawSheet } = await import('../daw/sheet-render')
  if (mine !== draws) return
  drawn?.destroy()
  drawn = null
  try {
    drawn = drawSheet(paper, text, score.bpm || 120, playBeat, { onClick: pickAt, selectionColor: '#ff4d00' })
    if (sel) { drawn.select(sel.start, sel.end); revealInSheet() }
    window.__tracksSheet!.renders++
  } catch {
    paper.innerHTML = `<p class="se-view-empty">${t('Nothing to draw yet. Fix the text, or start a new score.')}</p>`
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
}

/** the text again, under the textarea: the picked note in orange, problems underlined */
function showMirror(): void {
  if (score.text !== text) { mirror.innerHTML = escapeHtml(text) + '\n '; return }
  const bad = score.problems.filter(p => p.end > p.start)
  const cuts = new Set([0, text.length])
  if (sel) { cuts.add(sel.start); cuts.add(sel.end) }
  for (const p of bad) { cuts.add(Math.min(p.start, text.length)); cuts.add(Math.min(p.end, text.length)) }
  const points = [...cuts].sort((a, b) => a - b)
  let html = ''
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k], b = points[k + 1]
    let part = escapeHtml(text.slice(a, b))
    if (sel && a >= sel.start && b <= sel.end) part = `<mark>${part}</mark>`
    if (bad.some(p => a >= p.start && b <= p.end)) part = `<span class="se-bad">${part}</span>`
    html += part
  }
  mirror.innerHTML = html + '\n '
  syncScroll()
}
function syncScroll(): void { mirror.scrollTop = ta.scrollTop; mirror.scrollLeft = ta.scrollLeft }

/** scroll the text so the picked note shows */
function revealInText(): void {
  const mark = mirror.querySelector<HTMLElement>('mark')
  if (!mark) return
  const pad = 24
  if (mark.offsetTop < ta.scrollTop + pad || mark.offsetTop > ta.scrollTop + ta.clientHeight - pad * 2) ta.scrollTop = Math.max(0, mark.offsetTop - ta.clientHeight / 3)
  if (mark.offsetLeft < ta.scrollLeft + pad || mark.offsetLeft > ta.scrollLeft + ta.clientWidth - pad * 3) ta.scrollLeft = Math.max(0, mark.offsetLeft - ta.clientWidth / 3)
  syncScroll()
}

function showCheck(): void {
  const n = score.problems.length
  const bars = score.bars.Vocal.length
  const notes = score.notes.Vocal.length + score.notes.Ins.length
  verdict.className = 'se-verdict ' + (n ? 'se-warn' : 'se-ok')
  verdict.textContent = n
    ? n === 1 ? t("1 problem. YuE2 won't take this score until it's fixed. You can still save it.") : t("{n} problems. YuE2 won't take this score until they're fixed. You can still save it.", { n })
    : bars === 1 && notes === 1 && score.chords.length === 1 ? t('YuE2 can read this score: {bars} bar, {notes} note, {chords} chord symbol.', { bars, notes, chords: score.chords.length }) :
      bars === 1 && notes === 1 && score.chords.length !== 1 ? t('YuE2 can read this score: {bars} bar, {notes} note, {chords} chord symbols.', { bars, notes, chords: score.chords.length }) :
      bars === 1 && notes !== 1 && score.chords.length === 1 ? t('YuE2 can read this score: {bars} bar, {notes} notes, {chords} chord symbol.', { bars, notes, chords: score.chords.length }) :
      bars === 1 && notes !== 1 && score.chords.length !== 1 ? t('YuE2 can read this score: {bars} bar, {notes} notes, {chords} chord symbols.', { bars, notes, chords: score.chords.length }) :
      bars !== 1 && notes === 1 && score.chords.length === 1 ? t('YuE2 can read this score: {bars} bars, {notes} note, {chords} chord symbol.', { bars, notes, chords: score.chords.length }) :
      bars !== 1 && notes === 1 && score.chords.length !== 1 ? t('YuE2 can read this score: {bars} bars, {notes} note, {chords} chord symbols.', { bars, notes, chords: score.chords.length }) :
      bars !== 1 && notes !== 1 && score.chords.length === 1 ? t('YuE2 can read this score: {bars} bars, {notes} notes, {chords} chord symbol.', { bars, notes, chords: score.chords.length })
      : t('YuE2 can read this score: {bars} bars, {notes} notes, {chords} chord symbols.', { bars, notes, chords: score.chords.length })
  problemList.textContent = ''
  for (const p of score.problems.slice(0, 50)) {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.dataset.track = 'sheet.show_problem'
    b.type = 'button'
    b.textContent = p.message
    b.addEventListener('click', () => { ta.focus(); ta.setSelectionRange(p.start, p.end); sel = { start: p.start, end: p.end }; showMirror(); revealInText() })
    li.append(b)
    problemList.append(li)
  }
  const key = score.key.endsWith('m') ? t('{key} minor', { key: score.key.slice(0, -1) }) : t('{key} major', { key: score.key })
  nameEl.textContent = score.bpm ? `${name} · ${key} · ${score.meter[0]}/${score.meter[1]} · ${score.bpm} BPM` : name
}

function lengthName(ticks: number, rest: boolean): string {
  const base = LENGTH_NAMES[ticks]
  return base ? base[rest ? 1 : 0] : rest ? t('rest of {beats} beats', { beats: ticks / 256 }) : t('note of {beats} beats', { beats: ticks / 256 })
}

function target(): Target | null {
  return sel && score.text === text ? locate(score, sel.start, sel.end) : null
}

function showPicked(): void {
  const targetNote = target()
  picked.classList.remove('se-refused')
  if (!targetNote) { picked.textContent = t('Click a note in the sheet music to pick it.'); chordInput.value = ''; return }
  const bar = score.bars[targetNote.voice][targetNote.bar]
  const where = t('{voice} part · bar {bar}', { voice: targetNote.voice, bar: targetNote.bar + 1 })
  if (!targetNote.tok) { picked.textContent = t('{where} · rest for the whole bar', { where }); chordInput.value = ''; return }
  const tok = targetNote.tok
  const ticks = (tok.units! * 1024) / score.unit
  const chord = bar.toks.find(k => k.kind === 'chord' && k.onset === tok.onset)?.value ?? ''
  chordInput.value = chord
  picked.textContent = [where, tok.kind === 'note' ? noteName(tok) : null, lengthName(ticks, tok.kind === 'rest'), tok.tie ? t('tied to the next note') : null, chord ? t('chord {chord}', { chord }) : null].filter(Boolean).join(' · ')
}

function say(message: string): void {
  picked.textContent = message
  picked.classList.add('se-refused')
  clearTimeout(noteTimer)
  noteTimer = setTimeout(showPicked, 6000)
}

/** refused words that stay until the visitor's next press or key (a scan that failed), not the 6-second flash */
function sayUntilNext(message: string): void {
  say(message)
  clearTimeout(noteTimer)
  const off = new AbortController()
  const next = (): void => { off.abort(); if (picked.textContent === message) showPicked() }
  document.addEventListener('pointerdown', next, { capture: true, signal: off.signal })
  document.addEventListener('keydown', next, { capture: true, signal: off.signal })
}

function tell(message: string): void {
  picked.textContent = message
  picked.classList.remove('se-refused')
  clearTimeout(noteTimer)
  noteTimer = setTimeout(showPicked, 6000)
}

// ---- picking ---------------------------------------------------------------

/** a click on the sheet music: pick that note in both views */
function pickAt(start: number, end: number): void {
  if (score.text !== text) refresh()
  const t = locate(score, start, end)
  if (!t) return
  select({ start: t.start, end: t.end })
}

/** scroll the sheet music (not the page) so the picked note shows: it can be off to the side on a phone */
function revealInSheet(): void {
  const el = view.querySelector('.abcjs-note_selected, .abcjs-rest.abcjs-note_selected')
  if (!el) return
  const r = el.getBoundingClientRect(), v = view.getBoundingClientRect()
  if (r.left < v.left + 12 || r.right > v.right - 12) view.scrollLeft += r.left - v.left - v.width / 3
}

function select(range: Range): void {
  sel = range
  drawn?.select(range.start, range.end)
  revealInSheet()
  showMirror()
  revealInText()
  showPicked()
}

/** the caret moved in the text: pick the note it is on */
function followCaret(): void {
  if (score.text !== text) return
  const t = locate(score, ta.selectionStart, ta.selectionEnd)
  if (!t) return
  sel = { start: t.start, end: t.end }
  drawn?.select(t.start, t.end)
  showMirror()
  showPicked()
}

/** the notes and rests of the picked note's part, in order */
function neighbour(dir: 1 | -1): void {
  const t = target()
  const voice: VoiceName = t?.voice ?? 'Vocal'
  const spots: Range[] = score.bars[voice].flatMap(b => (b.z ? [{ start: b.start, end: b.end }] : b.toks.filter(k => k.kind === 'note' || k.kind === 'rest').map(k => ({ start: k.start, end: k.end }))))
  if (!spots.length) return
  const at = t ? spots.findIndex(s => s.start === t.start) : -1
  const next = at < 0 ? (dir > 0 ? 0 : spots.length - 1) : Math.min(spots.length - 1, Math.max(0, at + dir))
  select(spots[next])
}

// ---- edits -------------------------------------------------------------------

function run(op: Op): void {
  if (score.text !== text) refresh()
  if (!sel && op.kind !== 'bar') { say(t('Pick a note first: click one in the sheet music.')); return }
  const result = edit(text, sel ? sel.start : text.length, op)
  if ('error' in result) { say(result.error); return }
  commit(result.text, { start: result.start, end: result.end }, 'edit')
}

function length(noteValue: number): void {
  const units = unitsOf(score, noteValue)
  if (!units) { say(t("This score counts in 1/{unit} notes (its L: line), so it can't write that length.", { unit: score.unit })); return }
  run({ kind: 'length', units })
}

function undo(): void {
  const snap = undos.pop()
  if (!snap) return
  redos.push({ text, sel })
  restore(snap)
}
function redo(): void {
  const snap = redos.pop()
  if (!snap) return
  undos.push({ text, sel })
  restore(snap)
}
function restore(snap: Snap): void {
  typedAt = 0
  text = snap.text
  sel = snap.sel
  ta.value = text
  refresh(true)
}

/** count the first edit of a visit, once things settle */
function edited(): void {
  leaving.markUsed()
  try { if (sessionStorage.getItem(EDITED)) return } catch { /* counted below anyway */ }
  clearTimeout(editTimer)
  editTimer = setTimeout(() => {
    try { sessionStorage.setItem(EDITED, '1') } catch { /* private mode */ }
    track('sheet_edit')
  }, 3000)
}

function store(): void {
  clearTimeout(storeTimer)
  try {
    localStorage.setItem(STORE, JSON.stringify({ text, name, lyrics: lyrics.value, sing: singBox.checked }))
    // the untouched example is not the visitor's own work, so it gets no "kept" note
    keptEl.textContent = text === EXAMPLE ? '' : t('Kept in this browser')
  } catch { /* storage full or blocked */ }
}
function remember(): void {
  clearTimeout(storeTimer)
  storeTimer = setTimeout(store, 400)
}
window.addEventListener('pagehide', store)

// ---- typing in the text ----------------------------------------------------

ta.addEventListener('input', () => {
  const now = Date.now()
  if (now - typedAt > 800) { undos.push({ text, sel }); redos = [] }
  typedAt = now
  text = ta.value
  showMirror()
  edited()
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => refresh(), 300)
})
ta.addEventListener('beforeinput', e => {
  if (e.inputType === 'historyUndo') { e.preventDefault(); undo() } else if (e.inputType === 'historyRedo') { e.preventDefault(); redo() }
})
ta.addEventListener('scroll', syncScroll)
document.addEventListener('selectionchange', () => { if (document.activeElement === ta) followCaret() })
lyrics.addEventListener('input', remember)
singBox.addEventListener('change', () => { remember(); if (singBox.checked) leaving.markUsed() })

// ---- buttons and keys --------------------------------------------------------

const OPS: Record<string, Op | (() => void)> = {
  prev: () => neighbour(-1), next: () => neighbour(1),
  'step-up': { kind: 'step', dir: 1 }, 'step-down': { kind: 'step', dir: -1 },
  sharp: { kind: 'semitone', dir: 1 }, flat: { kind: 'semitone', dir: -1 },
  'oct-up': { kind: 'octave', dir: 1 }, 'oct-down': { kind: 'octave', dir: -1 },
  dot: { kind: 'dot' }, rest: { kind: 'rest' }, delete: { kind: 'delete' }, insert: { kind: 'insert' }, bar: { kind: 'bar' },
  chord: () => run({ kind: 'chord', symbol: chordInput.value }),
  undo, redo,
}
function doOp(which: string): void {
  const op = OPS[which]
  if (typeof op === 'function') op(); else if (op) run(op)
}
$('.se-tools').addEventListener('click', e => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button')
  if (!b) return
  if (b.dataset.len) length(Number(b.dataset.len))
  else if (b.dataset.op) doOp(b.dataset.op)
})
chordInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); featureUse('shortcut', 'set_chord', 'key'); doOp('chord') } })

document.addEventListener('keydown', e => {
  if (newDialog.open) return
  const el = e.target as HTMLElement
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable
  const mod = e.ctrlKey || e.metaKey
  if (mod && /^[zy]$/i.test(e.key)) {
    if (field && el !== ta) return // the lyrics and chord boxes keep their own undo
    e.preventDefault()
    if (e.key.toLowerCase() === 'y' || e.shiftKey) { featureUse('shortcut', 'redo', 'key'); redo() } else { featureUse('shortcut', 'undo', 'key'); undo() }
    return
  }
  if (field || mod) return
  const up = e.key === 'ArrowUp'
  let which: string | null = null
  if (e.key === 'ArrowLeft') which = 'prev'
  else if (e.key === 'ArrowRight') which = 'next'
  else if (up || e.key === 'ArrowDown') {
    if (e.shiftKey) which = up ? 'oct-up' : 'oct-down'
    else if (e.altKey) which = up ? 'sharp' : 'flat'
    else which = up ? 'step-up' : 'step-down'
  } else if (e.key === '.') which = 'dot'
  else if (/^r$/i.test(e.key)) which = 'rest'
  else if (e.key === 'Delete' || e.key === 'Backspace') which = 'delete'
  else if (/^i$/i.test(e.key) || e.key === 'Insert') which = 'insert'
  else if (e.key === '|') which = 'bar'
  else if (/^[1-5]$/.test(e.key)) { e.preventDefault(); featureUse('shortcut', 'set_length', 'key'); length([16, 8, 4, 2, 1][Number(e.key) - 1]); return }
  else if (/^c$/i.test(e.key)) { e.preventDefault(); featureUse('shortcut', 'focus_chord', 'key'); chordInput.focus(); chordInput.select(); return }
  if (!which) return
  e.preventDefault()
  featureUse('shortcut', which.replace(/-/g, '_'), 'key')
  doOp(which)
})

// ---- files -------------------------------------------------------------------

function download(bytes: BlobPart, file: string, type: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  // track: none (programmatic download link)
  const a = document.createElement('a')
  a.href = url
  a.download = file
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
const base = (): string => name.replace(/\.abc$/i, '') || 'score'

async function open(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (/\.midi?$/i.test(file.name) || isMidi(bytes)) return openMidi(file, bytes)
  let opened: string
  try {
    opened = fromFile(bytes)
  } catch {
    say(t("{name} isn't a text file, so it can't be a score.", { name: file.name }))
    return
  }
  const had = text
  name = /\.abc$/i.test(file.name) ? file.name : `${file.name}.abc`
  commit(opened, null, 'load')
  const n = score.problems.length
  tell(n ? n === 1
    ? had ? t('Opened {name}: it has 1 problem for YuE2, listed under Score check. Undo brings back the score you had.', { name: file.name }) : t('Opened {name}: it has 1 problem for YuE2, listed under Score check.', { name: file.name })
    : had ? t('Opened {name}: it has {n} problems for YuE2, listed under Score check. Undo brings back the score you had.', { name: file.name, n }) : t('Opened {name}: it has {n} problems for YuE2, listed under Score check.', { name: file.name, n })
    : had ? t('Opened {name}. Undo brings back the score you had.', { name: file.name }) : t('Opened {name}.', { name: file.name }))
}

// a MIDI file, such as the one a YuE2 song page gives out, becomes a YuE2 score
async function openMidi(file: File, bytes: Uint8Array): Promise<void> {
  const { midiToScore } = await import('./midi-score')
  const r = midiToScore(bytes)
  if ('error' in r) { say(t('{name}: {error}', { name: file.name, error: r.error })); return }
  const had = text
  name = `${file.name.replace(/\.midi?$/i, '') || 'score'}.abc`
  commit(r.text, null, 'load')
  const n = score.problems.length
  const vars = { name: file.name, messages: r.messages.join(' '), n }
  tell(n ? n === 1
    ? had ? t('Opened {name} as sheet music. {messages} It has 1 problem for YuE2, listed under Score check. Undo brings back the score you had.', vars) : t('Opened {name} as sheet music. {messages} It has 1 problem for YuE2, listed under Score check.', vars)
    : had ? t('Opened {name} as sheet music. {messages} It has {n} problems for YuE2, listed under Score check. Undo brings back the score you had.', vars) : t('Opened {name} as sheet music. {messages} It has {n} problems for YuE2, listed under Score check.', vars)
    : had ? t('Opened {name} as sheet music. {messages} Undo brings back the score you had.', vars) : t('Opened {name} as sheet music. {messages}', vars))
}

// a photo of a printed page becomes a YuE2 score: the page reader loads on the first press
let scanning: AbortController | null = null
const scanFailWords: Record<string, () => string> = {
  multi_staff: () => t('This page has more than one staff played together (like piano music). The scanner reads one line of melody at a time, such as a song or a hymn tune.'),
  unreadable: () => t("Couldn't find printed music on this photo. Try a sharper, straight-on photo of a printed page in good light. Handwritten music can't be read."),
  download: () => t("Couldn't load the page reader. Check your connection and try again."),
  other: () => t('Something went wrong reading the page. Try another photo.'),
}

async function openScan(file: File): Promise<void> {
  const hook = window.__tracksSheet!
  const ctl = scanning = new AbortController()
  scanBtn.textContent = t('Cancel')
  const show = (state: 'loading' | 'reading', text: string): void => { hook.scan = { state }; scanEl.textContent = text }
  show('loading', t('Getting the page reader ready… {percent}%', { percent: 0 }))
  const failed = (kind: 'multi_staff' | 'unreadable' | 'download' | 'other'): void => {
    hook.scan = { state: 'failed', kind }
    sayUntilNext(scanFailWords[kind]!())
    track('sheet_scan_fail', { kind })
  }
  try {
    const { scanPhoto } = await import('./scan/scan')
    const result = await scanPhoto(file, {
      signal: ctl.signal,
      onProgress: (stage, frac) => {
        const percent = Math.round(frac * 100)
        if (stage === 'model') show('loading', t('Getting the page reader ready… {percent}%', { percent }))
        else show('reading', t('Reading the page… {percent}%', { percent }))
      },
    })
    if (!result.ok) return failed(result.kind === 'multi_staff' ? 'multi_staff' : 'unreadable')
    const had = text
    name = `${file.name.replace(/\.[^.]*$/, '') || 'score'}.abc`
    commit(result.text, null, 'load')
    hook.scan = { state: 'done', notes: result.notes }
    const vars = { n: result.notes, name }
    tell(had
      ? t('Read {n} notes from {name}. Check them against the page: the scan can get notes wrong. Undo brings back the score you had.', vars)
      : t('Read {n} notes from {name}. Check them against the page: the scan can get notes wrong.', vars))
    track('sheet_scan', { notes: result.notes })
  } catch (e) {
    const why = (e as Error).message
    if (why === 'abort') { hook.scan = { state: 'idle' }; tell(t('Stopped reading the page.')) } // the visitor's own stop, not a failure
    else failed(why === 'load' ? 'download' : 'other')
  } finally {
    if (scanning === ctl) scanning = null
    scanBtn.textContent = t('Scan a page')
    scanEl.textContent = ''
  }
}

const act: Record<string, () => void> = {
  new: () => {
    const keys = newDialog.querySelector<HTMLSelectElement>('select[name=key]')!
    if (!keys.options.length) {
      for (const [label, list] of [[t('Major'), MAJOR_ORDER], [t('Minor'), MINOR_ORDER]] as const) {
        const group = document.createElement('optgroup')
        group.label = label
        for (const k of list) group.append(new Option(k.endsWith('m') ? t('{key} minor', { key: k.slice(0, -1) }) : t('{key} major', { key: k }), k))
        keys.append(group)
      }
    }
    newDialog.returnValue = ''
    newDialog.showModal()
  },
  open: () => fileInput.click(),
  scan: () => { if (scanning) scanning.abort(); else scanInput.click() },
  save: () => {
    download(toFile(text) as BlobPart, name, 'text/vnd.abc')
    const n = score.text === text ? score.problems.length : check(text).problems.length
    if (n) say(n === 1 ? t("Saved {name}, with 1 problem left: YuE2 won't take it until it's fixed.", { name }) : t("Saved {name}, with {n} problems left: YuE2 won't take it until they're fixed.", { name, n }))
    else tell(t('Saved {name}.', { name }))
    track('sheet_save', { problems: n, bars: score.bars.Vocal.length })
  },
  print: () => { track('sheet_print', { from: 'editor' }); window.print() },
  play: () => { void play() },
  studio: () => {
    if (!sendScore('studio', { text, name, ...(singBox.checked ? { lyrics: lyrics.value } : {}) })) { say(t("This browser wouldn't hand the score over. Save it, then open it in the studio.")); return }
    location.assign('/studio?from=sheet-music')
  },
  lyrics: () => {
    download(lyrics.value, `${base()}-lyrics.txt`, 'text/plain')
    tell(t('Saved {name}.', { name: `${base()}-lyrics.txt` }))
  },
  feedback: () => {
    const opener = $<HTMLButtonElement>('[data-act=feedback]')
    void import('../feedback/form')
      .then(({ openFeedbackDialog }) => openFeedbackDialog('sheet', opener))
      .catch(() => say(t('Could not open the feedback form. Check your connection and try again.')))
  },
}
$('.se-files').addEventListener('click', e => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button[data-act]')
  if (b) act[b.dataset.act!]?.()
})
$('[data-act=lyrics]').addEventListener('click', () => act.lyrics())
fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if (f) void open(f); fileInput.value = '' })
scanInput.addEventListener('change', () => { const f = scanInput.files?.[0]; if (f) void openScan(f); scanInput.value = '' })
newDialog.addEventListener('close', () => {
  if (newDialog.returnValue !== 'create') return
  const form = newDialog.querySelector('form')!
  const data = new FormData(form)
  const [n, d] = String(data.get('meter')).split('/').map(Number)
  const bpm = Math.min(240, Math.max(40, Number(data.get('bpm')) || 96))
  const bars = Math.min(64, Math.max(1, Math.round(Number(data.get('bars')) || 8)))
  name = 'score.abc'
  commit(newScore({ bpm, meter: [n, d], key: String(data.get('key')), bars }), null, 'load')
  tell(t('New score. Undo brings back the score you had.'))
})
const main = $<HTMLElement>('main.se')
window.addEventListener('dragover', e => { if ([...(e.dataTransfer?.items ?? [])].some(i => i.kind === 'file')) { e.preventDefault(); main.classList.add('se-drop-hint') } })
window.addEventListener('dragleave', e => { if (!e.relatedTarget) main.classList.remove('se-drop-hint') })
window.addEventListener('drop', e => {
  main.classList.remove('se-drop-hint')
  const f = e.dataTransfer?.files[0]
  if (!f) return
  e.preventDefault()
  void open(f)
})

// ---- playing -------------------------------------------------------------------

let context: AudioContext | null = null
let source: AudioBufferSourceNode | null = null
let startedAt = 0
let playingBpm = 120
let prepared: { key: string; buffer: AudioBuffer; bpm: number } | null = null
let preparing = 0

function playBeat(): number {
  return source && context ? ((context.currentTime - startedAt - 0.05) * playingBpm) / 60 : -1
}

/** loudness (RMS) of the first channel every half second */
function levels(buffer: AudioBuffer): number[] {
  const d = buffer.getChannelData(0)
  const step = Math.round(buffer.sampleRate / 2)
  const out: number[] = []
  for (let i = 0; i < d.length; i += step) {
    let sum = 0
    const end = Math.min(d.length, i + step)
    for (let j = i; j < end; j++) sum += d[j] * d[j]
    out.push(Math.sqrt(sum / Math.max(1, end - i)))
  }
  return out
}

function stopPlaying(): void {
  preparing++
  if (source) { source.onended = null; try { source.stop() } catch { /* already stopped */ } }
  source = null
  playBtn.textContent = t('Play')
  playBtn.setAttribute('aria-pressed', 'false')
  playBtn.disabled = false
  window.__tracksSheet!.state = 'stopped'
}

async function play(): Promise<void> {
  if (source) { stopPlaying(); return }
  leaving.markUsed()
  context ??= new AudioContext() // made inside the click, so the browser lets it sound
  void context.resume()
  const mine = ++preparing
  const wanted = text
  const words = singBox.checked ? lyrics.value : null // null: the Vocal part plays on its instrument
  const key = words === null ? wanted : `${wanted}\u0000${words}`
  try {
    if (!prepared || prepared.key !== key) {
      playBtn.disabled = true
      playBtn.textContent = t('Preparing…')
      const [{ parseAbc, abcToProject }, { renderProject }, singing] = await Promise.all([
        import('../daw/abc'),
        import('../daw/render'),
        words === null ? null : import('./sing'), // the singing voice loads only when it is asked for
      ])
      const parsed = parseAbc(wanted)
      if (parsed.error) throw new Error(parsed.error)
      let project = abcToProject(parsed, name)
      if (!project.tracks.some(t => t.clips.some(c => c.notes.length))) throw new Error(t('There are no notes to play yet.'))
      if (singing && words !== null) project = singing.withSinging(project, words)
      const voice = singing ? await import('../daw/voice/voice-clips') : null
      const unwatch = voice?.onVoiceChange(() => {
        const s = voice.voiceStatus()
        if (mine === preparing && (s.state === 'loading' || s.state === 'rendering')) tell(s.message)
      })
      let buffer: AudioBuffer
      try { buffer = await renderProject(project) } finally { unwatch?.() }
      let peak = 0
      for (let c = 0; c < buffer.numberOfChannels; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i])) }
      prepared = { key, buffer, bpm: project.bpm }
      const hook = window.__tracksSheet!
      Object.assign(hook, { peak, seconds: buffer.duration, sung: undefined, vocal: undefined, voiceLevels: undefined })
      const sung = voice ? project.tracks.filter(t => t.kind === 'voice').flatMap(t => t.clips.flatMap(c => voice.sungSyllables(c.id) ?? [])) : []
      if (voice && mine === preparing) {
        const s = voice.voiceStatus()
        if (s.state === 'error') say(t('{message} The score plays without singing.', { message: s.message }))
        else if (sung.length) tell(t('Singing {n} notes of the Vocal part.', { n: sung.length }))
        else say(t('There is no Vocal part to sing.'))
        // for tests and checks: what each note sings, when the Vocal notes sound (seconds), and how
        // loud the singing alone is every half second
        const only = { ...project, tracks: project.tracks.filter(t => t.kind === 'voice') }
        const { TempoMap } = await import('../daw/project')
        const map = new TempoMap(project.bpm, project.tempoMap)
        const vocal = only.tracks.flatMap(t => t.clips.flatMap(c => c.notes.map(n => [map.secAtBeat(c.start + n.start), map.secAtBeat(c.start + n.start + n.dur)] as [number, number])))
        Object.assign(hook, { sung, vocal, voiceLevels: async () => levels(await renderProject(only)) })
      }
    }
    if (mine !== preparing) return
    source = context.createBufferSource()
    source.buffer = prepared.buffer
    source.connect(context.destination)
    source.onended = stopPlaying
    playingBpm = prepared.bpm
    startedAt = context.currentTime
    source.start()
    playBtn.disabled = false
    playBtn.textContent = t('Stop')
    playBtn.setAttribute('aria-pressed', 'true')
    window.__tracksSheet!.state = 'playing'
  } catch (err) {
    if (mine !== preparing) return
    stopPlaying()
    say(err instanceof Error && err.message ? err.message : t("Couldn't play this score."))
  }
}

// ---- start -------------------------------------------------------------------------

function start(): void {
  let saved: { text?: unknown; name?: unknown; lyrics?: unknown; sing?: unknown } | null = null
  try { saved = JSON.parse(localStorage.getItem(STORE) || 'null') } catch { saved = null }
  text = typeof saved?.text === 'string' ? saved.text : EXAMPLE
  if (typeof saved?.name === 'string') name = saved.name
  if (typeof saved?.lyrics === 'string') lyrics.value = saved.lyrics
  singBox.checked = saved?.sing === true
  ta.value = text
  let from = saved ? 'saved' : 'new'
  const url = new URL(location.href)
  const incoming = takeScore('sheet-music')
  if (url.searchParams.has('from')) {
    url.searchParams.delete('from')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
  }
  if (incoming) {
    from = 'studio'
    const had = saved !== null
    name = incoming.name
    commit(incoming.text, null, 'load')
    tell(had ? t('Opened {name} from the studio. Undo brings back the score you had here.', { name: incoming.name.replace(/\.abc$/i, '') }) : t('Opened {name} from the studio.', { name: incoming.name.replace(/\.abc$/i, '') }))
  } else refresh()
  if (isPhone()) { studioBtn.hidden = true; $<HTMLElement>('.se-phone-note').hidden = false }
  track('sheet_open', { from, phone: isPhone() ? 1 : 0 })
}
start()
