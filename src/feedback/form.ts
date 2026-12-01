import { t } from '../i18n/i18n'
// The feedback form: an optional face, a message, an optional email. The same form opens from the
// Feedback button (studio, sheet music editor) and fills the /feedback page that site footers link.

import './feedback.css'
import { track } from '../daw/analytics'
import { FACES, MAX_MESSAGE, checkMessage, remember, type Rating, type Topic } from './rules'
import { coffeeLink } from './coffee'
import { sendFeedback } from './send'

export interface FormOptions {
  source: 'button' | 'page'
  where: string // for the usage count: studio, sheet or page
  path: string // the page the feedback is about
  onClose: () => void
}

let uid = 0

/** Three face buttons, at most one pressed. */
export function faceRow(onPick: (rating: Rating | null) => void, canUnpick: boolean): HTMLElement {
  const row = document.createElement('div')
  row.className = 'fb-face-row'
  let picked: Rating | null = null
  for (const [rating] of FACES) {
    const label = rating === 'bad' ? t('Bad') : rating === 'ok' ? t('OK') : t('Good')
    const b = document.createElement('button')
    b.dataset.track = 'feedback.face_' + rating
    b.type = 'button'
    b.className = 'fb-face'
    b.dataset.rating = rating
    b.setAttribute('aria-label', label)
    b.setAttribute('aria-pressed', 'false')
    const name = document.createElement('span')
    name.className = 'fb-face-name'
    name.setAttribute('aria-hidden', 'true')
    name.textContent = label
    b.append(name)
    b.addEventListener('click', () => {
      picked = picked === rating && canUnpick ? null : rating
      for (const other of row.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other.dataset.rating === picked))
      onPick(picked)
    })
    row.appendChild(b)
  }
  return row
}

export function topicRow(onPick: (topic: Topic) => void): HTMLElement {
  const group = document.createElement('fieldset')
  group.className = 'fb-topics'
  const name = `fb-topic-${++uid}`
  group.innerHTML = `<legend class="fb-label">${t("What's it about?")} <span class="fb-opt">${t('(optional)')}</span></legend>`
  const choices = document.createElement('div')
  choices.className = 'fb-topic-row'
  for (const [value, text, short] of [['broken', t("Something's broken"), t('Broken')], ['feature', t('I want a new feature'), t('New feature')], ['easier', t('Make something easier'), t('Easier')], ['other', t('Something else'), t('Other')]] as const) {
    const label = document.createElement('label')
    const radio = document.createElement('input')
    radio.dataset.track = 'feedback.topic_' + value
    radio.type = 'radio'
    radio.name = name
    radio.value = value
    radio.setAttribute('aria-label', text)
    radio.addEventListener('change', () => onPick(value))
    const caption = document.createElement('span')
    caption.textContent = short
    label.append(radio, caption)
    choices.appendChild(label)
  }
  group.appendChild(choices)
  return group
}

export function topicPlaceholder(topic: Topic): string {
  return { broken: t('What went wrong? What were you doing?'), feature: t('What should Tracks do for you?'), easier: t('What felt harder than it should?'), other: '' }[topic]
}

