import { t } from '../i18n/i18n'
import './feedback.css'
import { isReturning, mayShowWelcome, readMemory, SEEN_KEY, WELCOME_KEY, WELCOME_VERSION } from './rules'

export const visit = { leaveShown: false, welcomeShown: false }

export function startWelcome(where: 'studio' | 'sheet'): void {
  let returning = false
  try {
    const seen = localStorage.getItem(SEEN_KEY)
    const now = Date.now()
    returning = isReturning({ seenAt: seen === null ? null : seen.trim() === '' ? NaN : Number(seen), tipSeen: localStorage.getItem('tracks.tip.v1') !== null, now })
    if (seen === null) localStorage.setItem(SEEN_KEY, String(now))
  } catch { return }
  setTimeout(() => {
    try {
      if (!mayShowWelcome({ where, returning, shownVersion: Number(localStorage.getItem(WELCOME_KEY) || 0), version: WELCOME_VERSION, now: Date.now(), memory: readMemory(localStorage), leaveShown: visit.leaveShown })) return
      localStorage.setItem(WELCOME_KEY, String(WELCOME_VERSION))
    } catch { return }
    visit.welcomeShown = true
    const card = document.createElement('section')
    card.className = 'fb-welcome'
    card.setAttribute('aria-label', t('Tracks is now built on your feedback!'))
    card.innerHTML = `<button data-track="feedback.welcome_close" type="button" class="fb-x" aria-label="${t('Close')}">×</button><h2 class="fb-title">${t('Tracks is now built on your feedback!')}</h2><p>${t('Every week we read what you send and build from it. Got an idea or found a bug?')}</p><div class="fb-actions"><button data-track="feedback.welcome_dismiss" type="button" class="fb-btn fb-not-now">${t('Not now')}</button><button data-track="feedback.welcome_feedback" type="button" class="fb-btn fb-send">${t('Send feedback')}</button></div>`
    const close = () => { document.removeEventListener('keydown', onKey); card.remove() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    card.querySelector('.fb-x')!.addEventListener('click', close)
    card.querySelector('.fb-not-now')!.addEventListener('click', close)
    card.querySelector('.fb-send')!.addEventListener('click', () => {
      close()
      void import('./form').then(m => m.openFeedbackDialog('welcome')).catch(() => {})
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(card)
  }, 5000)
}
