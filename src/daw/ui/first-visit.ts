import { t } from '../../i18n/i18n'
export function isFirstVisit(state: { tipDismissed: boolean; keptSongs: number; pendingSong: boolean; search: string; savedSession: boolean }): boolean {
  const params = new URLSearchParams(state.search)
  return !state.tipDismissed && state.keptSongs === 0 && !state.pendingSong &&
    !params.has('template') && !params.has('show') && params.get('from') !== 'sheet-music' && !state.savedSession
}

export function tipSteps(readyBeat: boolean): string[] {
  return readyBeat ? [
    t('Press Space to stop or play.'),
    t('Click a clip to see its notes below.'),
    t('Click in the piano roll to add notes; double-click a note to remove it. The loop plays your change.'),
    t('To build your own: Songs, then New empty song.'),
  ] : [
    t('Click + Drums to add a drum track.'),
    t('Double-click an empty spot in its lane to create a clip, then click the clip to edit it.'),
    t('Click the Kick and Snare rows in the grid to add notes.'),
    t('Press Space to play or stop.'),
  ]
}

export function showFirstVisitTip(firstVisit = false): (readyBeat?: boolean) => void {
  try {
    if (localStorage.getItem('tracks.tip.v1')) return () => {}
  } catch { /* Storage may be unavailable. */ }
  const tip = document.createElement('aside')
  tip.className = 'first-visit-tip'
  tip.setAttribute('aria-label', t('Start a beat'))
  const card = document.createElement('div')
  card.className = 'first-visit-card'
  const title = document.createElement('strong')
  title.textContent = t('Start a beat')
  const close = document.createElement('button')
  close.dataset.track = 'help.guide_close'
  close.type = 'button'
  close.className = 'seg-btn'
  close.textContent = t('Close')
  const cardClose = close.cloneNode(true) as HTMLButtonElement
  const chip = document.createElement('button')
  chip.dataset.track = 'help.tip_open'
  chip.type = 'button'
  chip.className = 'seg-btn first-visit-open'
  chip.textContent = t('New here? Start a beat')
  chip.setAttribute('aria-expanded', 'false')
  chip.hidden = true
  let folded = false
  const setOpen = (open: boolean): void => {
    card.hidden = !open
    chip.setAttribute('aria-expanded', String(open))
  }
  const dismiss = (): void => {
    tip.remove()
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('pointerdown', outside, true)
    try { localStorage.setItem('tracks.tip.v1', 'dismissed') } catch { /* Storage may be unavailable. */ }
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    if (folded) setOpen(false)
    else dismiss()
  }
  const outside = (e: PointerEvent): void => {
    if (folded && !tip.contains(e.target as Node)) setOpen(false)
  }
  close.addEventListener('click', dismiss)
  cardClose.addEventListener('click', dismiss)
  chip.addEventListener('click', () => setOpen(card.hidden))
  document.addEventListener('keydown', onKey)
  document.addEventListener('pointerdown', outside, true)
  if (firstVisit) {
    const fast = document.createElement('p')
    fast.textContent = t('Fastest: press Start with a beat for a song that plays straight away.')
    card.appendChild(fast)
    const clearFast = (): void => { fast.remove() }
    document.addEventListener('pointerdown', clearFast, { once: true, capture: true })
    document.addEventListener('keydown', clearFast, { once: true, capture: true })
  }
  const steps = document.createElement('ol')
  const renderSteps = (readyBeat: boolean): void => {
    steps.replaceChildren(...tipSteps(readyBeat).map(text => {
      const item = document.createElement('li')
      item.textContent = text
      return item
    }))
  }
  renderSteps(false)
  const link = document.createElement('a')
  link.dataset.track = 'help.guide_open'
  link.href = '/help/'
  link.target = '_blank'
  link.rel = 'noopener'
  link.textContent = t('Full tutorial')
  card.prepend(title, cardClose)
  card.append(steps, link)
  tip.append(chip, close, card)
  document.body.appendChild(tip)
  return (readyBeat = false): void => {
    if (!tip.isConnected || folded) return
    folded = true
    renderSteps(readyBeat)
    setOpen(false)
    chip.hidden = false
    tip.classList.add('first-visit-folded')
    document.querySelector('.bottom-panel')?.appendChild(tip)
  }
}
