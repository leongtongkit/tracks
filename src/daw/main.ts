import { t, translateDom } from '../i18n/i18n'
// Studio entry = phone gate. Phones get the "use a bigger screen" message and
// the heavy studio bundle is never downloaded; everyone else lazy-loads boot.ts.
// A shared song link (#s=…) opens the player first, on phones too.
// (style.css, which carries the .mobile-block styles, is loaded by studio.html.)
import { isPhone, renderMobileBlock } from '../mobile-gate'
import { readConsent, track } from './analytics'
import { installUiTracking } from './ui-tracking'

translateDom()
installUiTracking()

let playerShown = false

function showPhone(): void {
  document.querySelector('.mobile-block')?.remove()
  if (location.hash.startsWith('#s=')) {
    playerShown = true
    void import('../player/player').then(({ showPlayer }) => showPlayer('phone'))
    return
  }
  document.getElementById('app')?.replaceChildren()
  const block = renderMobileBlock(t('Tracks Studio'), [
    { href: '/help/', label: t('Read the guides') },
    { href: '/', label: t('Back to home') },
  ], true)
  block.querySelector<HTMLAnchorElement>('[data-choice="sheet"]')!.addEventListener('click', e => {
    track('phone_next_step', { choice: 'sheet' })
    let consent = false
    try { consent = readConsent(localStorage) === true } catch { /* storage unavailable */ }
    if (consent && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault()
      setTimeout(() => { location.href = '/sheet-music' }, 300)
    }
  })
  block.querySelector<HTMLButtonElement>('[data-choice="demo"]')!.addEventListener('click', () => {
    track('phone_next_step', { choice: 'demo' })
    void Promise.all([import('./persist'), import('./share-link')]).then(async ([{ demoSong }, { shareableSong, songToHash }]) => {
      location.hash = await songToHash(shareableSong(demoSong()).song)
    })
  })
  block.querySelector<HTMLButtonElement>('[data-choice="send"]')!.addEventListener('click', () => {
    track('phone_next_step', { choice: 'send' })
    const url = 'https://freetracks.app/studio'
    const status = block.querySelector<HTMLElement>('.mb-status')!
    void (async () => {
      if (navigator.share) {
        try { await navigator.share({ title: t('Tracks Studio'), text: t('Open Tracks on your computer'), url }) } catch (e) {
          if (e instanceof Error && e.name === 'AbortError') return
        }
        return
      }
      try {
        await navigator.clipboard.writeText(url)
        status.textContent = t('Link copied. Open it on your computer.')
      } catch {
        status.textContent = ''
        const field = document.createElement('input')
        field.dataset.track = 'phone.share_link'
        field.readOnly = true
        field.value = url
        field.setAttribute('aria-label', t('Link to Tracks Studio'))
        field.addEventListener('focus', () => field.select())
        status.appendChild(field)
        field.focus()
      }
    })()
  })
}

if (isPhone()) {
  showPhone()
  // Back from the player (or another link): a reload stops a song that is still playing
  window.addEventListener('hashchange', () => { if (playerShown) location.reload(); else showPhone() })
} else if (location.hash.startsWith('#s=')) {
  void import('../player/player').then(({ showPlayer }) => showPlayer('desktop'))
} else {
  void import('./boot')
}
