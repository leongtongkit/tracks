import ts from 'typescript'

// Reads source text without running it: the translation keys a file uses, and user-facing English it shows
// without t(). Used by the tests that keep every language complete and every new label translated.

export interface Found { key: string; line: number }
export interface Issue { line: number; text: string }

/** Labels that stay as they are in every language. */
const KEEP = /^(BPM|MIDI|WAV|MP3|M4A|Opus|ABC|EQ|LFO|ADSR|FX|SF2|HPF|LPF|dB|Hz|kHz|ms|TRACKS|CHIMERA|Stripe|GitHub|Tracks|Ctrl|Cmd|Shift|Alt|Esc|Tab|Space|Enter)$/
const TEXT_PROPS = new Set(['textContent', 'innerText', 'title', 'placeholder', 'ariaLabel', 'alt'])
const TEXT_ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt'])

/** Words a person would read: at least two letters in a row, not a kept label, not a class list or id. */
export function isWords(s: string): boolean {
  const v = s.trim()
  if (!/[A-Za-z]{2,}/.test(v)) return false
  if (KEEP.test(v)) return false
  if (/^[a-z0-9_.:/#-]+$/.test(v) && !/\s/.test(v)) return false // ids, classes, urls, css values
  return true
}

/** Text between tags in markup, e.g. `<button>Play</button>` gives "Play". */
function markupText(s: string): string[] {
  if (!/<[a-z]/i.test(s)) return []
  return [...s.matchAll(/>([^<>]*)</g)].map(m => m[1].replace(/&[a-z]+;/g, ' ')).filter(isWords)
}

function stringOf(node: ts.Node): string | null {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null
}

/** Every key passed to t('...') or marked with tk('...'). */
export function scanKeys(source: string, fileName = 'file.ts'): Found[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
  const out: Found[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === 't' || node.expression.text === 'tk') && node.arguments.length) {
      const key = stringOf(node.arguments[0])
      if (key !== null) out.push({ key, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** English shown to people without t(): text properties, text attributes, text nodes and markup in strings. */
export function scanUntranslated(source: string, fileName = 'file.ts'): Issue[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
  const lines = source.split('\n')
  const out: Issue[] = []
  const add = (node: ts.Node, text: string): void => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1
    if (/i18n:\s*none/.test(lines[line - 1] ?? '') || /i18n:\s*none/.test(lines[line - 2] ?? '')) return
    out.push({ line, text: text.trim().slice(0, 80) })
  }
  // a literal (or both arms of a ?: of literals) that a person would read
  const words = (node: ts.Expression): void => {
    if (ts.isParenthesizedExpression(node)) return words(node.expression)
    if (ts.isConditionalExpression(node)) { words(node.whenTrue); words(node.whenFalse); return }
    const s = stringOf(node)
    if (s !== null && isWords(s)) add(node, s)
    if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map(x => x.literal.text)]
      if (parts.some(isWords)) add(node, parts.join('…'))
    }
  }
  const inT = (node: ts.Node): boolean => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && (p.expression.text === 't' || p.expression.text === 'tk')) return true
      if (ts.isBlock(p) || ts.isSourceFile(p)) return false
    }
    return false
  }
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && TEXT_PROPS.has(node.left.name.text)) words(node.right)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text
      const [a, b] = node.arguments
      if (name === 'setAttribute' && a && b && TEXT_ATTRS.has(stringOf(a) ?? '')) words(b)
      if ((name === 'append' || name === 'prepend' || name === 'createTextNode' || name === 'after' || name === 'before') && !inT(node)) for (const arg of node.arguments) words(arg)
    }
    // markup with words inside, wherever it is written
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !inT(node)) for (const s of markupText(node.text)) add(node, s)
    if (ts.isTemplateExpression(node)) {
      const parts = [node.head, ...node.templateSpans.map(x => x.literal)]
      for (const part of parts) for (const s of markupText('>' + part.text + '<')) if (/<[a-z/]/i.test(node.getText())) add(part, s)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** Keys and English text in static markup: `data-i18n` elements and the attributes named in `data-i18n-attr`. */
export function scanHtmlKeys(html: string): string[] {
  const keys: string[] = []
  // the browser decodes character references before translateDom() reads the text, so the keys are decoded too
  const decode = (s: string): string => s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&(quot|apos|lt|gt|nbsp|amp);/g, (_, n: string) => ({ quot: '"', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0', amp: '&' } as Record<string, string>)[n])
  for (const m of html.matchAll(/<(\w+)\b([^>]*)>([^<]*)/g)) {
    const attrs = m[2]
    const own = /\bdata-i18n(?:="([^"]*)")?(?=[\s>/]|$)/.exec(attrs)
    if (own) { const k = decode(own[1] || m[3]).trim().replace(/\s+/g, ' '); if (k) keys.push(k) }
    const list = /\bdata-i18n-attr="([^"]*)"/.exec(attrs)
    if (list) for (const name of list[1].split(/\s+/).filter(Boolean)) {
      const v = new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)
      if (v?.[1]) keys.push(decode(v[1]))
    }
  }
  return keys
}

/** `{name}` placeholders in a text, sorted, so a translation can be checked to keep them all. */
export function placeholders(s: string): string[] {
  return [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
}
