import { t } from '../../i18n/i18n'
import { featureUse } from '../analytics'
// Tiny drag-strip value control for mixer rows: drag vertically (Shift = fine), scroll, or focus it and
// use the arrow keys (Shift = fine, Home resets); double-click to reset. With `typed`, a focused chip
// also takes a typed number. Reads like an LED chip, costs almost no space.

export interface MiniDialOpts {
  label: string
  track?: string
  get(): number
  set(v: number): void
  min: number
  max: number
  reset: number
  fmt(v: number): string
  /** a digit or Enter on the focused chip opens a box to type the value in */
  typed?: boolean
  /** called when a finished change should be published; with it, `set` only mutates
   *  (drag moves call set repeatedly, commit once at gesture end), so a set that
   *  rebuilds the panel cannot kill its own drag */
  commit?(): void
}

/** Share of the range one pixel of drag, one wheel notch and one arrow press move (the big knob's). */
const DRAG = 1 / 150
const DRAG_FINE = 1 / 900
const WHEEL = 0.03
const WHEEL_FINE = 0.005
const KEY = 0.02
const KEY_FINE = 0.005

export function miniDial(opts: MiniDialOpts): HTMLElement {
  const el = document.createElement('div')
  el.className = 'mini-dial'
  el.title = opts.typed
    ? t('{label}: drag up/down (Shift for fine steps), scroll, use the arrow keys, or click and type a number; double-click to reset', { label: opts.label })
    : t('{label}: drag up/down (Shift for fine steps), scroll, or use the arrow keys; double-click to reset', { label: opts.label })
  const label = document.createElement('span')
  label.textContent = opts.label
  const chip = document.createElement('output')
  chip.className = 'mini-dial-chip'
  chip.tabIndex = 0
  chip.setAttribute('role', 'slider')
  chip.setAttribute('aria-label', opts.label)
  chip.setAttribute('aria-valuemin', String(opts.min))
  chip.setAttribute('aria-valuemax', String(opts.max))
  if (opts.track) { chip.dataset.track = opts.track; chip.dataset.trackDrag = 'dial' }
  el.appendChild(label)
  el.appendChild(chip)

  const range = opts.max - opts.min
  const clamp = (v: number): number => Math.min(opts.max, Math.max(opts.min, v))
  const render = (): void => {
    const v = opts.get()
    chip.textContent = opts.fmt(v)
    chip.setAttribute('aria-valuenow', String(v))
    chip.setAttribute('aria-valuetext', chip.textContent)
  }
  const change = (v: number, done: boolean): void => {
    opts.set(clamp(v))
    render()
    if (done && opts.commit) opts.commit()
  }
  render()

  // the drag keeps its own value, so steps smaller than what the value rounds to still add up
  let dragId: number | null = null
  let lastY = 0
  let dragValue = 0
  chip.addEventListener('pointerdown', e => {
    e.preventDefault()
    chip.focus({ preventScroll: true })
    dragId = e.pointerId
    lastY = e.clientY
    dragValue = opts.get()
    try {
      chip.setPointerCapture(e.pointerId)
    } catch {
      // synthetic events
    }
  })
  chip.addEventListener('pointermove', e => {
    if (dragId !== e.pointerId) return
    const dy = lastY - e.clientY
    lastY = e.clientY
    if (!dy) return
    dragged = true
    dragValue = clamp(dragValue + dy * range * (e.shiftKey ? DRAG_FINE : DRAG))
    change(dragValue, false)
  })
  let dragged = false
  const end = (e: PointerEvent): void => {
    if (dragId !== e.pointerId) return
    dragId = null
    if (dragged) { dragged = false; opts.commit?.() }
  }
  chip.addEventListener('pointerup', end)
  chip.addEventListener('pointercancel', end)
  chip.addEventListener('lostpointercapture', end)
  chip.addEventListener('dblclick', () => change(opts.reset, true))
  chip.addEventListener('wheel', e => {
    e.preventDefault()
    if (dragId !== null) return // a drag owns the value; a mid-drag emit would rebuild the panel and kill it
    // some systems turn a Shift+wheel into a sideways scroll
    const d = e.deltaY || e.deltaX
    if (d) change(opts.get() + (d < 0 ? 1 : -1) * range * (e.shiftKey ? WHEEL_FINE : WHEEL), true)
  }, { passive: false })
  chip.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || dragId !== null) return
    const step = range * (e.shiftKey ? KEY_FINE : KEY)
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') change(opts.get() + step, true)
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') change(opts.get() - step, true)
    else if (e.key === 'Home') change(opts.reset, true)
    else if (opts.typed && (/^[0-9]$/.test(e.key) || e.key === 'Enter')) typeIn(/^[0-9]$/.test(e.key) ? e.key : '')
    else return
    // the keys stay with the dial: they do not play notes or move the octave
    e.preventDefault()
    e.stopPropagation()
  })

  // a box over the chip: Enter or leaving it sets the value, Escape keeps the old one
  const typeIn = (first: string): void => {
    const input = document.createElement('input') // track: none (a typed value counts as the dial's change, below)
    input.className = 'mini-dial-input'
    input.inputMode = 'decimal'
    input.setAttribute('aria-label', opts.label)
    input.value = first || String(Math.round(opts.get()))
    let done = false
    const close = (keep: boolean): void => {
      if (done) return
      done = true
      const v = Number(input.value.trim().replace(',', '.'))
      input.remove()
      chip.hidden = false
      if (keep && input.value.trim() !== '' && Number.isFinite(v)) {
        change(v, true)
        if (opts.track) featureUse('dial', 'change', 'key', { control: opts.track })
      }
      chip.focus({ preventScroll: true })
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); close(true) }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false) }
    })
    input.addEventListener('blur', () => close(true))
    chip.hidden = true
    el.appendChild(input)
    input.focus()
    if (first) input.setSelectionRange(input.value.length, input.value.length)
    else input.select()
  }

  chip.style.cursor = 'ns-resize'
  chip.style.touchAction = 'none'
  return el
}
