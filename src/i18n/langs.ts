// The languages Tracks speaks and how the first one is chosen. No translations load from here, so the site
// footer (on every page, the blog too) can offer the picker without fetching the app's words.

export const LANGS = ['en', 'fr', 'pt-BR', 'ja', 'de', 'es'] as const
export type Lang = (typeof LANGS)[number]

/** Each language's name in that language, for the pickers. */
export const LANG_NAMES: Record<Lang, string> = {
  en: 'English',
  fr: 'Français',
  'pt-BR': 'Português (Brasil)',
  ja: '日本語',
  de: 'Deutsch',
  es: 'Español',
}

export const LANG_KEY = 'tracks.lang.v1'

/** A remembered choice wins; otherwise the first browser language Tracks speaks; otherwise English. */
export function pickLang(stored: string | null, browser: readonly string[]): Lang {
  if (stored && (LANGS as readonly string[]).includes(stored)) return stored as Lang
  for (const tag of browser) {
    const l = tag.toLowerCase()
    if (l === 'pt' || l.startsWith('pt-')) return 'pt-BR'
    for (const x of ['en', 'fr', 'ja', 'de', 'es'] as const) if (l === x || l.startsWith(x + '-')) return x
  }
  return 'en'
}
