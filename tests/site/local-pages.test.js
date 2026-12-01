// The home and help pages have a copy in each language the studio speaks (/fr/, /fr/help/, ...) so search
// engines can show people the page in their language. Each copy is the English page with only its words
// translated (scripts/page-parity.mjs: same tags, links, scripts, ads and consent), names its own language and
// address, and every version lists all of them as hreflang alternates. When the English page changes, its copies
// must change with it: this test fails until they have the same structure again.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, test, expect } from 'vitest'
import { compare, tokens } from '../../scripts/page-parity.mjs'
import { LANGS } from '../../src/i18n/langs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const SITE = 'https://freetracks.app'
const OTHERS = LANGS.filter((l) => l !== 'en')
const dir = (lang) => lang.toLowerCase() // pt-BR lives at /pt-br/
const PAGES = [
  { path: '', en: 'index.html' },
  { path: 'help/', en: 'public/help/index.html' },
]

const alternates = (html) => Object.fromEntries([...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)" \/>/g)].map((m) => [m[1], m[2]]))
const expected = (path) => ({
  en: `${SITE}/${path}`,
  ...Object.fromEntries(OTHERS.map((l) => [l, `${SITE}/${dir(l)}/${path}`])),
  'x-default': `${SITE}/${path}`,
})
const words = (text) => text.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length

for (const page of PAGES) {
  describe(`/${page.path} in every language`, () => {
    test('the English page lists every copy', () => {
      expect(alternates(read(page.en))).toEqual(expected(page.path))
    })

    for (const lang of OTHERS) {
      const rel = `public/${dir(lang)}/${page.path}index.html`
      test(`${lang}: ${rel} is the English page in ${lang}, at its own address`, () => {
        expect(existsSync(join(root, rel)), rel).toBe(true)
        const html = read(rel)
        expect(html).toContain(`<html lang="${lang}">`)
        expect(html).toContain(`<link rel="canonical" href="${SITE}/${dir(lang)}/${page.path}" />`)
        expect(html).toContain(`<meta property="og:url" content="${SITE}/${dir(lang)}/${page.path}" />`)
        expect(alternates(html)).toEqual(expected(page.path))

        const { problems, sameText } = compare(read(page.en), html, `/${dir(lang)}`)
        expect(problems).toEqual([])
        // what is left in English is names, key names and studio terms of a few words, never a sentence
        expect(sameText.filter((t) => words(t) > 3)).toEqual([])
        const texts = tokens(html).filter((t) => t.kind === 'text').length
        expect(sameText.length, `${sameText.length} of ${texts} texts still English`).toBeLessThan(texts * 0.2)

        // its links to the home and help pages stay in its language
        expect(html.match(/href="\/(help\/[^"]*|#[^"]*)?"/g) ?? []).toEqual([])
      })
    }
  })
}

test('the sitemap lists every copy', () => {
  const sitemap = read('public/sitemap.xml')
  for (const page of PAGES) for (const url of new Set(Object.values(expected(page.path)))) expect(sitemap).toContain(`<loc>${url}</loc>`)
})
