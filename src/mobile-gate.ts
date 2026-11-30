import { t } from './i18n/i18n'
// Phone gate for the apps (studio + synth). Tablets and larger are allowed —
// only true phones get the "use a bigger screen" message. We gate on a coarse
// pointer AND a small physical screen (min side < 600 CSS px): every iPhone /
// Android phone fails it; every iPad / tablet / desktop passes. Using
// screen.* (not window.inner*) means a small desktop browser window is never
// mistaken for a phone.

import { installUiTracking } from './daw/ui-tracking'

export function isPhone(): boolean {
  try {
    const coarse = window.matchMedia('(pointer: coarse)').matches
    const minSide = Math.min(window.screen.width, window.screen.height)
    return coarse && minSide < 600
  } catch {
    return false
  }
}

interface BlockLink {
  href: string
  label: string
}

export function renderMobileBlock(name: string, links: BlockLink[], studio = false): HTMLElement {
  if (studio) installUiTracking()
  const root = document.getElementById('app')
  if (root) root.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mobile-block'
  const linkHtml = links
    .map(l => `<a data-track="phone.navigation" href="${l.href}">${l.label}</a>`)
    .join('')
  el.innerHTML = `
    <div class="mb-card">
      <h1>${name}</h1>
      <p class="mb-lead">${t("{name} isn't available on phones.", { name })}</p>
      <p class="mb-sub">${t('It needs more room than a phone screen. Open it on a {devices} for the full experience.', { devices: `<strong>${t('desktop, laptop, or tablet')}</strong>` })}</p>
      ${studio ? `<div class="mb-actions">
        <a data-track="phone.sheet" href="/sheet-music" data-choice="sheet">${t('Open the sheet music editor')}</a>
        <button data-track="phone.demo" type="button" data-choice="demo">${t('Play a demo song')}</button>
        <button data-track="phone.send_link" type="button" data-choice="send">${t('Send this link to my computer')}</button>
        <p class="mb-status" aria-live="polite"></p>
      </div>` : ''}
      <div class="mb-links">${linkHtml}</div>
    </div>`
  document.body.appendChild(el)
  return el
}
