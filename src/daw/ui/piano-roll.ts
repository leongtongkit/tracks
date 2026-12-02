import { t } from '../../i18n/i18n'
import { onVoiceChange, sungSyllables, voiceSources } from '../voice/voice-clips'
import { editLyric, holdLyric, lyricMenuState, lyricWords, plusWords, type SlotSource } from '../voice/lyrics'
import { tidySyllableLabels } from '../voice/syllable-labels'
// Piano roll: click-drag to draw a note, drag to move (pitch + time), right
// edge to resize, double-click to delete. Snaps to 16ths. A toolbar offers
// quantize/humanize/transpose, and a velocity lane under the grid lets each
// note's velocity be dragged.

import type { DawApp } from '../daw-app'
import type { Clip, Note } from '../project'
import { featureUse, trackOnce } from '../analytics'

const KEY_H = 13
const PPB = 64 // pixels per beat
const SNAP = 0.25 // the marquee selects in 1/16 cells; drawing, moving and resizing follow the Grid menu
const PITCH_MAX = 107 // B7 at the top
const PITCH_MIN = 24 // C1 at the bottom
const KEYS_W = 46
const VEL_H = 56
const BLACK = new Set([1, 3, 6, 8, 10])

// GM-ish drum names shown on drum tracks instead of piano keys
export const DRUM_NAMES: Record<number, string> = {
  36: 'Kick',
  37: 'Rim',
  38: 'Snare',
  39: 'Clap',
  41: 'Tom Lo',
  42: 'Hat Cl',
  45: 'Tom Mid',
  46: 'Hat Op',
  48: 'Tom Hi',
  49: 'Crash',
  51: 'Ride',
  56: 'Cowbell',
  70: 'Shaker',
  75: 'Clave',
}

export class PianoRoll {
  readonly el: HTMLElement
  private readonly app: DawApp
  private trackId = ''
  private clip: Clip | null = null
  private notesLayer!: HTMLElement
  private scroller!: HTMLElement
  private velBars!: HTMLElement
  private velViewport!: HTMLElement
  private scrollTop = 0
  private scrollLeft = 0
  private restoringScroll = false
  private gridBeats = 0.25
  private swing = 0 // 0..1 swing applied on quantize
  private readonly selection = new Set<Note>()
  private readonly noteEls = new Map<Note, HTMLElement>()
  private hintEl: HTMLElement | null = null
  private clickTimer: ReturnType<typeof setTimeout> | undefined
  private menu: HTMLElement | null = null

  /** Show the selection on the notes and in the bar without rebuilding the roll (a press must keep its note). */
  private markSelection(): void {
    for (const [n, el] of this.noteEls) el.classList.toggle('proll-note-sel', this.selection.has(n))
    if (this.hintEl) this.hintEl.textContent = this.hintText()
  }

  private hintText(): string {
    return this.selection.size > 0
      ? t('{selected} of {total} notes selected — click or shift-drag to select, Delete removes', { selected: this.selection.size, total: this.clip?.notes.length ?? 0 })
      : t('{count} notes — click or shift-drag selects', { count: this.clip?.notes.length ?? 0 })
  }

  // reposition the selection's elements from note data (group drag)
  private placeAll(): void {
    for (const [n, el] of this.noteEls) {
      if (!this.selection.has(n)) continue
      el.style.left = `${n.start * PPB}px`
      el.style.top = `${(PITCH_MAX - n.pitch) * KEY_H}px`
    }
  }

  constructor(app: DawApp) {
    this.app = app
    this.el = document.createElement('div')
    this.el.className = 'proll'
    this.el.tabIndex = -1 // focusable so Escape and Cmd/Ctrl+C, V and D reach its notes
    this.el.addEventListener('keydown', e => {
      if (e.code === 'Escape') {
        if (this.selection.size) featureUse('selection', 'clear', 'key')
        this.selection.clear()
        this.render()
      }
    })
  }

  /** The keys go to the roll: it has the focus and shows a clip. */
  private focused(): boolean {
    return !!this.clip && this.el.isConnected && this.el.contains(document.activeElement)
  }

  /** How far after its first note a copy of these notes goes: their length, rounded up to the grid. */
  private span(notes: Note[]): number {
    const from = Math.min(...notes.map(n => n.start))
    const to = Math.max(...notes.map(n => n.start + n.dur))
    return Math.max(1, Math.ceil((to - from) / this.gridBeats - 1e-6)) * this.gridBeats
  }

