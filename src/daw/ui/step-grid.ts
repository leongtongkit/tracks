import { t } from '../../i18n/i18n'
import { frameDue } from '../light-mode'
// Drum step grid: one row per drum sound, 16 sixteenth-note steps per bar.
// Click a step to switch a hit on or off; click a row name to hear that drum.
// Edits go straight into the clip's notes, so the piano roll shows the same beat.

import { STEP_COUNT } from '../../sequencer/sequencer'
import type { DawApp } from '../daw-app'
import type { Clip } from '../project'
import { track, trackOnce } from '../analytics'
import { drumRows, fillRow, isStepOn, nextChance, pageCount, setStepChance, stepAtBeat, stepChance, stepInClip, toggleStep } from '../step-grid'

export class StepGrid {
  readonly el: HTMLElement
  private readonly app: DawApp
  private trackId = ''
  private clip: Clip | null = null
  private builtKey = ''
  private page = 0
  private cells: HTMLButtonElement[][] = [] // [row][step]
  private readonly rows = drumRows()
  private lit: { page: number; step: number } | null = null
  private running = false
  private scrollTop = 0
  private chanceMode = false
  private pop: HTMLElement | null = null
  private popClose: (() => void) | null = null
  private pattern = { hits: 4, steps: 16, turn: 0 }

  constructor(app: DawApp) {
    this.app = app
    this.el = document.createElement('div')
    this.el.className = 'sgrid'
  }

  show(trackId: string, clip: Clip): void {
    if (this.clip?.id !== clip.id || this.trackId !== trackId) this.page = 0
    this.trackId = trackId
    this.clip = clip
    this.page = Math.min(this.page, pageCount(clip.length) - 1)
    const key = `${trackId}:${clip.id}:${clip.length}:${this.page}`
    if (key !== this.builtKey || !this.cells.length) this.build(key)
    else this.refresh()
    this.startPlayhead()
  }

  private build(key: string): void {
    const clip = this.clip
    if (!clip) return
    const old = this.el.querySelector('.sgrid-scroll')
    if (old) this.scrollTop = old.scrollTop
    this.builtKey = key
    this.closePattern()
    this.el.innerHTML = ''
    this.cells = []
    this.lit = null

    const pages = pageCount(clip.length)
    const bar = document.createElement('div')
    bar.className = 'sgrid-bar'
    const hint = document.createElement('span')
    hint.className = 'sgrid-hint'
    hint.textContent = t('Click a square to add or remove a hit. Click a name to hear it.')
    bar.appendChild(hint)
    if (pages > 1) {
      const label = document.createElement('span')
      label.className = 'sgrid-bar-label'
      label.textContent = t('Bar')
      bar.appendChild(label)
      for (let p = 0; p < pages; p++) {
        const b = document.createElement('button')
        b.dataset.track = 'clip.step_bar'
        b.type = 'button'
        b.className = 'seg-btn'
        b.textContent = String(p + 1)
        b.title = t('Show bar {bar} of this clip', { bar: p + 1 })
        b.setAttribute('aria-label', t('Show bar {bar}', { bar: p + 1 }))
        b.classList.toggle('seg-on', p === this.page)
        b.addEventListener('click', () => {
          this.page = p
          this.show(this.trackId, clip)
        })
        bar.appendChild(b)
      }
    }
    const chance = document.createElement('button')
    chance.dataset.track = 'clip.step_chance_mode'
    chance.type = 'button'
    chance.className = 'seg-btn'
    chance.textContent = t('Chance')
    chance.title = t('Click a lit square to cycle its chance: 100%, 75%, 50%, 25%')
    chance.setAttribute('aria-pressed', String(this.chanceMode))
    chance.classList.toggle('seg-on', this.chanceMode)
    chance.addEventListener('click', () => {
      this.chanceMode = !this.chanceMode
      chance.setAttribute('aria-pressed', String(this.chanceMode))
      chance.classList.toggle('seg-on', this.chanceMode)
    })
    bar.appendChild(chance)
    this.el.appendChild(bar)

    const scroll = document.createElement('div')
    scroll.className = 'sgrid-scroll'
    const grid = document.createElement('div')
    grid.className = 'sgrid-grid sgrid-grid-wide'
    this.rows.forEach(({ pitch, label }, r) => {
      const name = document.createElement('button')
      name.dataset.track = 'clip.step_audition'
      name.type = 'button'
      name.className = 'sgrid-name'
      name.textContent = label
      name.title = t('Click to hear {label}', { label })
      name.addEventListener('click', () => this.audition(pitch))
      const head = document.createElement('div')
      head.className = 'sgrid-rowhead'
      head.appendChild(name)
      const pat = document.createElement('button')
      pat.dataset.track = 'clip.step_pattern'
      pat.type = 'button'
      pat.className = 'sgrid-pat'
      pat.textContent = t('Pattern')
      pat.title = t('Fill {label} with an even rhythm', { label })
      pat.addEventListener('click', () => this.openPattern(pat, pitch))
      head.appendChild(pat)
      grid.appendChild(head)
      const rowCells: HTMLButtonElement[] = []
      for (let s = 0; s < STEP_COUNT; s++) {
        const cell = document.createElement('button')
        cell.dataset.track = 'clip.step_toggle'
        cell.type = 'button'
        cell.className = 'seq-cell sgrid-cell'
        if (s % 4 === 0) cell.classList.add('seq-beat', 'sgrid-group')
        if (s % 4 === 0 && s > 0) cell.classList.add('sgrid-group-gap')
        const free = stepInClip(clip.length, this.page, s)
        if (!free) {
          cell.disabled = true
          cell.classList.add('sgrid-past')
        } else {
          cell.addEventListener('click', () => this.toggle(r, s))
        }
        cell.setAttribute('aria-label', t('{label}, bar {bar}, step {step}', { label, bar: this.page + 1, step: s + 1 }))
        grid.appendChild(cell)
        rowCells.push(cell)
      }
      this.cells.push(rowCells)
    })
    scroll.appendChild(grid)
    this.el.appendChild(scroll)
    this.refresh()
    const restore = (): void => {
      scroll.scrollTop = this.scrollTop
    }
    if (this.el.isConnected) restore()
    else requestAnimationFrame(restore)
  }

