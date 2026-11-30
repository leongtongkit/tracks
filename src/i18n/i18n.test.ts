import { describe, expect, it } from 'vitest'
import { LANG_NAMES, LANGS, pickLang, t, tk, translate } from './i18n'

describe('choosing the language', () => {
  it('uses the remembered choice first', () => {
    expect(pickLang('de', ['fr-FR'])).toBe('de')
    expect(pickLang('pt-BR', ['en-US'])).toBe('pt-BR')
  })
  it('ignores a remembered value Tracks does not speak', () => {
    expect(pickLang('ru', ['fr-CA'])).toBe('fr')
    expect(pickLang('', ['ja'])).toBe('ja')
  })
  it('takes the first browser language Tracks speaks', () => {
    expect(pickLang(null, ['ru-RU', 'es-MX', 'en'])).toBe('es')
    expect(pickLang(null, ['de-AT'])).toBe('de')
    expect(pickLang(null, ['ja-JP'])).toBe('ja')
    expect(pickLang(null, ['FR'])).toBe('fr')
  })
  it('gives every Portuguese the Brazilian translation', () => {
    expect(pickLang(null, ['pt-PT'])).toBe('pt-BR')
    expect(pickLang(null, ['pt'])).toBe('pt-BR')
  })
  it('falls back to English', () => {
    expect(pickLang(null, ['ru', 'zh-CN'])).toBe('en')
    expect(pickLang(null, [])).toBe('en')
    // a code that only starts with the same letters is not a match
    expect(pickLang(null, ['fra', 'ess'])).toBe('en')
  })
  it('names every language in itself', () => {
    expect(Object.keys(LANG_NAMES).sort()).toEqual([...LANGS].sort())
  })
})

describe('translating', () => {
  const fr = { Play: 'Lecture', '{n} notes': '{n} notes', 'Saved {name}': '{name} enregistré', Empty: '' }
  it('uses the translation and falls back to English', () => {
    expect(translate(fr, 'Play')).toBe('Lecture')
    expect(translate(fr, 'Stop')).toBe('Stop')
    expect(translate(fr, 'Empty')).toBe('Empty')
  })
  it('fills placeholders in the translated order', () => {
    expect(translate(fr, 'Saved {name}', { name: 'Song 1' })).toBe('Song 1 enregistré')
    expect(translate(fr, '{n} notes', { n: 3 })).toBe('3 notes')
    expect(translate({}, 'Hi {who}', {})).toBe('Hi {who}')
  })
  it('is English in the test browser and tk returns its text', () => {
    expect(t('Play')).toBe('Play')
    expect(tk('Reverb')).toBe('Reverb')
  })
})