  /** Add copies of these notes moved by `shift` (those that start past the clip's end are left out); they become the selection. */
  private addCopies(notes: Note[], shift: number, label: string): boolean {
    const clip = this.clip
    if (!clip) return false
    const copies = notes.map(n => ({ ...n, start: n.start + shift })).filter(n => n.start >= 0 && n.start < clip.length - 1e-6)
    if (!copies.length) return false
    this.app.checkpoint(label, false)
    for (const n of copies) n.dur = Math.min(n.dur, clip.length - n.start)
    clip.notes.push(...copies)
    this.selection.clear()
    for (const n of copies) this.selection.add(n)
    this.app.emit('clips')
    this.render()
    return true
  }

  /** Delete when notes were picked last (a press in the roll's grid or on a note): remove the selected notes. */
  deleteSelection(): void {
    const clip = this.clip
    if (!clip || !this.el.isConnected || this.selection.size === 0) return
    featureUse('note', 'delete', 'key')
    this.app.checkpoint('delete notes', false)
    clip.notes = clip.notes.filter(n => !this.selection.has(n))
    this.selection.clear()
    this.app.emit('clips')
    this.render()
  }

  /** Cmd/Ctrl+C with notes selected in the roll: copy those notes, not the clip. */
  copySelection(): boolean {
    if (!this.focused() || this.selection.size === 0) return false
    this.app.copyNotes([...this.selection])
    featureUse('note', 'copy', 'key')
    return true
  }

  /** Cmd/Ctrl+V in the roll after notes were copied: they land at the playhead when it is inside this clip,
   *  else straight after where they were copied from, else at the clip's start; they come in selected. */
  pasteNotes(): boolean {
    const copied = this.app.copiedNotes
    const clip = this.clip
    if (!this.focused() || !copied?.length || !clip) return false
    const from = Math.min(...copied.map(n => n.start))
    const head = this.app.transport.positionBeat() - clip.start
    const spots = [head >= 0 && head < clip.length ? Math.floor(head / this.gridBeats + 1e-6) * this.gridBeats : null, from + this.span(copied), 0]
    for (const at of spots) {
      if (at !== null && this.addCopies(copied, at - from, 'paste notes')) break
    }
    featureUse('note', 'paste', 'key')
    return true
  }

  /** Cmd/Ctrl+D with notes selected in the roll: a copy of them straight after themselves. */
  duplicateSelection(): boolean {
    if (!this.focused() || this.selection.size === 0) return false
    const notes = [...this.selection]
    if (this.addCopies(notes, this.span(notes), 'duplicate notes')) featureUse('note', 'duplicate', 'key')
    return true
  }

  show(trackId: string, clip: Clip): void {
    const fresh = this.clip?.id !== clip.id || this.trackId !== trackId
    if (fresh || this.clip !== clip) this.selection.clear()
    this.trackId = trackId
    this.clip = clip
    this.render()
    // the panel attaches this element after show(); scrolling only works once
    // it is in the DOM with real layout, so defer one frame
    if (fresh) requestAnimationFrame(() => {
      if (this.clip?.id === clip.id && this.trackId === trackId) this.scrollToContent()
    })
  }

  private rows(): number {
    return PITCH_MAX - PITCH_MIN + 1
  }

  private isDrumTrack(): boolean {
    return this.app.track(this.trackId)?.kind === 'drums'
  }

