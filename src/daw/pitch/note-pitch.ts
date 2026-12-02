// The clip editor's pitch view: the sung notes of an audio clip as blocks on a pitch grid. Drag a block up or
// down (or use the arrow keys) and that note moves to the semitone it lands on. Every move renders from the take
// as recorded, which the clip keeps, so moves never stack up and Reset brings the take back. Loads on press.

import { t } from '../../i18n/i18n'
import { featureUse } from '../analytics'
import type { DawApp } from '../daw-app'
import { findSungNotes, renderNoteMoves, type SungNote } from '../dsp/note-shift'
import { newId, warpRate, type Clip, type NoteEdit } from '../project'
import { sampleStore } from '../samples'
import type { FinderSection } from '../ui/audio-editor'
import './note-pitch.css'

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const noteName = (midi: number): string => `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`
const ON_PITCH = 0.15 // within this many semitones of a semitone a note counts as on it

const found = new Map<string, SungNote[]>() // the notes of each recorded take, by its sample id
let focusAt = -1 // the note whose block had the keys before the panel redrew

/** Show the notes of the clip's take under the section's button. `spb`: seconds per beat at the clip. */
export async function showNotes(app: DawApp, clip: Clip, section: FinderSection, spb: number): Promise<void> {
  const region = clip.audio
  if (!region) return
  const from = region.noteEdit?.from ?? region.sampleId
  const take = sampleStore.get(from)
  const box = section.row.parentElement!
  box.querySelector('.note-grid')?.remove()
  if (!take) return
  let notes = found.get(from)
  if (!notes) {
    section.button.disabled = true
    section.status.textContent = t('Finding notes…')
    await new Promise(r => setTimeout(r, 30)) // let the status show before the work
    notes = findSungNotes(channelsOf(take), take.sampleRate)
    found.set(from, notes)
    section.button.disabled = false
    featureUse('note_pitch', notes.length ? 'shown' : 'none', 'click', { count: notes.length })
  }
  // the part of the take the clip plays
  const i0 = Math.floor(region.offsetSec * take.sampleRate)
  const i1 = Math.min(take.length, i0 + Math.ceil(clip.length * spb * warpRate(region, app.project.bpm) * take.sampleRate))
  const shown = notes.filter(n => n.end > i0 && n.start < i1)
  section.row.querySelector('.note-reset')?.remove()
  if (region.noteEdit) section.row.insertBefore(resetButton(app, clip, from), section.status)
  if (!shown.length) {
    section.status.textContent = t('No sung notes found in this clip. Notes are found in one voice singing or humming.')
    return
  }
  section.status.textContent = t('{count} notes. Drag one up or down, or use the arrow keys, to move it.', { count: shown.length })
  box.appendChild(grid(app, clip, from, shown, i0, i1))
}

function channelsOf(buffer: AudioBuffer): Float32Array[] {
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
}

const centsOf = (edit: NoteEdit | undefined, n: SungNote): number => edit?.moves.find(m => m.start === n.start)?.cents ?? 0