export function buildFeedbackForm(opts: FormOptions): HTMLFormElement {
  const id = `fb-form-${++uid}`
  const form = document.createElement('form')
  form.className = 'fb-form'
  form.noValidate = true
  form.setAttribute('aria-labelledby', `${id}-title`)
  form.innerHTML = `
    <h2 class="fb-title" id="${id}-title">${t('Send feedback')}</h2>
    <p class="fb-lede">${t("What works, what doesn't, what you'd like next.")}</p>
    <div class="fb-group" role="group" aria-labelledby="${id}-faces"><span class="fb-label" id="${id}-faces">${t('How is Tracks?')} <span class="fb-opt">${t('(optional)')}</span></span></div>
    <label class="fb-field"><span class="fb-label">${t('Message')}</span><textarea data-track="feedback.message" name="message" rows="5" maxlength="${MAX_MESSAGE}" aria-describedby="${id}-count"></textarea></label>
    <p class="fb-count" id="${id}-count">0 / ${MAX_MESSAGE}</p>
    <label class="fb-field"><span class="fb-label fb-email-label">${t('Email')} <span class="fb-opt">${t("(only if you'd like a reply)")}</span></span><input data-track="feedback.email" type="email" name="email" maxlength="254" autocomplete="email" inputmode="email" /></label>
    <div class="fb-hp" aria-hidden="true"><label>${t('Leave this empty')} <input data-track="feedback.website" type="text" name="website" tabindex="-1" autocomplete="off" /></label></div>
    <p class="fb-error" role="alert"></p>
    <div class="fb-actions"><button data-track="feedback.close" type="button" class="fb-btn fb-close">${t('Close')}</button><button data-track="feedback.send" type="submit" class="fb-btn fb-send">${t('Send')}</button></div>`
  let rating: Rating | null = null
  let topic: Topic | undefined
  const response = crypto.randomUUID()
  form.querySelector('.fb-group')!.appendChild(faceRow(r => (rating = r), true))
  const message = form.querySelector('textarea')!
  form.querySelector('.fb-group')!.after(topicRow(picked => {
    topic = picked
    message.placeholder = topicPlaceholder(picked)
    form.querySelector('.fb-email-label')!.innerHTML = picked === 'feature' ? `${t("Email me when it's built")} <span class="fb-opt">${t('(optional)')}</span>` : `${t('Email')} <span class="fb-opt">${t("(only if you'd like a reply)")}</span>`
  }))
  const email = form.querySelector<HTMLInputElement>('input[name=email]')!
  const website = form.querySelector<HTMLInputElement>('input[name=website]')!
  const count = form.querySelector('.fb-count')!
  const error = form.querySelector('.fb-error')!
  const send = form.querySelector<HTMLButtonElement>('.fb-send')!
  form.querySelector('.fb-close')!.addEventListener('click', opts.onClose)
  message.addEventListener('input', () => {
    count.textContent = `${message.value.length} / ${MAX_MESSAGE}`
    message.removeAttribute('aria-invalid')
  })
  email.addEventListener('input', () => email.removeAttribute('aria-invalid'))

  let busy = false
  form.addEventListener('submit', e => {
    e.preventDefault()
    if (busy) return
    const problem = checkMessage(message.value, email.value)
    if (problem) {
      error.textContent = problem === 'Please write a message.' ? t('Please write a message.') : problem === "That email address doesn't look right." ? t("That email address doesn't look right.") : t('Please keep your message under {max} characters.', { max: MAX_MESSAGE })
      const field = problem.includes('email') ? email : message
      field.setAttribute('aria-invalid', 'true')
      field.focus()
      return
    }
    busy = true
    send.disabled = true
    send.textContent = t('Sending…')
    error.textContent = ''
    void sendFeedback({ source: opts.source, rating, topic, response, message: message.value.trim(), email: email.value.trim(), path: opts.path, website: website.value }).then(failed => {
      busy = false
      send.disabled = false
      send.textContent = t('Send')
      if (failed) {
        error.textContent = failed
        return
      }
      remember(localStorage, { sent: Date.now() })
      track('feedback_sent', { source: opts.source, where: opts.where, rating: rating ?? 'none', topic: topic ?? 'none' })
      const thanks = document.createElement('p')
      thanks.className = 'fb-thanks'
      thanks.setAttribute('role', 'status')
      thanks.textContent = t('Thanks, we read every one.')
      const coffee = document.createElement('p')
      const coffeeAnchor = coffeeLink('thanks', t('buy the creator a coffee'))
      const coffeeText = t('Enjoying Tracks? You can {coffee}.', { coffee: '\u0000' }).split('\u0000')
      coffee.append(coffeeText[0], coffeeAnchor, coffeeText[1])
      const close = document.createElement('button')
      close.dataset.track = 'feedback.close'
      close.type = 'button'
      close.className = 'fb-btn fb-close'
      close.textContent = t('Close')
      close.addEventListener('click', opts.onClose)
      const actions = document.createElement('div')
      actions.className = 'fb-actions'
      actions.appendChild(close)
      form.replaceChildren(form.querySelector('.fb-title')!, thanks, coffee, actions)
      close.focus()
    })
  })
  return form
}

let current: HTMLDialogElement | null = null

/** The form in a dialog over the page. Esc, Close or a click outside it closes it. */
export function openFeedbackDialog(where: 'studio' | 'sheet' | 'welcome', opener?: HTMLElement): void {
  if (current) return
  const dialog = document.createElement('dialog')
  dialog.className = 'fb-dialog'
  const form = buildFeedbackForm({ source: 'button', where, path: location.pathname, onClose: () => dialog.close() })
  dialog.setAttribute('aria-labelledby', form.getAttribute('aria-labelledby')!)
  dialog.appendChild(form)
  let downOutside = false
  dialog.addEventListener('pointerdown', e => (downOutside = e.target === dialog))
  dialog.addEventListener('click', e => {
    if (e.target === dialog && downOutside) dialog.close()
  })
  // the page's own keyboard shortcuts stay off while this is open
  dialog.addEventListener('keydown', e => e.stopPropagation())
  dialog.addEventListener('close', () => {
    dialog.remove()
    current = null
    opener?.focus()
  })
  document.body.appendChild(dialog)
  current = dialog
  dialog.showModal()
  // a phone keeps its keyboard down until the person taps the message box
  if (matchMedia('(pointer: fine)').matches) form.querySelector('textarea')!.focus()
  track('feedback_opened', { where })
}
