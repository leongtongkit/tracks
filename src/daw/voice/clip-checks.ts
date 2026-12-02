// Two questions the studio asks about clips before any voice code is loaded.

import type { Clip, Project } from '../project'

/** A fitted clip's record still holds while its words and its note starts are the ones it was fitted to. */
export function fitMatches(clip: Clip): boolean {
  const fit = clip.fit
  if (!fit || clip.lyrics !== fit.lyrics) return false
  const starts = clip.notes.map(n => n.start).sort((a, b) => a - b)
  return starts.length === fit.starts.length && starts.every((n, j) => n === fit.starts[j])
}

/** Does this project need the voice engine at all? */
export function hasVoice(project: Project): boolean {
  return project.tracks.some(t => t.kind === 'voice' && t.clips.some(c => c.notes.length || c.speech?.text.trim() || c.beat?.steps.some(Boolean)))
}
