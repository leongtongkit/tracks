// A voice track's speech clips, as CHIMERA's Speak has them (SpeakPanel.tsx and speech.ts at
// 9ce7771): the examples, the transcription line, and the lines a note says (the plugin's Speak: each
// note says the next line, C4 at the voice's own pitch, each semitone transposing). No engine here.

import type { VoiceLang } from '../project'

export type SpeechLang = 'en' | VoiceLang

export const EXAMPLES: Record<SpeechLang, readonly string[]> = {
  en: ['Hello. Can you hear me?', 'She sells sea shells by the sea shore.', 'Every sound here is air moving through a throat.', 'The quick brown fox jumps over the lazy dog.'],
  tr: ['Merhaba, nasılsın?', 'Bugün hava çok güzel.', 'Türkçe konuşabiliyor musun?', 'Şu köşe yaz köşesi, şu köşe kış köşesi.'],
  fi: ['Hei, kuuletko minua?', 'Revontulet leiskuvat talven yllä.', 'Vesihiisi sihisi hississä.', 'Yöllä Suomi soi hiljaa.', 'Ärrän kierrän ympäri orren, ässän pistän taskuun.'],
}

export interface SpeechSegment { ipa: string; stress?: number; wordEnd?: boolean }
export interface SpeechPhrase { segments: SpeechSegment[]; intonation?: string; pause?: number; words?: string[] }

/** The site's transcription: stress marks, a space after each word, `?` after a question, phrases joined by " | ". */
export function transcribe(phrases: SpeechPhrase[]): string {
  return phrases
    .map(p => p.segments.map(s => (s.stress === 1 ? 'ˈ' : s.stress === 2 ? 'ˌ' : '') + s.ipa + (s.wordEnd ? ' ' : '')).join('').trim() + (p.intonation === 'question' ? '?' : ''))
    .join(' | ')
}

/** A line is what is between line breaks, trimmed; empty ones are skipped (the plugin's `plan_lines`). */
export function textLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/).map(l => l.trim()).filter(l => l.length > 0)
}

/** What another language does to the box: an example of the old one gives way to the new one's first. */
export function textForLang(text: string, from: SpeechLang, to: SpeechLang): string {
  return from !== to && EXAMPLES[from].includes(text) ? EXAMPLES[to][0] : text
}

/** IPA text's phrases, as the site's `ipaPhraseTexts` (`.`, `|`, `?` and `!` end one); a line break
 *  ends one too, since each line of a speech clip is a line a note says. */
export function ipaPhraseTexts(text: string): string[] {
  return textLines(text).flatMap(l => l.split(/[|.?!]+/).map(p => p.trim()).filter(Boolean))
}

/** What the engine leaves out of IPA text (its `skippedIpa`). */
export interface SkippedIpa { unknown: string[]; noSound: string[]; ignoredMarks: string[] }

/** The site's notice under the IPA box (skipped.ts): a line per kind that is not empty. */
export function skippedLines(r: SkippedIpa): { what: 'unknown' | 'noSound' | 'ignoredMarks'; symbols: string[] }[] {
  return (['unknown', 'noSound', 'ignoredMarks'] as const).filter(k => r[k].length).map(k => ({ what: k, symbols: r[k] }))
}

/** The key's pitch ratio: C4 says the line at the voice's own pitch. */
export const keyBend = (midi: number): number => 2 ** ((midi - 60) / 12)