  private render(): void {
    const clip = this.clip
    if (!clip) return
    if (this.scroller?.isConnected && !this.restoringScroll) {
      this.scrollTop = this.scroller.scrollTop
      this.scrollLeft = this.scroller.scrollLeft
    }
    this.el.innerHTML = ''
    this.el.appendChild(this.buildToolbar())
    this.scroller = document.createElement('div')
    this.scroller.className = 'proll-scroll'

    const inner = document.createElement('div')
    inner.className = 'proll-inner'
    inner.style.width = `${KEYS_W + clip.length * PPB}px`
    inner.style.height = `${this.rows() * KEY_H}px`

    // row stripes + beat lines
    const grid = document.createElement('div')
    grid.className = 'proll-grid'
    grid.style.left = `${KEYS_W}px`
    grid.style.width = `${clip.length * PPB}px`
    this.gridLines(grid)
    this.bindGrid(grid)
    inner.appendChild(grid)

    // sticky key column
    const drums = this.isDrumTrack()
    const pads = this.app.track(this.trackId)?.kind === 'pads'
    const keys = document.createElement('div')
    keys.className = 'proll-keys'
    keys.style.width = `${KEYS_W}px`
    for (let pitch = PITCH_MAX; pitch >= PITCH_MIN; pitch--) {
      const row = document.createElement('div')
      row.className = 'proll-key'
      if (BLACK.has(pitch % 12)) row.classList.add('proll-key-black')
      row.style.height = `${KEY_H}px`
      if (drums) {
        if (DRUM_NAMES[pitch]) {
          row.textContent = DRUM_NAMES[pitch]
          row.classList.add('proll-key-drum')
        }
      } else if (pads) {
        if (pitch >= 36 && pitch < 52) {
          row.textContent = `P${pitch - 35}`
          row.classList.add('proll-key-drum')
        }
      } else if (pitch % 12 === 0) {
        row.textContent = `C${pitch / 12 - 1}`
      }
      keys.appendChild(row)
    }
    inner.appendChild(keys)

    this.notesLayer = document.createElement('div')
    this.notesLayer.className = 'proll-notes'
    this.notesLayer.style.left = `${KEYS_W}px`
    this.noteEls.clear()
    for (const note of clip.notes) this.notesLayer.appendChild(this.noteEl(note))
    if (this.app.track(this.trackId)?.kind === 'voice') {
      const layer = this.notesLayer
      const update = (): void => {
        layer.querySelectorAll('.proll-syllable').forEach(el => el.remove())
        const syllables = sungSyllables(clip.id)
        if (!syllables) return
        const notes = [...clip.notes].filter(n => n.start < clip.length - 1e-6).sort((a, b) => a.start - b.start || b.pitch - a.pitch)
        let previous = -Infinity
        let index = 0
        for (const note of notes) {
          if (note.start - previous < 1e-6) continue
          previous = note.start
          const text = syllables[index++]
          const el = this.noteEls.get(note)
          if (text && el) {
            const label = document.createElement('span')
            label.className = 'proll-syllable'
            label.textContent = text
            el.appendChild(label)
          }
        }
      }
      update()
      const stop = onVoiceChange(() => {
        if (!layer.isConnected) stop()
        else update()
      })
    }
    inner.appendChild(this.notesLayer)

    this.scroller.appendChild(inner)
    this.el.appendChild(this.scroller)
    this.el.appendChild(this.buildVelLane())
    const scroller = this.scroller
    this.restoringScroll = true
    const restoreScroll = (): void => {
      if (this.scroller !== scroller) return
      scroller.scrollTop = this.scrollTop
      scroller.scrollLeft = this.scrollLeft
      this.velViewport.scrollLeft = scroller.scrollLeft
      this.restoringScroll = false
    }
    scroller.addEventListener('scroll', () => {
      if (this.scroller !== scroller || this.restoringScroll) return
      this.scrollTop = scroller.scrollTop
      this.scrollLeft = scroller.scrollLeft
      this.velViewport.scrollLeft = scroller.scrollLeft
    })
    if (this.el.isConnected) restoreScroll()
    else requestAnimationFrame(restoreScroll)
  }

  // ---------- toolbar ----------

