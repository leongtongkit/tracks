import { t } from '../i18n/i18n'
import { patchToHash } from '../patch/serialize'
import { saveUserPatch } from '../patch/storage'
import type { Store } from '../state/store'
import type { PresetBrowser } from './preset-browser'
import { toast } from './toast'

// Save (name + store locally) and Share (patch-in-URL copy) controls.
export function buildSaveShare(store: Store, browser: PresetBrowser): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'save-share'

  const saveBtn = button(t('Save'), t('Save current sound to this browser'))
  const shareBtn = button(t('Share'), t('Copy a link that opens this exact sound'))
  saveBtn.dataset.track = 'instrument.save'
  shareBtn.dataset.track = 'instrument.share'

  const form = document.createElement('form')
  form.className = 'save-form hidden'
  const input = document.createElement('input')
  input.dataset.track = 'instrument.save_name'
  input.type = 'text'
  input.maxLength = 24
  input.placeholder = t('Name your sound')
  input.className = 'save-input'
  const confirm = button(t('OK'), t('Confirm save'))
  confirm.dataset.track = 'instrument.save_confirm'
  confirm.type = 'submit'
  form.appendChild(input)
  form.appendChild(confirm)

  saveBtn.addEventListener('click', () => {
    form.classList.toggle('hidden')
    if (!form.classList.contains('hidden')) {
      const current = store.getPatch().name
      input.value = current === 'Init' ? '' : current
      input.focus()
    }
  })

  form.addEventListener('submit', e => {
    e.preventDefault()
    const name = input.value.trim()
    if (!name) return
    const patch = structuredClone(store.getPatch())
    patch.name = name
    patch.category = 'user'
    saveUserPatch(patch)
    browser.refresh()
    store.set('name', name)
    store.set('category', 'user')
    form.classList.add('hidden')
    toast(t('Saved "{name}"', { name }))
  })

  shareBtn.addEventListener('click', () => {
    void (async () => {
      const hash = await patchToHash(store.getPatch())
      const url = `${location.origin}${location.pathname}${hash}`
      history.replaceState(null, '', hash)
      try {
        await navigator.clipboard.writeText(url)
        toast(t('Link copied. Anyone who opens it hears this exact sound.'))
      } catch {
        toast(t('Link is in the address bar. Copy it to share.'))
      }
    })()
  })

  wrap.appendChild(saveBtn)
  wrap.appendChild(shareBtn)
  wrap.appendChild(form)
  return wrap
}

function button(text: string, label: string): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.dataset.track = 'instrument.save_share'
  btn.type = 'button'
  btn.className = 'seg-btn'
  btn.textContent = text
  btn.setAttribute('aria-label', label)
  return btn
}
