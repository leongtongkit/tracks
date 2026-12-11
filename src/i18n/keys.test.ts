// Vitest runs this file in Node; the application TypeScript config omits Node types.
// @ts-ignore Node types are installed only by some dependencies.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LANGS } from './i18n'
import { isWords, placeholders, scanHtmlKeys, scanKeys, scanUntranslated } from './keys'

// Every language has every text the app shows, and no label reaches the screen in English only.

/** The pages whose words are translated (the synth and the embed player stay in English). */
const PAGES = ['studio.html', 'live.html', 'sheet-music.html', 'feedback.html', 'thanks.html']
/** Source that runs in a worker or worklet, or only reads source, never shows text. */
const NOT_UI = /(\.test\.ts|worker\.ts|worklet\.ts|track-coverage\.ts|i18n\/keys\.ts)$/
/** Where people read the app's words. */
const UI = /^src\/(daw|sheet|feedback|ui|i18n|player)\/|^src\/mobile-gate\.ts$/

const sources = (readdirSync('src', { recursive: true }) as string[])
  .map(f => 'src/' + f.replace(/\\/g, '/'))
  .filter(f => f.endsWith('.ts') && !f.startsWith('src/vendor/') && !NOT_UI.test(f))
const read = (f: string): string => readFileSync(f, 'utf8')

function allKeys(): Map<string, string> {
  const keys = new Map<string, string>()
  for (const f of sources) for (const k of scanKeys(read(f), f)) if (!keys.has(k.key)) keys.set(k.key, `${f}:${k.line}`)
  for (const p of PAGES) for (const k of scanHtmlKeys(read(p))) if (!keys.has(k)) keys.set(k, p)
  return keys
}

describe('the key reader', () => {
  it('finds t() and tk() keys, and not other calls', () => {
    const src = "const a = t('Play'); b.textContent = t(`Saved {name}`, { name }); const L = [tk('Reverb')]; c(t); d.t('x'); t(name)"
    expect(scanKeys(src).map(k => k.key)).toEqual(['Play', 'Saved {name}', 'Reverb'])
  })
  it('flags English shown without t(), and passes translated, kept and marked text', () => {
    const src = [
      "a.textContent = 'Play'",
      "a.textContent = t('Play')",
      "a.title = on ? 'Mute' : t('Unmute')",
      "a.setAttribute('aria-label', 'Close panel')",
      "a.setAttribute('data-track', 'panel.close')",
      "a.append('Volume', t('Pan'))",
      "a.innerHTML = '<button>Save song</button>'",
      "a.innerHTML = `<span>${t('Save')}</span><b>Loop ${n}</b>`",
      "a.textContent = 'BPM'",
      "a.className = 'big red'",
      "a.textContent = 'Synth' // i18n: none (a brand-like name)",
    ].join('\n')
    expect(scanUntranslated(src).map(i => [i.line, i.text])).toEqual([
      [1, 'Play'], [3, 'Mute'], [4, 'Close panel'], [6, 'Volume'], [7, 'Save song'], [8, 'Loop'],
    ])
  })
  it('reads marked markup and its attributes', () => {
    const html = '<p data-i18n>Free music\n   studio</p><b data-i18n="Key here">x</b><input placeholder="Search songs" data-i18n-attr="placeholder"><p>Not marked</p>'
    expect(scanHtmlKeys(html)).toEqual(['Free music studio', 'Key here', 'Search songs'])
    // character references are decoded, as the browser does before translateDom() reads them
    expect(scanHtmlKeys('<textarea placeholder="[Verse]&#10;Rock &amp; roll" data-i18n-attr="placeholder"></textarea><p data-i18n>Tom&apos;s song</p>')).toEqual(['[Verse]\nRock & roll', "Tom's song"])
  })
  it('knows words from ids and kept labels', () => {
    expect(isWords('Add track')).toBe(true)
    expect(isWords('track-name')).toBe(false)
    expect(isWords('MIDI')).toBe(false)
    expect(isWords('C#4')).toBe(false)
    expect(isWords('  ')).toBe(false)
  })
})

describe('every language is complete', () => {
  const keys = allKeys()
  it('the app has words to translate', () => {
    expect(keys.size).toBeGreaterThan(0)
  })
  for (const lang of LANGS.filter(l => l !== 'en')) {
    it(`${lang} has every text, with the same placeholders, and nothing stale`, () => {
      const words = JSON.parse(read(`src/i18n/locales/${lang}.json`)) as Record<string, string>
      const missing = [...keys].filter(([k]) => !words[k]?.trim()).map(([k, at]) => `${at}  ${k}`)
      const stale = Object.keys(words).filter(k => !keys.has(k))
      const broken = Object.entries(words).filter(([k, v]) => keys.has(k) && placeholders(k).join() !== placeholders(v).join()).map(([k, v]) => `${k} → ${v}`)
      expect(missing, `${missing.length} missing`).toEqual([])
      expect(stale, `${stale.length} stale`).toEqual([])
      expect(broken, `${broken.length} with different placeholders`).toEqual([])
    })
  }
})

describe('no label reaches the screen untranslated', () => {
  it('every text a person reads goes through t()', () => {
    // I18N_ONLY=src/a.ts,src/b.ts narrows the check to some files and prints every line found
    const only = ((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.I18N_ONLY ?? '').split(',').filter(Boolean)
    const files = sources.filter(f => UI.test(f) && (!only.length || only.includes(f)))
    const issues = files.flatMap(f => scanUntranslated(read(f), f).map(i => `${f}:${i.line}  ${i.text}`))
    if (only.length) console.log(issues.join('\n') || 'none')
    expect(issues, `${issues.length} untranslated`).toEqual([])
  })
})