  private buildToolbar(): HTMLElement {
    const bar = document.createElement('div')
    bar.className = 'proll-bar'

    const mk = (track: string, text: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = document.createElement('button')
      b.dataset.track = track
      b.type = 'button'
      b.className = 'seg-btn'
      b.textContent = text
      b.title = title
      b.addEventListener('click', fn)
      return b
    }

    const label = document.createElement('span')
    label.className = 'proll-bar-label'
    label.textContent = t('Grid')
    const grid = document.createElement('select')
    grid.dataset.track = 'clip.note_grid'
    grid.className = 'seg-select'
    for (const [text, val] of [['1/4', '1'], ['1/8', '0.5'], ['1/16', '0.25'], ['1/32', '0.125']] as const) {
      const o = document.createElement('option')
      o.value = val
      o.textContent = text
      if (Number(val) === this.gridBeats) o.selected = true
      grid.appendChild(o)
    }
    grid.title = t('Grid: where notes snap when you draw, move or resize them, and what Quantize snaps to')
    grid.addEventListener('change', () => {
      this.gridBeats = Number(grid.value)
      const lines = this.el.querySelector<HTMLElement>('.proll-grid')
      if (lines) this.gridLines(lines)
    })

    const swing = document.createElement('select')
    swing.dataset.track = 'clip.quantize_swing'
    swing.className = 'seg-select'
    swing.title = t('Swing: delay off-beats toward a triplet groove when you quantize')
    for (const [text, val] of [[t('Straight'), '0'], [t('Swing 25%'), '0.25'], [t('Swing 50%'), '0.5'], [t('Swing 75%'), '0.75']] as const) {
      const o = document.createElement('option')
      o.value = val
      o.textContent = text
      if (Number(val) === this.swing) o.selected = true
      swing.appendChild(o)
    }
    swing.addEventListener('change', () => {
      this.swing = Number(swing.value)
    })

    bar.appendChild(label)
    bar.appendChild(grid)
    bar.appendChild(swing)
    bar.appendChild(mk('clip.quantize', t('Quantize'), t('Snap every note start to the grid (with the chosen swing)'), () => {
      if (this.clip) this.app.quantizeClip(this.trackId, this.clip.id, this.gridBeats, this.swing)
    }))
    bar.appendChild(mk('clip.humanize', t('Humanize'), t('Add subtle timing and velocity variation'), () => {
      if (this.clip) this.app.humanizeClip(this.trackId, this.clip.id)
    }))
    bar.appendChild(mk('clip.repeat', t('Repeat x2'), t('Double the clip and tile its notes into the new half'), () => {
      if (this.clip) this.app.repeatClip(this.trackId, this.clip.id)
    }))
    for (const [text, semi] of [['-12', -12], ['-1', -1], ['+1', 1], ['+12', 12]] as const) {
      bar.appendChild(mk('clip.transpose', text, semi > 0 ? (semi > 1 ? t('Transpose up {n} semitones (selection if any, else all)', { n: Math.abs(semi) }) : t('Transpose up {n} semitone (selection if any, else all)', { n: Math.abs(semi) })) : (semi < -1 ? t('Transpose down {n} semitones (selection if any, else all)', { n: Math.abs(semi) }) : t('Transpose down {n} semitone (selection if any, else all)', { n: Math.abs(semi) })), () => {
        if (!this.clip) return
        if (this.selection.size > 0) {
          this.app.checkpoint('transpose selection')
          for (const n of this.selection) n.pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, n.pitch + semi))
          this.app.emit('clips')
          this.render()
        } else {
          this.app.transposeClip(this.trackId, this.clip.id, semi)
        }
      }))
    }
    const hint = document.createElement('span')
    hint.className = 'proll-bar-hint'
    hint.textContent = this.hintText()
    this.hintEl = hint
    bar.appendChild(hint)
    return bar
  }

  // ---------- velocity lane ----------

  private buildVelLane(): HTMLElement {
    const lane = document.createElement('div')
    lane.className = 'proll-vel'
    const tag = document.createElement('span')
    tag.className = 'proll-vel-tag'
    tag.textContent = t('VEL')
    lane.appendChild(tag)

    this.velViewport = document.createElement('div')
    this.velViewport.className = 'proll-vel-viewport'
    const inner = document.createElement('div')
    inner.className = 'proll-vel-inner'
    inner.style.width = `${KEYS_W + (this.clip?.length ?? 0) * PPB}px`
    this.velBars = document.createElement('div')
    this.velBars.className = 'proll-vel-bars'
    this.velBars.style.left = `${KEYS_W}px`
    for (const note of this.clip?.notes ?? []) this.velBars.appendChild(this.velBarEl(note))
    inner.appendChild(this.velBars)
    this.velViewport.appendChild(inner)
    lane.appendChild(this.velViewport)
    return lane
  }

  private velBarEl(note: Note): HTMLElement {
    const bar = document.createElement('div')
    bar.className = 'proll-vel-bar'
    const place = (): void => {
      bar.style.left = `${note.start * PPB}px`
      bar.style.height = `${Math.max(2, note.vel * (VEL_H - 8))}px`
    }
    place()
    let dragging = false
    let touched = false
    bar.addEventListener('pointerdown', e => {
      e.preventDefault()
      dragging = true
      touched = false
      try {
        bar.setPointerCapture(e.pointerId)
      } catch {
        // synthetic
      }
    })
    bar.addEventListener('pointermove', e => {
      if (!dragging) return
      if (!touched) {
        touched = true
        this.app.checkpoint(`velocity ${this.clip?.id ?? ''}`)
      }
      const rect = this.velViewport.getBoundingClientRect()
      const frac = 1 - (e.clientY - rect.top - 4) / (VEL_H - 8)
      note.vel = Math.min(1, Math.max(0.05, frac))
      place()
    })
    const up = (e: PointerEvent): void => {
      if (dragging && touched && e.type === 'pointerup') featureUse('note', 'velocity', e.pointerType === 'touch' ? 'touch' : 'drag')
      if (dragging && touched) this.app.emit('clips')
      dragging = false
    }
    bar.addEventListener('pointerup', up)
    bar.addEventListener('pointercancel', up)
    return bar
  }

  private scrollToContent(): void {
    const clip = this.clip
    if (!clip) return
    const target = clip.notes.length
      ? Math.max(...clip.notes.map(n => n.pitch))
      : 72
    this.scroller.scrollTop = (PITCH_MAX - target) * KEY_H - 60
    this.scroller.scrollLeft = 0
    this.scrollTop = this.scroller.scrollTop
    this.scrollLeft = 0
    this.velViewport.scrollLeft = 0
  }

  /** Beat lines, a line at each Grid step, and octave bands. */
  private gridLines(grid: HTMLElement): void {
    grid.style.backgroundSize = `${PPB}px ${KEY_H * 12}px, ${PPB * this.gridBeats}px ${KEY_H}px, 100% ${KEY_H * 12}px`
  }

  /** The beat (floored to `snap`, by default the Grid menu's value) and the pitch under the pointer. */
  private posOf(e: PointerEvent, snap = this.gridBeats): { beat: number; pitch: number } {
    const rect = this.notesLayer.getBoundingClientRect()
    const beat = Math.max(0, Math.floor((e.clientX - rect.left) / PPB / snap + 1e-9) * snap)
    const pitch = PITCH_MAX - Math.floor((e.clientY - rect.top) / KEY_H)
    return { beat, pitch: Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch)) }
  }

  private audition(pitch: number): void {
    this.app.ensureAudio().noteOn(this.trackId, pitch, 0.8)
    setTimeout(() => this.app.song?.noteOff(this.trackId, pitch), 180)
  }

  // draw a new note by pressing on empty grid and dragging right;
  // shift-drag sweeps a marquee selection instead
  private bindGrid(grid: HTMLElement): void {
    let drawStartX = 0
    let drawStartY = 0
    let draft: Note | null = null
    let draftEl: HTMLElement | null = null
    let marqueeFrom: { beat: number; pitch: number } | null = null
    let marqueeEl: HTMLElement | null = null
    grid.addEventListener('pointerdown', e => {
      e.preventDefault()
      this.el.focus()
      this.app.lastPick = 'notes'
      const clip = this.clip
      if (!clip) return
      try {
        grid.setPointerCapture(e.pointerId)
      } catch {
        // synthetic
      }
      const { beat, pitch } = this.posOf(e)
      if (e.shiftKey) {
        marqueeFrom = this.posOf(e, SNAP)
        marqueeEl = document.createElement('div')
        marqueeEl.className = 'proll-marquee'
        this.notesLayer.appendChild(marqueeEl)
        return
      }
      this.selection.clear()
      this.markSelection()
      if (beat >= clip.length) return
      drawStartX = e.clientX
      drawStartY = e.clientY
      draft = { start: beat, dur: Math.min(this.gridBeats, clip.length - beat), pitch, vel: 0.8 }
      draftEl = this.noteEl(draft)
      this.notesLayer.appendChild(draftEl)
    })
    grid.addEventListener('pointermove', e => {
      if (marqueeFrom && marqueeEl) {
        const to = this.posOf(e, SNAP)
        const b0 = Math.min(marqueeFrom.beat, to.beat)
        const b1 = Math.max(marqueeFrom.beat, to.beat) + SNAP
        const p0 = Math.min(marqueeFrom.pitch, to.pitch)
        const p1 = Math.max(marqueeFrom.pitch, to.pitch)
        marqueeEl.style.left = `${b0 * PPB}px`
        marqueeEl.style.width = `${(b1 - b0) * PPB}px`
        marqueeEl.style.top = `${(PITCH_MAX - p1) * KEY_H}px`
        marqueeEl.style.height = `${(p1 - p0 + 1) * KEY_H}px`
        return
      }
      if (!draft || !draftEl || !this.clip) return
      const { beat } = this.posOf(e)
      if (beat === draft.start) return
      const dur = Math.max(this.gridBeats, beat + this.gridBeats - draft.start)
      draft.dur = Math.min(dur, this.clip.length - draft.start)
      draftEl.style.width = `${draft.dur * PPB - 1}px`
    })
    const up = (e: PointerEvent): void => {
      if (marqueeFrom && this.clip) {
        const to = this.posOf(e, SNAP)
        const b0 = Math.min(marqueeFrom.beat, to.beat)
        const b1 = Math.max(marqueeFrom.beat, to.beat) + SNAP
        const p0 = Math.min(marqueeFrom.pitch, to.pitch)
        const p1 = Math.max(marqueeFrom.pitch, to.pitch)
        this.selection.clear()
        for (const n of this.clip.notes) {
          if (n.start < b1 && n.start + n.dur > b0 && n.pitch >= p0 && n.pitch <= p1) this.selection.add(n)
        }
        featureUse('selection', 'set', e.pointerType === 'touch' ? 'touch' : 'drag')
        marqueeEl?.remove()
        marqueeFrom = null
        marqueeEl = null
        this.render()
        return
      }
      if (!draft || !this.clip) return
      featureUse('note', 'draw', e.pointerType === 'touch' ? 'touch' : Math.hypot(e.clientX - drawStartX, e.clientY - drawStartY) > 3 ? 'drag' : 'click')
      this.app.checkpoint('add note', false)
      this.clip.notes.push(draft)
      trackOnce('first_note')
      this.audition(draft.pitch)
      draft = null
      draftEl = null
      this.app.emit('clips')
      this.render()
    }
    grid.addEventListener('pointerup', up)
    grid.addEventListener('pointercancel', () => {
      draftEl?.remove()
      marqueeEl?.remove()
      draft = null
      draftEl = null
      marqueeFrom = null
      marqueeEl = null
    })
  }

  private voiceLine(): Note[] {
    if (!this.clip) return []
    const notes = [...this.clip.notes].filter(n => n.start < this.clip!.length - 1e-6).sort((a, b) => a.start - b.start || b.pitch - a.pitch)
    return notes.filter((n, i) => i === 0 || n.start - notes[i - 1].start >= 1e-6)
  }

  private async changeLyric(index: number, value: string, action: 'set' | 'hold' | 'unhold'): Promise<void> {
    const clip = this.clip
    const track = this.app.track(this.trackId)
    if (!clip || !track) return
    const sources = voiceSources(clip.id) ?? []
    const source = sources[index]
    const target = track.clips.find(c => c.id === (source?.clipId ?? clip.id))
    if (!target) return
    const text = target.lyrics ?? ''
    let labels: string[] = []
    const chain: string[][] = []
    if (source?.src.kind === 'syllable') {
      const word = lyricWords(text)[source.src.word]
      if (!word) return
      const { syllablesForWords } = await import('../voice/renderer')
      const labelsOf = async (w: { start: number; end: number }): Promise<string[]> => {
        const syllables = await syllablesForWords(text.slice(w.start, w.end).replace(/_/g, '-'), track.voice?.lang)
        return tidySyllableLabels(syllables.map(s => s.text), syllables.map(s => s.wordEnd))
      }
      labels = await labelsOf(word)
      // a note shared through "+" covers the first syllable of each joined word
      if (source.src.index === labels.length - 1) {
        for (const w of plusWords(text, source.src.word)) {
          const joined = await labelsOf(w)
          chain.push(joined)
          if (joined.length !== 1) break
        }
      }
    }
    if ((target.lyrics ?? '') !== text) return
    const src: SlotSource | null = source?.src ?? null
    const gap = source ? 0 : sources.slice(0, index).reverse().findIndex(s => s !== null)
    const missing = source ? 0 : gap < 0 ? index : gap
    const empty = !text.trim()
    const next = action === 'hold' || (action === 'set' && (value.trim() === '_' || value.trim() === '~'))
      ? holdLyric(text, src, labels, missing, empty, track.voice?.lyricRules ?? 1)
      : editLyric(text, src, labels, action === 'unhold' ? '' : value, missing, empty, chain, track.voice?.lyricRules ?? 1)
    this.app.setClipLyrics(this.trackId, target.id, next, false)
  }

  private editLabel(index: number): void {
    const note = this.voiceLine()[index]
    const label = note && this.noteEls.get(note)?.querySelector<HTMLElement>('.proll-syllable')
    if (!label) return
    const input = document.createElement('input')
    input.dataset.track = 'voice.syllable'
    input.className = 'proll-syllable-input'
    input.setAttribute('aria-label', t('Note syllable'))
    input.value = label.textContent ?? ''
    label.replaceChildren(input)
    input.focus()
    input.select()
    let finished = false
    const finish = (keep: boolean, next?: number): void => {
      if (finished) return
      finished = true
      const changed = keep && input.value !== (sungSyllables(this.clip?.id ?? '')?.[index] ?? '')
      const value = input.value
      label.textContent = input.value
      const done = changed ? this.changeLyric(index, value, 'set') : Promise.resolve()
      if (next !== undefined) void done.then(() => {
        const open = (): void => { if (this.el.isConnected) this.editLabel(next) }
        if (!changed) open()
        else {
          const stop = onVoiceChange(() => {
            if (sungSyllables(this.clip?.id ?? '')) { stop(); open() }
          })
          setTimeout(stop, 10000)
        }
      })
    }
    input.addEventListener('pointerdown', e => e.stopPropagation())
    input.addEventListener('keydown', e => {
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); label.textContent = sungSyllables(this.clip?.id ?? '')?.[index] ?? '' }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true, index + (e.shiftKey ? -1 : 1)) }
    })
    input.addEventListener('blur', () => finish(true))
  }

  private openMenu(note: Note, x: number, y: number): void {
    this.menu?.remove()
    const clip = this.clip
    const track = this.app.track(this.trackId)
    if (!clip || !track) return
    const index = this.voiceLine().indexOf(note)
    if (index < 0) return
    const earlier = track.clips.some(c => c.start < clip.start && c.notes.some(n => n.start < c.length - 1e-6))
    const state = lyricMenuState(index > 0 || earlier, voiceSources(clip.id)?.[index]?.src ?? null)
    const menu = document.createElement('div')
    this.menu = menu
    menu.className = 'proll-menu'
    menu.setAttribute('role', 'menu')
    menu.style.left = `${x}px`
    menu.style.top = `${y}px`
    const close = (): void => { menu.remove(); if (this.menu === menu) this.menu = null; document.removeEventListener('pointerdown', outside, true) }
    const outside = (e: Event): void => { if (!menu.contains(e.target as Node)) close() }
    for (const [text, enabled, action] of [[t('Hold the syllable before'), state.hold, 'hold'], [t('Sing the next syllable here'), state.unhold, 'unhold']] as const) {
      const button = document.createElement('button')
      button.dataset.track = 'menu.lyric_' + action
      button.type = 'button'
      button.className = 'seg-btn'
      button.setAttribute('role', 'menuitem')
      button.disabled = !enabled
      button.textContent = text
      button.addEventListener('click', () => { close(); void this.changeLyric(index, '', action) })
      menu.appendChild(button)
    }
    menu.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); close(); this.el.focus() }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        if (buttons.length) buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus()
      }
      e.stopPropagation()
    })
    document.body.appendChild(menu)
    document.addEventListener('pointerdown', outside, true)
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }

  private noteEl(note: Note): HTMLElement {
    const el = document.createElement('div')
    el.className = 'proll-note'
    this.noteEls.set(note, el)
    if (this.selection.has(note)) el.classList.add('proll-note-sel')
    const place = (): void => {
      el.style.left = `${note.start * PPB}px`
      el.style.top = `${(PITCH_MAX - note.pitch) * KEY_H}px`
      el.style.width = `${note.dur * PPB - 1}px`
      el.style.height = `${KEY_H - 1}px`
    }
    place()
    const grip = document.createElement('div')
    grip.className = 'proll-note-grip'
    el.appendChild(grip)

    let mode: 'move' | 'size' | null = null
    let group: Map<Note, { start: number; pitch: number }> | null = null
    let touched = false
    let downOnLabel = false
    let start = { beat: 0, pitch: 0 }
    let orig = { start: 0, pitch: 0, dur: 0 }
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (e.target as HTMLElement).classList.contains('proll-syllable-input')) return
      e.preventDefault()
      e.stopPropagation()
      this.el.focus()
      this.app.lastPick = 'notes'
      if (e.shiftKey) {
        // shift-click toggles membership
        if (this.selection.has(note)) this.selection.delete(note)
        else this.selection.add(note)
        this.render()
        return
      }
      // a plain press picks just this note, so Delete, Cmd/Ctrl C and D act on it; a press on one of
      // several picked notes keeps them all, so a drag moves them together (a click without moving picks it alone)
      if (!this.selection.has(note)) {
        this.selection.clear()
        this.selection.add(note)
        this.markSelection()
        featureUse('selection', 'set', e.pointerType === 'touch' ? 'touch' : 'click')
      }
      mode = e.target === grip ? 'size' : 'move'
      downOnLabel = (e.target as HTMLElement).classList.contains('proll-syllable')
      touched = false
      start = this.posOf(e)
      orig = { start: note.start, pitch: note.pitch, dur: note.dur }
      // dragging a selected note moves the whole selection
      group = this.selection.has(note) && this.selection.size > 1
        ? new Map([...this.selection].map(n => [n, { start: n.start, pitch: n.pitch }]))
        : null
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        // synthetic
      }
    })
    el.addEventListener('pointermove', e => {
      if (!mode || !this.clip) return
      const pos = this.posOf(e)
      if (!touched && (pos.beat !== start.beat || pos.pitch !== start.pitch)) {
        touched = true
        this.app.checkpoint(`edit note ${this.clip.id}`, false)
      }
      if (mode === 'move') {
        const dBeat = pos.beat - start.beat
        const dPitch = pos.pitch - start.pitch
        if (group) {
          for (const [n, o] of group) {
            n.start = Math.min(this.clip.length - n.dur, Math.max(0, o.start + dBeat))
            n.pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, o.pitch + dPitch))
          }
          this.placeAll()
        } else {
          note.start = Math.min(this.clip.length - note.dur, Math.max(0, orig.start + dBeat))
          note.pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, orig.pitch + dPitch))
          place()
        }
      } else {
        note.dur = Math.min(this.clip.length - note.start, Math.max(Math.min(this.gridBeats, orig.dur), orig.dur + pos.beat - start.beat))
        place()
      }
    })
    const up = (e: PointerEvent): void => {
      if (!mode) return
      if (touched && e.type === 'pointerup') featureUse('note', mode === 'move' ? 'move' : 'resize', e.pointerType === 'touch' ? 'touch' : 'drag')
      const pitchChanged = note.pitch !== orig.pitch
      const wasGroup = group !== null
      mode = null
      group = null
      if (wasGroup && !touched && e.type === 'pointerup') {
        this.selection.clear()
        this.selection.add(note)
        this.markSelection()
      }
      if (pitchChanged && !wasGroup) this.audition(note.pitch)
      if (touched) this.app.emit('clips')
      if (wasGroup && touched) this.render()
    }
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    // the note holds the pointer while pressed, so a click on its syllable label arrives here
    el.addEventListener('click', e => {
      if (e.detail > 1) clearTimeout(this.clickTimer)
      if (!downOnLabel || touched || e.detail !== 1 || (e.target as HTMLElement).tagName === 'INPUT') return
      clearTimeout(this.clickTimer)
      this.clickTimer = setTimeout(() => this.editLabel(this.voiceLine().indexOf(note)), 300)
    })
    el.addEventListener('contextmenu', e => {
      if (this.app.track(this.trackId)?.kind !== 'voice') return
      e.preventDefault()
      e.stopPropagation()
      this.openMenu(note, e.clientX, e.clientY)
    })
    el.addEventListener('dblclick', e => {
      clearTimeout(this.clickTimer)
      e.stopPropagation()
      if (!this.clip) return
      featureUse('note', 'delete', 'click')
      this.app.checkpoint('delete note', false)
      const i = this.clip.notes.indexOf(note)
      if (i !== -1) this.clip.notes.splice(i, 1)
      this.selection.delete(note)
      this.app.emit('clips')
      this.render()
    })
    return el
  }
}