function grid(app: DawApp, clip: Clip, from: string, notes: SungNote[], i0: number, i1: number): HTMLElement {
  const edit = clip.audio!.noteEdit
  const heard = notes.map(n => n.pitch + centsOf(edit, n) / 100)
  const lo = Math.floor(Math.min(...heard, ...notes.map(n => n.pitch))) - 3
  const hi = Math.max(lo + 14, Math.ceil(Math.max(...heard, ...notes.map(n => n.pitch))) + 3)
  const rowH = Math.max(7, Math.min(12, Math.floor(168 / (hi - lo + 1))))
  const top = (midi: number): number => (hi - midi) * rowH // the top of a block centred on this pitch
  const x = (i: number): number => (100 * (Math.max(i0, Math.min(i1, i)) - i0)) / (i1 - i0)

  const el = document.createElement('div')
  el.className = 'note-grid'
  el.setAttribute('role', 'group')
  el.setAttribute('aria-label', t('Sung notes'))
  el.style.setProperty('--row', `${rowH}px`)
  el.style.height = `${(hi - lo + 1) * rowH}px`
  const labels = document.createElement('div')
  labels.className = 'note-grid-keys'
  const lane = document.createElement('div')
  lane.className = 'note-grid-lane'
  for (let m = lo; m <= hi; m++) {
    const key = document.createElement('span')
    key.className = NAMES[((m % 12) + 12) % 12].length > 1 ? 'note-key note-key-black' : 'note-key'
    key.style.top = `${top(m)}px`
    if (m % 12 === 0) key.textContent = noteName(m)
    labels.appendChild(key)
  }
  el.append(labels, lane)

  notes.forEach((n, index) => {
    const pitch = heard[index]
    const left = x(n.start)
    const width = Math.max(0.6, x(n.end) - left)
    if (pitch !== n.pitch) {
      // where it was sung
      const ghost = document.createElement('span')
      ghost.className = 'note-ghost'
      Object.assign(ghost.style, { left: `${left}%`, width: `${width}%`, top: `${top(n.pitch)}px` })
      lane.appendChild(ghost)
    }
    const block = document.createElement('button')
    block.type = 'button'
    block.className = pitch !== n.pitch ? 'note-block note-moved' : 'note-block'
    block.dataset.track = 'clip.note_move'
    block.dataset.trackDrag = 'note_pitch'
    Object.assign(block.style, { left: `${left}%`, width: `${width}%`, top: `${top(pitch)}px` })
    const near = Math.round(pitch)
    const off = Math.round((pitch - near) * 100)
    const name = noteName(near) + (off ? ` ${off > 0 ? '+' : '−'}${Math.abs(off)}` : '')
    block.textContent = name
    block.setAttribute('aria-label', name)
    block.title = `${name}. ${t('Drag up or down, or use the arrow keys, to move this note.')}`
    const move = (target: number): void => {
      focusAt = index
      moveNote(app, clip, from, n, target)
    }

    block.addEventListener('keydown', e => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      e.preventDefault()
      const up = e.key === 'ArrowUp'
      const on = Math.abs(pitch - near) < ON_PITCH
      move(on ? near + (up ? 1 : -1) : up ? Math.ceil(pitch) : Math.floor(pitch))
    })
    block.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      e.preventDefault()
      block.focus()
      block.setPointerCapture(e.pointerId)
      const y0 = e.clientY
      let target = pitch
      let dragged = false
      const onMove = (ev: PointerEvent): void => {
        const dy = y0 - ev.clientY
        if (Math.abs(dy) > 3) dragged = true
        if (!dragged) return
        target = Math.max(lo, Math.min(hi, Math.round(pitch + dy / rowH)))
        block.style.top = `${top(target)}px`
        block.textContent = noteName(target)
      }
      const onUp = (): void => {
        block.removeEventListener('pointermove', onMove)
        block.removeEventListener('pointerup', onUp)
        block.removeEventListener('pointercancel', onUp)
        if (dragged && Math.abs(target - pitch) > 0.005) move(target)
        else {
          block.style.top = `${top(pitch)}px`
          block.textContent = name
        }
      }
      block.addEventListener('pointermove', onMove)
      block.addEventListener('pointerup', onUp)
      block.addEventListener('pointercancel', onUp)
    })
    lane.appendChild(block)
    if (index === focusAt) queueMicrotask(() => block.isConnected && block.focus())
  })
  focusAt = -1
  return el
}

/** Move one note to a pitch (MIDI), rendering every move from the take as recorded. */
function moveNote(app: DawApp, clip: Clip, from: string, note: SungNote, target: number): void {
  const region = clip.audio
  const take = sampleStore.get(from)
  if (!region || !take) return
  const cents = Math.round((target - note.pitch) * 100)
  const moves = (region.noteEdit?.moves ?? []).filter(m => m.start !== note.start)
  if (cents !== 0) moves.push({ start: note.start, end: note.end, cents })
  app.checkpoint('move note', false)
  if (!moves.length) {
    region.sampleId = from
    delete region.noteEdit
  } else {
    const out = renderNoteMoves(channelsOf(take), take.sampleRate, moves)
    const buffer = new AudioBuffer({ length: take.length, numberOfChannels: out.length, sampleRate: take.sampleRate })
    out.forEach((ch, i) => buffer.copyToChannel(ch as Float32Array<ArrayBuffer>, i))
    const name = `${(sampleStore.name(from) ?? 'audio').replace(/ \(.*\)$/, '')} (notes)`
    const id = newId()
    sampleStore.put(id, name, buffer)
    app.project.samples[id] = { name, duration: buffer.duration }
    region.sampleId = id
    region.noteEdit = { from, moves }
  }
  app.emit('clips')
}

function resetButton(app: DawApp, clip: Clip, from: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'seg-btn note-reset'
  b.dataset.track = 'clip.notes_reset'
  b.textContent = t('Reset notes')
  b.title = t('Put every note back where it was sung')
  b.addEventListener('click', () => {
    const region = clip.audio
    if (!region?.noteEdit) return
    app.checkpoint('reset notes', false)
    region.sampleId = from
    delete region.noteEdit
    app.emit('clips')
  })
  return b
}
