// Writing voice and clean text (docs/guide-standard.md, "Structure and writing"): every public text
// page reads like a person explaining to a friend. No invisible or formatting characters in the text,
// at most 3 em dashes in a page's article text, none of the stock phrases below, and no embedded
// metadata in the guide pictures and sounds. Pages written before this rule are listed in
// voice-pending.json; that list only shrinks, and a page that passes must leave it.
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, test, expect } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const posts = JSON.parse(read('public/blog/posts.json'))
const pending = new Set(JSON.parse(read('tests/site/voice-pending.json')))
const guides = new Set(posts.map(p => `public/blog/${p.slug}.html`))

const htmlUnder = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? htmlUnder(`${dir}/${e.name}`) : e.name.endsWith('.html') ? [`${dir}/${e.name}`] : [])
const textPages = [...readdirSync(join(root, 'public/blog')).filter(f => f.endsWith('.html')).map(f => `public/blog/${f}`),
  'public/about.html', 'public/contact.html', 'public/terms.html', 'public/privacy.html', 'index.html']

const between = (h, open, close) => h.includes(open) ? h.split(open)[1].split(close)[0] : null
const visible = (h) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ')
const articleText = (page) => {
  const h = read(page)
  return visible((guides.has(page) ? between(h, '<article', '</article>') : between(h, '<main', '</main>')) ?? h)
}

// zero-width, BOM, soft hyphen, no-break spaces, bidi controls, tag characters, variation selectors
const INVISIBLE = /[​-‏⁠﻿­  ‪-‮⁦-⁩︀-️]|\uDB40[\uDC00-\uDDEF]/g
const BANNED = ['delve', 'unlock', 'unleash', 'elevate', 'seamless', 'game-changer', 'embark', 'tapestry', 'plethora',
  'myriad', 'ever-evolving', 'a testament to', "in today's", "whether you're a beginner or", 'look no further', 'dive into',
  "it's worth noting", 'in conclusion', 'in summary', 'without further ado']
const MAX_EM_DASHES = 3
const stock = (text) => {
  const t = text.replace(/[‘’]/g, "'").toLowerCase()
  return BANNED.filter(w => new RegExp(`\\b${w}\\b`).test(t))
}
const voiceProblems = (page) => {
  const dashes = (articleText(page).match(/—/g) ?? []).length
  return [...(dashes > MAX_EM_DASHES ? [`${dashes} em dashes`] : []), ...stock(visible(read(page))).map(w => `"${w}"`)]
}

describe('writing voice and clean text', () => {
  test.each([...htmlUnder('public'), ...readdirSync(root).filter(f => f.endsWith('.html')), 'public/blog/posts.json'])(
    '%s has no invisible or formatting characters', (file) => {
      const found = [...read(file).matchAll(INVISIBLE)].map(m => `U+${m[0].codePointAt(0).toString(16).toUpperCase()}`)
      expect(found, 'remove them or use a normal space').toEqual([])
    })

  test('the voice-pending list only names text pages', () => {
    for (const page of pending) expect(textPages.includes(page), page).toBe(true)
  })

  test.each(textPages)(`%s keeps to ${MAX_EM_DASHES} em dashes and none of the stock phrases`, (page) => {
    const problems = voiceProblems(page)
    if (pending.has(page)) expect(problems.length, `${page} now passes: remove it from voice-pending.json`).toBeGreaterThan(0)
    else expect(problems, 'rewrite with commas, colons, full stops or plain words').toEqual([])
  })

  test('no stock phrase appears in any guide title or summary', () => {
    for (const p of posts) expect(stock(`${p.title} ${p.dek}`), p.slug).toEqual([])
  })

  const media = readdirSync(join(root, 'public/media/guides')).filter(f => /\.(jpe?g|mp3)$/.test(f))
  test.each(media)('%s carries no EXIF, XMP, C2PA or ID3 metadata', (file) => {
    const s = readFileSync(join(root, 'public/media/guides', file)).toString('latin1')
    expect(s.slice(0, 3) === 'ID3' || s.slice(-128, -125) === 'TAG', 'ID3 tag').toBe(false)
    for (const mark of ['Exif\0', 'ns.adobe.com/xap', 'c2pa', 'jumb']) expect(s.includes(mark), mark).toBe(false)
  })
})
