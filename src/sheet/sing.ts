// The sheet music editor sings its Vocal part: a copy of the score's project whose Vocal track is a
// singing voice track carrying the lyrics (YuE2 section tags dropped), shared with the studio hand-off.
import { MAX_LYRICS, newTrack, type Project } from '../daw/project'

export function singableLyrics(text: string): string {
  return text.replace(/\[[^\]]*\]/g, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ')
}

export function vocalTrackIndex(project: Project): number {
  const vocal = project.tracks.findIndex(t => /^vocal/i.test(t.name))
  return vocal >= 0 ? vocal : project.tracks.findIndex(t => t.name !== 'Chords' && t.clips.some(c => c.notes.length > 0))
}

export function withSinging(project: Project, lyrics: string): Project {
  const result = structuredClone(project)
  const index = vocalTrackIndex(result)
  if (index < 0) return result
  const old = result.tracks[index]
  const voice = newTrack(old.name, { kind: 'voice' })
  voice.id = old.id
  for (const key of ['volume', 'pan', 'mute', 'solo'] as const) {
    if (key in old.mixer) Object.assign(voice.mixer, { [key]: old.mixer[key] })
  }
  voice.clips = old.clips
  for (const clip of voice.clips) delete clip.lyrics

  const chunks: string[] = []
  let chunk = ''
  for (const word of singableLyrics(lyrics).split(' ').filter(Boolean)) {
    let rest = word
    while (rest.length > MAX_LYRICS) {
      if (chunk) { chunks.push(chunk); chunk = '' }
      chunks.push(rest.slice(0, MAX_LYRICS))
      rest = rest.slice(MAX_LYRICS)
    }
    if (rest) {
      if (chunk && chunk.length + 1 + rest.length > MAX_LYRICS) { chunks.push(chunk); chunk = '' }
      chunk = chunk ? `${chunk} ${rest}` : rest
    }
  }
  if (chunk) chunks.push(chunk)
  const clips = [...voice.clips].sort((a, b) => a.start - b.start)
  const first = clips.findIndex(c => c.notes.length > 0)
  if (first >= 0) chunks.forEach((text, i) => { if (clips[first + i]) clips[first + i].lyrics = text })
  result.tracks[index] = voice
  return result
}
