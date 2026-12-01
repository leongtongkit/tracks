// A translated page must be the English page with only its words changed: the same tags in the same
// order, the same ids, classes, links, scripts, ads and consent. Only words people read may differ
// (text, titles, descriptions, aria labels, alt text, the prose inside JSON-LD).
// The localized copies link to their own language (/fr/help/ for /help/), so `prefix` ('/fr') maps
// those links back before comparing; the hreflang alternates and <html lang> are left out.
//
// usage: node scripts/page-parity.mjs <english.html> <translated.html> [prefix]

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SITE = 'https://freetracks.app'
const PROSE_ATTRS = new Set(['aria-label', 'alt', 'title', 'placeholder'])
const PROSE_META = /^(description|keywords|og:title|og:description|twitter:title|twitter:description)$/

function attrsOf(tag) {
  const attrs = {}
  const body = tag.replace(/^<\/?[a-zA-Z][\w-]*/, '').replace(/\/?>$/, '')
  for (const m of body.matchAll(/([^\s=/>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? ''
  }
  return attrs
}

/** Tags, scripts and text of a page, comments dropped. */
export function tokens(html) {
  const out = []
  const re = /<!--[\s\S]*?-->|<![^>]*>|<script\b[^>]*>[\s\S]*?<\/script>|<\/?[a-zA-Z][^>]*>/g
  let last = 0
  for (const m of html.matchAll(re)) {
    const text = html.slice(last, m.index)
    if (text.trim()) out.push({ kind: 'text', text: text.trim() })
    last = m.index + m[0].length
    if (m[0].startsWith('<!')) continue
    if (m[0].startsWith('<script')) {
      const open = m[0].match(/^<script\b[^>]*>/)[0]
      out.push({ kind: 'script', attrs: attrsOf(open), body: m[0].slice(open.length, -'</script>'.length).trim() })
      continue
    }
    const close = m[0].startsWith('</')
    out.push({ kind: close ? 'close' : 'open', name: m[0].match(/^<\/?([a-zA-Z][\w-]*)/)[1].toLowerCase(), attrs: close ? {} : attrsOf(m[0]) })
  }
  const tail = html.slice(last)
  if (tail.trim()) out.push({ kind: 'text', text: tail.trim() })
  return out
}

// only the home page and the help page have localized copies; every other link stays as in English
// the English home page is built by Vite from the source path; its copies in public/ load the built file
const SAME = { '/src/feedback/coffee-site.ts': '/assets/coffee-site.js' }
const unprefix = (prefix) => (v) => {
  v = SAME[v] ?? v
  if (!prefix) return v
  const local = new RegExp(`(^|${SITE.replace(/[.]/g, '\\.')})${prefix}(/(?:help/)?(?:#[\\w-]*)?)(?=$|")`, 'g')
  return v.replace(local, '$1$2')
}

function jsonShape(value, path, out, fix) {
  if (Array.isArray(value)) value.forEach((v, i) => jsonShape(v, `${path}[${i}]`, out, fix))
  else if (value && typeof value === 'object') for (const k of Object.keys(value).sort()) jsonShape(value[k], `${path}.${k}`, out, fix)
  else if (typeof value === 'string' && !/^https?:\/\//.test(value) && !/(^|\.)@(type|context|id)$|\.(price|priceCurrency|datePublished|dateModified|inLanguage)$/.test(path)) out.push(path)
  else out.push(`${path}=${typeof value === 'string' ? fix(value) : value}`)
  return out
}

function describe(t) {
  if (t.kind === 'text') return `text "${t.text.slice(0, 60)}"`
  if (t.kind === 'script') return `<script ${JSON.stringify(t.attrs)}>`
  return `${t.kind === 'close' ? '</' : '<'}${t.name} ${JSON.stringify(t.attrs)}>`
}

/**
 * Compare a translated page with its English source.
 * @returns {{ problems: string[], sameText: string[] }} structural problems (must be none) and text left in English
 */
export function compare(enHtml, xxHtml, prefix = '') {
  const fix = unprefix(prefix)
  const skip = (t) => t.kind === 'open' && t.name === 'link' && t.attrs.rel === 'alternate' && 'hreflang' in t.attrs
  const en = tokens(enHtml).filter((t) => !skip(t))
  const xx = tokens(xxHtml).filter((t) => !skip(t))
  const problems = []
  const sameText = []
  const tagsEn = en.filter((t) => t.kind !== 'text')
  const tagsXx = xx.filter((t) => t.kind !== 'text')
  for (let i = 0; i < Math.max(tagsEn.length, tagsXx.length) && problems.length < 10; i++) {
    const a = tagsEn[i], b = tagsXx[i]
    if (!a || !b) { problems.push(`tag ${i}: English has ${a ? describe(a) : 'nothing'}, translation has ${b ? describe(b) : 'nothing'}`); break }
    if (a.kind !== b.kind || a.name !== b.name) { problems.push(`tag ${i}: English ${describe(a)}, translation ${describe(b)}`); break }
    const names = new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)])
    for (const n of names) {
      if (!(n in a.attrs) || !(n in b.attrs)) { problems.push(`tag ${i} ${describe(a)}: attribute ${n} only in ${n in a.attrs ? 'English' : 'translation'}`); continue }
      if (a.name === 'html' && n === 'lang') continue
      if (PROSE_ATTRS.has(n)) continue
      if (a.name === 'meta' && n === 'content' && PROSE_META.test(a.attrs.name ?? a.attrs.property ?? '')) continue
      if (fix(a.attrs[n]) !== fix(b.attrs[n])) problems.push(`tag ${i} ${describe(a)}: ${n}="${b.attrs[n]}", English "${a.attrs[n]}"`)
    }
    if (a.kind === 'script') {
      if (a.attrs.type === 'application/ld+json') {
        let ja, jb
        try { ja = jsonShape(JSON.parse(a.body), '', [], (v) => v); jb = jsonShape(JSON.parse(b.body), '', [], fix) } catch (e) { problems.push(`tag ${i} JSON-LD does not parse: ${e.message}`); continue }
        if (ja.join('\n') !== jb.join('\n')) problems.push(`tag ${i} JSON-LD: keys or links differ (${ja.find((x, k) => x !== jb[k]) ?? 'length'})`)
      } else if (a.body !== b.body) problems.push(`tag ${i}: inline script changed`)
    }
  }
  const enText = new Set(en.filter((t) => t.kind === 'text').map((t) => t.text))
  for (const t of xx) if (t.kind === 'text' && enText.has(t.text) && /\p{L}{4,}/u.test(t.text)) sameText.push(t.text)
  return { problems, sameText }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [enPath, xxPath, prefix = ''] = process.argv.slice(2)
  if (!enPath || !xxPath) { console.error('usage: node scripts/page-parity.mjs <english.html> <translated.html> [prefix]'); process.exit(2) }
  const { problems, sameText } = compare(readFileSync(enPath, 'utf8'), readFileSync(xxPath, 'utf8'), prefix)
  for (const p of problems) console.log('PROBLEM', p)
  if (sameText.length) console.log(`still English (${sameText.length}; fine for names like "Tracks" or key names):`, sameText.slice(0, 40).map((s) => JSON.stringify(s.slice(0, 50))).join(', '))
  console.log(problems.length ? 'DIFFERENT' : 'SAME STRUCTURE')
  process.exit(problems.length ? 1 : 0)
}
