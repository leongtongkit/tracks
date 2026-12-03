// CHIMERA's show.json and melody file shapes (src/ui/components/DuetPage.tsx and src/show/words.ts at 9ce7771).
export interface ShowFile {
  title: string
  audio: string
  bpm?: number
  downbeat?: number
  spell?: Record<string, string>
  voices: { name: string; tele?: string; melody?: string }[]
}

export interface MelodyFile {
  bpm: number
  t0?: number
  lyrics: string
  notes: [number, number][]
  syllables?: { text: string; wordEnd: boolean; melisma?: boolean }[]
}

export interface ImportedShow {
  title: string
  bpm?: number
  downbeat?: number
  spell?: Record<string, string>
  audio: { name: string; bytes: Uint8Array; durationSec: number; sampleRate: number }
  voices: ImportedVoice[]
}

export interface ImportedVoice {
  name: string
  teleBytes?: Uint8Array
  hasMelody: boolean
  lyrics: string
  notes: { midi: number; startBeat: number; lengthBeat: number; syllable?: string }[]
  melodyBpm: number
  t0: number
  needsSyllabification: boolean
}
