const SEMITONES: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6,
  KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13,
  KeyL: 14, KeyP: 15, Semicolon: 16,
}

type VoiceMix = { female: number; child: number }

export function voiceKeyBase(mix: VoiceMix): number {
  const female = Math.max(0, Math.min(1, mix.female))
  const child = Math.max(0, Math.min(1, mix.child))
  const weights = [(1 - child) * (1 - female), (1 - child) * female, child]
  let strongest = 0
  for (let i = 1; i < weights.length; i++) {
    if (weights[i] > weights[strongest]) strongest = i
  }
  return [48, 57, 60][strongest]
}

export class VoiceKeys {
  private octave = 0

  noteFor(code: string, mix: VoiceMix): number | null {
    if (code === 'KeyZ' || code === 'KeyX') {
      this.octave = Math.max(-2, Math.min(2, this.octave + (code === 'KeyZ' ? -1 : 1)))
      return null
    }
    const semitone = SEMITONES[code]
    return semitone === undefined ? null : voiceKeyBase(mix) + this.octave * 12 + semitone
  }
}