  // sync every cell's on/off state from the clip's notes
  private refresh(): void {
    const clip = this.clip
    if (!clip) return
    this.rows.forEach(({ pitch }, r) => {
      for (let s = 0; s < STEP_COUNT; s++) {
        const on = isStepOn(clip.notes, pitch, this.page, s)
        const cell = this.cells[r][s]
        cell.classList.toggle('seq-on', on)
        cell.setAttribute('aria-pressed', String(on))
        const chance = on ? stepChance(clip.notes, pitch, this.page, s) : 1
        if (chance < 1) {
          cell.dataset.chance = String(chance)
          cell.style.opacity = String(Math.round((0.35 + 0.65 * chance) * 100) / 100)
          cell.title = t('Chance {percent}%', { percent: Math.round(chance * 100) })
        } else {
          delete cell.dataset.chance
          cell.style.opacity = ''
          cell.removeAttribute('title')
        }
      }
    })
  }

  private toggle(row: number, step: number): void {
    const clip = this.clip
    if (!clip) return
    const { pitch } = this.rows[row]
    if (this.chanceMode && isStepOn(clip.notes, pitch, this.page, step)) {
      const chance = nextChance(stepChance(clip.notes, pitch, this.page, step))
      this.app.checkpoint('step chance', false)
      clip.notes = setStepChance(clip.notes, pitch, this.page, step, chance)
      track('step_chance_set', { chance })
      this.refresh()
      this.app.emit('clips')
      return
    }
    const out = toggleStep(clip.notes, pitch, this.page, step, clip.length)
    if (out.result === 'none') return
    this.app.checkpoint(out.result === 'added' ? 'add drum hit' : 'remove drum hit', false)
    clip.notes = out.notes
    if (out.result === 'added') {
      trackOnce('first_note')
      this.audition(pitch)
    }
    this.refresh()
    this.app.emit('clips')
  }

