// Tracks speaks the language of the browser, or the one chosen in Settings or the site footer.
// English is the source: the English text is the key, and a missing translation falls back to it.
// The chosen language's words load before any module that imports this one runs (top-level await),
// so labels built when a module loads are translated too. English visitors load nothing extra.

import { LANG_KEY, LANGS, pickLang, type Lang } from './langs'

export { LANG_KEY, LANG_NAMES, LANGS, pickLang, type Lang } from './langs'

function detect(): Lang {
  // pages that stay in English (the synth, the embed player) say so on their <html data-lang="en">
  const fixed = typeof document === 'undefined' ? undefined : document.documentElement?.dataset?.lang
  if (fixed && (LANGS as readonly string[]).includes(fixed)) return fixed as Lang
  let stored: string | null = null
  try { stored = localStorage.getItem(LANG_KEY) } catch { /* storage blocked */ }
  const nav = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language ?? '']
  return pickLang(stored, nav)
}

type Words = Record<string, string>
const LOADERS: Record<Exclude<Lang, 'en'>, () => Promise<{ default: Words }>> = {
  fr: () => import('./locales/fr.json'),
  'pt-BR': () => import('./locales/pt-BR.json'),
  ja: () => import('./locales/ja.json'),
  de: () => import('./locales/de.json'),
  es: () => import('./locales/es.json'),
}

export const lang: Lang = detect()
let words: Words = {}
if (lang !== 'en') {
  try { words = (await LOADERS[lang]()).default } catch (e) { console.error('Translations could not load', e) }
}
if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = lang

/** `en` in the given words, falling back to English, with `{name}` placeholders filled from `vars`. */
export function translate(dict: Words, en: string, vars?: Record<string, string | number>): string {
  const s = dict[en] || en
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s
}

/** The text in the current language. Pass the English text itself (a literal), so the tests can find every key. */
export function t(en: string, vars?: Record<string, string | number>): string {
  return translate(words, en, vars)
}

/** Marks English kept as data and translated later with t(value), e.g. a list of labels. Returns it unchanged. */
export function tk<T extends string>(en: T): T {
  return en
}

/** Remember a language and reload, so every label is drawn in it (the open song is kept in this browser). */
export function setLang(next: Lang): void {
  try { localStorage.setItem(LANG_KEY, next) } catch { /* storage blocked: still switch for this visit */ }
  if (next !== lang) location.reload()
}

/**
 * Translate static markup: an element with `data-i18n` gets its text translated (its English text is the key);
 * `data-i18n-attr="aria-label title placeholder"` translates those attributes too.
 */
export function translateDom(root: ParentNode = document): void {
  if (lang === 'en') return
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n || el.textContent?.trim().replace(/\s+/g, ' ') || ''
    if (key) el.textContent = t(key)
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n-attr]')) {
    for (const name of (el.dataset.i18nAttr ?? '').split(/\s+/).filter(Boolean)) {
      const v = el.getAttribute(name)
      if (v) el.setAttribute(name, t(v))
    }
  }
}
