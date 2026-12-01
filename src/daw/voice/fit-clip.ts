import type { NoteSlot } from './lyrics'
import { bodyMix, flatSyllables } from './plan'
import { fitSong, la } from './fit'
import type { Tune } from './tunes'
import type { VoicePatch } from '../project'
import type { Syllable } from '../../vendor/chimera/types'

export function fitClip(tune: Tune, lyrics: string, slots: NoteSlot[], voice: VoicePatch, key = 0) {
  const source: Syllable[] = []
  if (!lyrics.trim()) {
    lyrics = la(tune)
    tune.phrases.forEach((phrase, i) => phrase.forEach((_, j) => source.push({
      text: 'la', onset: [{ ipa: 'l', stress: 0 }], nucleus: { ipa: 'ɑ', stress: 1 }, coda: [],
      wordEnd: true, phraseEnd: i < tune.phrases.length - 1 && j === phrase.length - 1,
    })))
  } else {
    source.push(...flatSyllables(slots).map(s => s.syl))
  }
  const mix = bodyMix(voice)
  const weights = [(1 - mix.child) * (1 - mix.female), (1 - mix.child) * mix.female, mix.child]
  const body = (['male', 'female', 'child'] as const)[weights.indexOf(Math.max(...weights))]
  const shift = tune.octave[body] * 12 + key
  const result = tune.lyrics ? {
    notes: tune.phrases.flat().map(([midi, beats], i) => ({ midi: midi + shift, beats, syl: source[i % source.length] })),
    from: tune.phrases.flat().map((_, i) => i % source.length),
  } : fitSong(tune, source, shift)
  return { lyrics, ...result }
}
