import { featureUse, uiClick } from './analytics'

const installed = new WeakSet<Document>()

export function installUiTracking(doc: Document = document): void {
  if (installed.has(doc)) return
  installed.add(doc)
  let pointerType = ''
  let pointerTime = 0
  let gesture: { control: string; kind: string; x: number; y: number; pointerId: number; touch: boolean } | undefined
  const closest = (target: EventTarget | null, selector: string): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(selector) : null
  const method = (): string => pointerType === 'touch' && Date.now() - pointerTime < 1000 ? 'touch' : 'click'

  doc.addEventListener('pointerdown', e => {
    pointerType = e.pointerType
    pointerTime = Date.now()
    const el = closest(e.target, '[data-track][data-track-drag]')
    gesture = el ? { control: el.dataset.track!, kind: el.dataset.trackDrag!, x: e.clientX, y: e.clientY, pointerId: e.pointerId, touch: e.pointerType === 'touch' } : undefined
  }, true)
  const end = (e: PointerEvent): void => {
    if (!gesture || gesture.pointerId !== e.pointerId) return
    if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 3) featureUse(gesture.kind, 'change', gesture.touch ? 'touch' : 'drag', { control: gesture.control })
    gesture = undefined
  }
  doc.addEventListener('pointerup', end, true)
  doc.addEventListener('pointercancel', end, true)
  doc.addEventListener('keyup', e => {
    if (!/^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|PageUp|PageDown|Home|End)$/.test(e.key)) return
    const el = closest(e.target, '[data-track][data-track-drag]')
    if (el && (el === doc.activeElement || el.contains(doc.activeElement))) featureUse(el.dataset.trackDrag!, 'change', 'key', { control: el.dataset.track! })
  }, true)
  doc.addEventListener('wheel', e => {
    const el = closest(e.target, '[data-track][data-track-drag]')
    if (el) featureUse(el.dataset.trackDrag!, 'change', 'wheel', { control: el.dataset.track! })
  }, { capture: true, passive: true })
  doc.addEventListener('click', e => {
    const el = closest(e.target, '[data-track]')
    if (!el || el.matches('select, textarea, [data-track-drag]') || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(el.type))) return
    const how = el.closest('[role="menu"], [data-track-menu]') ? 'menu' : e.detail === 0 ? 'key' : method()
    uiClick(el.dataset.track!, how)
  }, true)
  doc.addEventListener('change', e => {
    const el = closest(e.target, '[data-track]')
    if (el instanceof HTMLSelectElement) {
      const suffix = el.selectedOptions[0]?.dataset.track
      if (suffix !== undefined && !/^[a-z0-9_]+$/.test(suffix)) return
      uiClick(el.dataset.track! + (suffix === undefined ? '' : '.' + suffix), method())
    } else if (el instanceof HTMLInputElement && el.type === 'range') {
      featureUse('slider', 'change', method(), { control: el.dataset.track! })
    } else if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'hidden'].includes(el.type))) {
      featureUse('text', 'edit', 'key', { control: el.dataset.track! })
    }
  }, true)
}
