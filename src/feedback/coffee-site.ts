import { coffeeLink } from './coffee'
import { uiClick } from '../daw/analytics'
import { SEEN_KEY } from './rules'
import { LANG_KEY, LANG_NAMES, LANGS, pickLang, type Lang } from '../i18n/langs'

const notes: Record<Lang, string> = {
  en: 'The blog, help and privacy pages are in English for now.',
  fr: 'Le blog et les pages d’aide et de confidentialité sont pour le moment en anglais.',
  'pt-BR': 'O blog e as páginas de ajuda e privacidade estão em inglês por enquanto.',
  ja: 'ブログ、ヘルプ、プライバシーのページは現在英語のみです。',
  de: 'Blog, Hilfe und Datenschutzseiten sind derzeit auf Englisch.',
  es: 'El blog y las páginas de ayuda y privacidad están en inglés por ahora.',
}
const coffeeText: Record<Lang, string> = {
  en: 'Buy the creator a coffee', fr: 'Offrir un café au créateur',
  'pt-BR': 'Pague um café ao criador', ja: '作者にコーヒーをおごる',
  de: 'Dem Entwickler einen Kaffee spendieren', es: 'Invita al creador a un café',
}
const appPage = /^\/(?:studio|sheet-music|feedback|thanks)\/?$/.test(location.pathname)
let stored: string | null = null
try {
  stored = localStorage.getItem(LANG_KEY)
  if (localStorage.getItem(SEEN_KEY) === null) localStorage.setItem(SEEN_KEY, String(Date.now()))
} catch { /* storage blocked */ }
const chosen = pickLang(stored, navigator.languages)

for (const link of document.querySelectorAll('footer a[href="/feedback"]')) {
  const coffee = coffeeLink('site', appPage ? coffeeText[chosen] : coffeeText.en)
  const picker = document.createElement('select')
  picker.setAttribute('aria-label', 'Language') // i18n: none (footer language picker label is specified in English)
  picker.dataset.track = 'settings.footer_language'
  picker.style.cssText = 'font: inherit; color: inherit; background: transparent; border: 1px solid currentColor; border-radius: 3px; max-width: 10em'
  for (const lang of LANGS) picker.add(new Option(LANG_NAMES[lang], lang, false, lang === chosen))
  const note = document.createElement('span')
  picker.addEventListener('change', () => {
    const lang = picker.value as Lang
    try { localStorage.setItem(LANG_KEY, lang) } catch { /* storage blocked */ }
    if (appPage) location.reload()
    else note.textContent = ' ' + notes[lang]
  })
  link.after(document.createTextNode(' · '), coffee, document.createTextNode(' · '), picker, note)
}

// Help page how-to videos: each viewing counts once as the video's help id (help.video.<name>).
// A resume after a pause is the same viewing; a replay after the end is a new one.
for (const video of document.querySelectorAll<HTMLVideoElement>('video[data-track]')) {
  let counted = false
  video.addEventListener('play', () => {
    if (counted) return
    counted = true
    uiClick(video.dataset.track!, 'click')
  })
  video.addEventListener('ended', () => { counted = false })
}
