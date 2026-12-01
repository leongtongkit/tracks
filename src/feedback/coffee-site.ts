import { coffeeLink } from './coffee'
import { uiClick } from '../daw/analytics'
import { SEEN_KEY } from './rules'
import { LANG_KEY, LANG_NAMES, LANGS, pickLang, type Lang } from '../i18n/langs'

// shown when the language changes on a page that has no copy in other languages (the blog, privacy)
const notes: Record<Lang, string> = {
  en: 'This page is only in English for now.',
  fr: 'Cette page n’existe qu’en anglais pour le moment.',
  'pt-BR': 'Esta página está disponível só em inglês por enquanto.',
  ja: 'このページは現在英語のみです。',
  de: 'Diese Seite gibt es derzeit nur auf Englisch.',
  es: 'Esta página solo está en inglés por ahora.',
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
// The home and help pages have copies in each language, listed as hreflang alternates: there the picker shows the
// page's own language and moves to the chosen language's copy (same path on this host, so staging stays on staging).
const copies = new Map<string, string>()
for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="alternate"][hreflang]')) copies.set(link.hreflang, new URL(link.href).pathname)
const pageLang = copies.size ? LANGS.find(l => l.toLowerCase() === document.documentElement.lang.toLowerCase()) : undefined
const chosen = pageLang ?? pickLang(stored, navigator.languages)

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
    const copy = copies.get(lang)
    if (copy) location.assign(copy + location.hash)
    else if (appPage) location.reload()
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
