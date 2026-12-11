import { t } from '../../i18n/i18n'
/**
 * The Save-first button waits for the save: `replace()` may only run once the
 * old song's file was actually written (a cancelled picker or a failed save
 * keeps the current song on screen, with the save note already saying why).
 */
export function confirmReplace(save: () => Promise<boolean>, replace: () => void): void {
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay'
  const card = document.createElement('div')
  card.className = 'help-card replace-card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-label', t('Replace the current song?'))
  const message = document.createElement('p')
  message.textContent = t('Replace the current song? Unsaved changes are lost. Save first to keep it.')
  const dismiss = (): void => { overlay.remove(); document.removeEventListener('keydown', onKey) }
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') dismiss() }
  document.addEventListener('keydown', onKey)
  card.appendChild(message)
  for (const [label, action] of [
    [t('Save first'), () => { void save().then(saved => { if (saved) replace() }) }],
    [t('Replace'), replace],
    [t('Cancel'), () => {}],
  ] as const) {
    const button = document.createElement('button')
    button.dataset.track = 'menu.replace_action'
    button.type = 'button'
    button.className = 'seg-btn'
    button.textContent = label
    button.addEventListener('click', () => { dismiss(); action() })
    card.appendChild(button)
  }
  card.addEventListener('keydown', e => {
    if (e.key === 'Escape') dismiss()
    e.stopPropagation()
  })
  overlay.appendChild(card)
  document.body.appendChild(overlay)
  card.querySelector('button')?.focus()
}
