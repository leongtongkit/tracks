import type { ImportedShow, ImportedVoice, MelodyFile, ShowFile } from './types'

// CHIMERA's show loading and melody folding (src/ui/components/DuetPage.tsx and src/show/words.ts at 9ce7771),
// read into the studio's own track shapes. Syllabification of lyrics without explicit syllables stays
// with the engine layer: this module only imports what the show file states.

function findFile(files: File[], name: string): File {
  const file = files.find((item) => item.name === name)
  if (!file) throw new Error(`Missing file: ${name}`)
  return file
}

function wavInfo(bytes: Uint8Array): { durationSec: number; sampleRate: number } {
  const unknown = { durationSec: 0, sampleRate: 0 }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  // Non-WAV audio is decoded in the browser layer.
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return unknown
  let sampleRate = 0, byteRate = 0, dataSize: number | undefined
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (size > bytes.length - start) return unknown
    if (tag(offset) === 'fmt ' && size >= 16) {
      sampleRate = view.getUint32(start + 4, true)
      byteRate = view.getUint32(start + 8, true)
    } else if (tag(offset) === 'data') dataSize = size
    offset = start + size + (size % 2)
  }
  return sampleRate && byteRate && dataSize !== undefined
    ? { sampleRate, durationSec: dataSize / byteRate }
    : unknown
}

async function readJson(files: File[], name: string): Promise<unknown> {
  try { return JSON.parse(await findFile(files, name).text()) } catch (e) { throw new Error(`${name} is not JSON: ${(e as Error).message}`) }
}

function checkShow(value: unknown): ShowFile {
  if (typeof value !== 'object' || value === null) throw new Error('show.json is not an object')
  const show = value as Record<string, unknown>
  if (typeof show.audio !== 'string' || !show.audio) throw new Error('show.json needs audio (a file name)')
  if (!Array.isArray(show.voices) || show.voices.length === 0) throw new Error('show.json needs a non-empty voices list')
  if (show.bpm !== undefined && typeof show.bpm !== 'number') throw new Error('show.json bpm must be a number')
  if (show.downbeat !== undefined && typeof show.downbeat !== 'number') throw new Error('show.json downbeat must be a number')
  if (show.spell !== undefined && (typeof show.spell !== 'object' || show.spell === null)) throw new Error('show.json spell must be an object')
  for (const voice of show.voices) {
    if (typeof voice !== 'object' || voice === null || typeof (voice as Record<string, unknown>).name !== 'string')
      throw new Error('every voice needs a name')
    const { tele, melody } = voice as Record<string, unknown>
    if (tele !== undefined && typeof tele !== 'string') throw new Error('voice tele must be a file name')
    if (melody !== undefined && typeof melody !== 'string') throw new Error('voice melody must be a file name')
  }
  return show as unknown as ShowFile
}

function checkMelody(name: string, value: unknown): MelodyFile {
  if (typeof value !== 'object' || value === null) throw new Error(`${name} is not an object`)
  const melody = value as Record<string, unknown>
  if (typeof melody.bpm !== 'number' || !(melody.bpm > 0)) throw new Error(`${name} needs a positive bpm`)
  if (!Array.isArray(melody.notes)) throw new Error(`${name} needs a notes list`)
  melody.notes.forEach((note, i) => {
    if (!Array.isArray(note) || note.length !== 2 || typeof note[0] !== 'number' || typeof note[1] !== 'number'
      || !Number.isFinite(note[0]) || !Number.isFinite(note[1]) || note[1] <= 0)
      throw new Error(`${name} note ${i} is not [midi, beats] with beats > 0`)
  })
  if (melody.syllables !== undefined) {
    if (!Array.isArray(melody.syllables)) throw new Error(`${name} syllables must be a list`)
    melody.syllables.forEach((syllable, i) => {
      if (typeof syllable !== 'object' || syllable === null || typeof (syllable as Record<string, unknown>).text !== 'string')
        throw new Error(`${name} syllable ${i} needs text`)
    })
  }
  return value as MelodyFile
}

// Fold a syllable list onto sounding notes, as words.ts's shown[] does: count-checked, a melisma
// inherits its parent's text, a respelled word keeps its trailing syllable unhyphenated.
export function applySyllables(notes: ImportedVoice['notes'], syllables: MelodyFile['syllables'], spell: Record<string, string>): void {
  if (!syllables) return
  if (syllables.length !== notes.length) throw new Error(`${syllables.length} syllables for ${notes.length} notes`)
  const respell = new Map(Object.entries(spell).map(([key, value]) => [key.toLowerCase(), value]))
  let parent = 0
  syllables.forEach((s, i) => {
    if (!s.melisma || i === 0) parent = i
    const syllable = syllables[parent]
    notes[i].syllable = (respell.get(syllable.text.toLowerCase()) ?? syllable.text) + (syllable.wordEnd ? '' : '-')
  })
}

// Rests (midi 0) advance the cursor and sound nothing; each sounding note keeps its own span
// (words.ts:36-39 at 9ce7771). Explicit syllables are count-checked; melismas inherit their parent's
// text and the respelled word keeps its trailing syllable unhyphenated.
function importMelody(m: MelodyFile, spell: Record<string, string>): ImportedVoice['notes'] {
  const notes: ImportedVoice['notes'] = []
  let beat = 0
  for (const [midi, beats] of m.notes) {
    if (midi > 0) notes.push({ midi, startBeat: beat, lengthBeat: beats })
    beat += beats
  }
  applySyllables(notes, m.syllables, spell)
  return notes
}

export async function importShow(files: File[]): Promise<ImportedShow> {
  const show = checkShow(await readJson(files, 'show.json'))
  const audioBytes = new Uint8Array(await findFile(files, show.audio).arrayBuffer())
  const voices = await Promise.all(show.voices.map(async (voice): Promise<ImportedVoice> => {
    const teleBytes = voice.tele ? new Uint8Array(await findFile(files, voice.tele).arrayBuffer()) : undefined
    const melody = voice.melody ? checkMelody(voice.melody, await readJson(files, voice.melody)) : undefined
    return {
      name: voice.name,
      teleBytes,
      hasMelody: !!melody,
      lyrics: melody?.lyrics ?? '',
      notes: melody ? importMelody(melody, show.spell ?? {}) : [],
      melodyBpm: melody ? melody.bpm : show.bpm ?? 120, // meaningless without notes; kept finite for spans
      t0: melody?.t0 ?? 0.3,
      needsSyllabification: !!melody && !melody.syllables,
    }
  }))
  return { title: show.title, bpm: show.bpm, downbeat: show.downbeat, spell: show.spell, audio: { name: show.audio, bytes: audioBytes, ...wavInfo(audioBytes) }, voices }
}

// Each sounding note's own span in seconds, via 60/bpm and the melody's t0 (words.ts:33-39 at 9ce7771).
export function melodySpans(voice: ImportedVoice): [number, number][] {
  const beat = 60 / voice.melodyBpm
  return voice.notes.map((note) => [voice.t0 + note.startBeat * beat, voice.t0 + (note.startBeat + note.lengthBeat) * beat])
}
