import { t } from '../i18n/i18n'
// "Before you go: how was Tracks today?" A small card at the top of the window, shown at most once
// (see leave.ts for when). It never blocks the page: nothing behind it is covered by a backdrop,
// focus stays where it was, and Esc, the close button or a click anywhere else puts it away.

import './feedback.css'
import { track } from '../daw/analytics'
import { faceRow, topicRow, topicPlaceholder } from './form'
import { MAX_MESSAGE, remember, type Rating, type Topic } from './rules'
import { sendFeedback } from './send'

export function showLeavePrompt(where: string): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'fb-dialog fb-leave'
  dialog.setAttribute('aria-labelledby', 'fb-leave-title')
  dialog.innerHTML = `
    <button data-track="feedback.leave_close" type="button" class="fb-x" aria-label="${t('Close')}">×</button>
    <h2 class="fb-title" id="fb-leave-title">${t('Before you go: how was Tracks today?')}</h2>
    <form class="fb-leave-more" novalidate hidden>
      <label class="fb-field"><span class="fb-label">${t('Thanks! Anything to add?')} <span class="fb-opt">${t('(optional)')}</span></span><textarea data-track="feedback.leave_message" name="message" rows="3" maxlength="${MAX_MESSAGE}"></textarea></label>
      <div class="fb-hp" aria-hidden="true"><label>${t('Leave this empty')} <input data-track="feedback.website" type="text" name="website" tabindex="-1" autocomplete="off" /></label></div>
      <div class="fb-actions"><button data-track="feedback.leave_send" type="submit" class="fb-btn fb-send">${t('Send')}</button></div>
    </form>
    <p class="fb-error" role="alert"></p>`
  const more = dialog.querySelector('form')!
  const error = dialog.querySelector('.fb-error')!
  const website = dialog.querySelector<HTMLInputElement>('input[name=website]')!
  const path = location.pathname
  let rating: Rating | null = null
  let topic: Topic | undefined
  const response = crypto.randomUUID()
  more.prepend(topicRow(picked => { topic = picked; more.querySelector('textarea')!.placeholder = topicPlaceholder(picked) }))

  const close = (): void => {
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('pointerdown', onDown, true)
    dialog.close()
    dialog.remove()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close()
  }
  const onDown = (e: PointerEvent): void => {
    if (!dialog.contains(e.target as Node)) close()
  }

  // a face is kept the moment it is picked; a comment, if added, follows as its own message
  const faces = faceRow(picked => {
    if (!picked || rating) return
    rating = picked
    for (const b of faces.querySelectorAll('button')) b.disabled = true
    void sendFeedback({ source: 'leave', rating, response, message: '', path, website: website.value }).then(failed => {
      if (failed) {
        error.textContent = failed
        rating = null
        for (const b of faces.querySelectorAll('button')) {
          b.disabled = false
          b.setAttribute('aria-pressed', 'false')
        }
        return
      }
      remember(localStorage, { sent: Date.now() })
      track('feedback_sent', { source: 'leave', where, rating: picked, topic: 'none', comment: 0 })
      more.hidden = false
    })
  }, false)
  faces.setAttribute('role', 'group')
  faces.setAttribute('aria-labelledby', 'fb-leave-title')
  dialog.querySelector('.fb-title')!.after(faces)

  more.addEventListener('submit', e => {
    e.preventDefault()
    const message = more.querySelector('textarea')!.value.trim()
    if (!message || !rating) {
      close()
      return
    }
    const send = more.querySelector<HTMLButtonElement>('.fb-send')!
    send.disabled = true
    void sendFeedback({ source: 'leave', rating, topic, response, message, path, website: website.value }).then(failed => {
      send.disabled = false
      if (failed) {
        error.textContent = failed
        return
      }
      track('feedback_sent', { source: 'leave', where, rating: rating!, topic: topic ?? 'none', comment: 1 })
      const thanks = document.createElement('p')
      thanks.className = 'fb-thanks'
      thanks.setAttribute('role', 'status')
      thanks.textContent = t('Thanks, we read every one.')
      more.replaceWith(thanks)
      setTimeout(close, 2500)
    })
  })
  dialog.querySelector('.fb-x')!.addEventListener('click', close)
  // keys typed here are for this box, not the page's shortcuts
  dialog.addEventListener('keydown', e => {
    if (e.key === 'Escape') close()
    e.stopPropagation()
  })
  document.addEventListener('keydown', onKey)
  document.addEventListener('pointerdown', onDown, true)
  document.body.appendChild(dialog)
  const before = document.activeElement
  dialog.show() // a dialog takes focus as it opens: hand it back, so Space still plays
  if (before instanceof HTMLElement && before !== document.body) before.focus({ preventScroll: true })
  else (document.activeElement as HTMLElement | null)?.blur()
}