  // small popover under a row's Pattern button: Hits, Steps, Turn and Fill
  private openPattern(anchor: HTMLElement, pitch: number): void {
    const reopen = this.pop !== null && this.pop.dataset.pitch === String(pitch)
    this.closePattern()
    if (reopen) return
    const pop = document.createElement('div')
    pop.className = 'sgrid-pop'
    pop.dataset.pitch = String(pitch)
    pop.setAttribute('role', 'dialog')
    pop.setAttribute('aria-label', t('Pattern'))
    const fields: Record<'hits' | 'steps' | 'turn', HTMLInputElement> = {} as never
    for (const [name, label] of [['hits', t('Hits')], ['steps', t('Steps')], ['turn', t('Turn')]] as const) {
      const wrap = document.createElement('label')
      wrap.className = 'sgrid-pop-field'
      wrap.append(label)
      const input = document.createElement('input')
      input.dataset.track = `clip.step_pattern_${name}`
      input.type = 'number'
      input.step = '1'
      input.value = String(this.pattern[name])
      wrap.appendChild(input)
      pop.appendChild(wrap)
      fields[name] = input
    }
    const whole = (input: HTMLInputElement, lo: number, hi: number): number => {
      const v = Math.round(Number(input.value))
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo
    }
    const fill = document.createElement('button')
    fill.dataset.track = 'clip.step_pattern_fill'
    fill.type = 'button'
    fill.className = 'seg-btn seg-on'
    fill.textContent = t('Fill')
    fill.addEventListener('click', () => {
      const clip = this.clip
      if (!clip) return
      const steps = whole(fields.steps, 1, STEP_COUNT)
      const hits = whole(fields.hits, 0, steps)
      const turn = whole(fields.turn, 0, steps - 1)
      this.pattern = { hits, steps, turn }
      this.app.checkpoint('fill drum row', false)
      clip.notes = fillRow(clip.notes, pitch, this.page, clip.length, hits, steps, turn)
      track('drum_pattern_fill', { hits, steps, turn })
      if (hits > 0) trackOnce('first_note')
      this.closePattern()
      this.refresh()
      this.app.emit('clips')
    })
    pop.appendChild(fill)
    this.el.appendChild(pop)
    // under the button, or above it when the lower rows leave no room; never past the grid's edges
    const a = anchor.getBoundingClientRect()
    const host = this.el.getBoundingClientRect()
    const w = pop.offsetWidth, h = pop.offsetHeight
    pop.style.left = `${Math.max(0, Math.min(a.left - host.left, host.width - w))}px`
    const below = a.bottom - host.top + 2
    pop.style.top = `${Math.max(0, below + h <= host.height ? below : a.top - host.top - h - 2)}px`
    this.pop = pop
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        this.closePattern()
      }
    }
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Node
      if (!pop.contains(target) && !anchor.contains(target)) this.closePattern()
    }
    const scroller = this.el.querySelector('.sgrid-scroll')
    const onScroll = (): void => this.closePattern()
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    scroller?.addEventListener('scroll', onScroll)
    this.popClose = () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
      scroller?.removeEventListener('scroll', onScroll)
    }
  }

  private closePattern(): void {
    this.popClose?.()
    this.popClose = null
    this.pop?.remove()
    this.pop = null
  }

  private audition(pitch: number): void {
    this.app.ensureAudio().noteOn(this.trackId, pitch, 0.9)
  }

  // one frame loop moves a CSS class between columns; nothing is rebuilt
  private startPlayhead(): void {
    if (this.running) return
    this.running = true
    let lastDraw = -Infinity
    const tick = (): void => {
      if (!this.el.isConnected) {
        this.running = false
        this.setLit(null)
        return
      }
      const now = performance.now()
      if (!frameDue(now, lastDraw, 66)) {
        requestAnimationFrame(tick)
        return
      }
      lastDraw = now
      const clip = this.clip
      let pos: { page: number; step: number } | null = null
      if (clip && this.app.transport.playing) {
        pos = stepAtBeat(clip.length, this.app.transport.positionBeat() - clip.start)
        if (pos && pos.page !== this.page) pos = null
      }
      this.setLit(pos)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }

  private setLit(pos: { page: number; step: number } | null): void {
    if (this.lit?.step === pos?.step && this.lit?.page === pos?.page) return
    if (this.lit) for (const row of this.cells) row[this.lit.step]?.classList.remove('sgrid-head')
    this.lit = pos
    if (pos) for (const row of this.cells) row[pos.step]?.classList.add('sgrid-head')
  }
}
