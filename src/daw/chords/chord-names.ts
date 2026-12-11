// Chord names as the LV-Chordia dictionary writes them ("C:maj", "A:min7",
// "Eb:maj/3", "N"): read into notes for the chord track, shown in the short
// form people read on a chart, and voted into a whole-song key. Pure logic,
// no audio — kept apart from the analyzer so it is testable on its own.

export interface ParsedChord {
  /** pitch class of the root, 0–11 with C = 0 */
  root: number
  /** the root as written, e.g. "Eb" */
  rootName: string
  /** chord tones in semitones above the root, ascending, root first */
  intervals: number[]
  /** the bass interval above the root when the chord is an inversion, else null */
  bass: number | null
}

const ROOTS: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
}

// semitones above the root for every quality the dictionary can name; the
// extended chords keep the notes a hand can reach, not every stacked third
const QUALITIES: Record<string, number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  dim7: [0, 3, 6, 9],
  hdim7: [0, 3, 6, 10],
  9: [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  min9: [0, 3, 7, 10, 14],
  11: [0, 4, 7, 10, 17],
  13: [0, 4, 7, 10, 21],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  'sus4(b7)': [0, 5, 7, 10],
}

// what an inversion's bass note is, in semitones above the root
const BASS_DEGREES: Record<string, number> = { 2: 2, 3: 4, 5: 7, b3: 3, b7: 10 }

// spellings that match how the dictionary writes roots: sharps for sharp
// roots, flats for flat roots — the bass note reads naturally beside them
const SPELL_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const SPELL_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

const NAME = /^([A-G][#b]?)(?::([a-z0-9()]+))?(?:\/([a-z0-9]+))?$/

/** Parse a dictionary name; null for "N" or anything else not a chord. */
export function parseChord(name: string): ParsedChord | null {
  const m = NAME.exec(name)
  if (!m) return null
  const [, rootName, quality = 'maj', slash] = m
  const root = ROOTS[rootName!]
  const intervals = QUALITIES[quality]
  if (root === undefined || !intervals) return null
  const bass = slash !== undefined ? BASS_DEGREES[slash] : undefined
  if (slash !== undefined && bass === undefined) return null
  return { root, rootName: rootName!, intervals, bass: bass ?? null }
}

/** The short chart form: "C", "Am", "Eb/Bb". */
export function displayChord(name: string): string {
  const chord = parseChord(name)
  if (!chord) return ''
  const q = NAME.exec(name)![2] ?? 'maj'
  const shown: Record<string, string> = {
    maj: '', min: 'm', dim: 'dim', aug: 'aug',
    7: '7', maj7: 'maj7', min7: 'm7', dim7: 'dim7', hdim7: 'm7b5',
    9: '9', maj9: 'maj9', min9: 'm9', 11: '11', 13: '13',
    sus2: 'sus2', sus4: 'sus4', 'sus4(b7)': '7sus4',
  }
  let text = chord.rootName + (shown[q] ?? q)
  if (chord.bass !== null) {
    const flat = chord.rootName.length > 1 && chord.rootName[1] === 'b'
    text += '/' + (flat ? SPELL_FLAT : SPELL_SHARP)[(chord.root + chord.bass) % 12]!
  }
  return text
}

/** The whole-song key by simple vote: the root whose maj/min chords sound the
 *  longest wins — and where the song starts leans its way by one whole chord,
 *  because a song (and a looped progression) leans on its tonic where it
 *  begins. The winning root's longer quality decides major or minor. */
export function estimateKey(segments: { start: number; end: number; chord: string }[]): { rootName: string; mode: 'major' | 'minor' } | null {
  const time = new Map<number, { maj: number; min: number }>()
  const counted = segments
    .map(s => ({ seg: s, parsed: parseChord(s.chord), quality: NAME.exec(s.chord)?.[2] ?? 'maj' }))
    .filter(x => x.parsed && (x.quality === 'maj' || x.quality === 'min'))
  const durations = counted.map(x => Math.max(0, x.seg.end - x.seg.start)).sort((a, b) => a - b)
  const lean = durations[Math.floor(durations.length / 2)] ?? 0
  for (let i = 0; i < counted.length; i++) {
    const { seg, parsed, quality } = counted[i]!
    const votes = time.get(parsed!.root) ?? { maj: 0, min: 0 }
    votes[quality as 'maj' | 'min'] += Math.max(0, seg.end - seg.start)
    if (i === 0) votes[quality as 'maj' | 'min'] += lean
    time.set(parsed!.root, votes)
  }
  let best: { root: number; maj: number; min: number } | null = null
  for (const [root, votes] of time) {
    if (!best || votes.maj + votes.min > best.maj + best.min) best = { root, ...votes }
  }
  if (!best) return null
  return { rootName: SPELL_SHARP[best.root]!, mode: best.maj >= best.min ? 'major' : 'minor' }
}

/** A playable voicing: the (inversion's) bass an octave below a close-rooted
 *  chord, as MIDI notes within one octave plus the chord's own extensions. */
export function chordNotes(name: string): { pitch: number; vel: number }[] {
  const chord = parseChord(name)
  if (!chord) return []
  const base = 36 + chord.root // the chord sits over C2–B2
  const out = [{ pitch: base + (chord.bass ?? 0), vel: 0.85 }]
  for (const iv of chord.intervals) {
    if (iv === (chord.bass ?? -1)) continue // the bass already sounds it
    out.push({ pitch: base + 12 + iv, vel: 0.75 })
  }
  return out
}
