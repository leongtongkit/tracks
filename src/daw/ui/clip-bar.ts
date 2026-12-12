import { t } from '../../i18n/i18n'
import { track } from '../analytics'
import type { DawApp } from '../daw-app'
import type { Clip } from '../project'
import { applyAutotune, matchClipTempo, showClipChords, showClipCleanup, showClipNotes, turnClipIntoNotes } from './audio-editor'

const STORAGE_KEY = 'tracks.clipbar.v1'
type ClipRef = { trackId: string; clipId: string }
export type ClipBarState = { lastNewAudioClip: ClipRef | null; selectedClip: ClipRef | null; dismissed: boolean }

export function shouldShowClipBar(state: ClipBarState): boolean {
  const { lastNewAudioClip: last, selectedClip: selected, dismissed } = state
  return !dismissed && !!last && !!selected && last.trackId === selected.trackId && last.clipId === selected.clipId
}

export function clipBarDismissed(): boolean {
  try { return localStorage.getItem(STORAGE_KEY) === 'dismissed' } catch { return false }
}

export function dismissClipBar(): void {
  try { localStorage.setItem(STORAGE_KEY, 'dismissed') } catch { /* storage unavailable */ }
}

export function buildClipBar(app: DawApp, clip: Clip): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'clip-bar'
  bar.addEventListener('pointerdown', e => e.stopPropagation())
  bar.addEventListener('dblclick', e => e.stopPropagation())
  const actions = [
    ['to_notes', t('Turn into notes'), () => turnClipIntoNotes(app, clip)],
    ['show_chords', t('Show chords'), () => showClipChords(app, clip)],
    ['clean_voice', t('Clean up voice'), () => showClipCleanup(app, clip)],
    ['match_tempo', t('Match tempo'), () => matchClipTempo(app, clip)],
    ['fix_notes', t('Fix notes'), () => { void showClipNotes(app, clip) }],
    ['autotune', t('Autotune'), () => applyAutotune(app, clip)],
  ] as const
  for (const [id, label, action] of actions) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'seg-btn'
    button.dataset.track = `clip.bar_${id}`
    button.textContent = label
    button.addEventListener('click', () => {
      app.lastNewAudioClip = null
      bar.remove()
      track('clip_tool', { tool: id, from: 'clip-bar' })
      action()
    })
    bar.appendChild(button)
  }
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.className = 'seg-btn clip-bar-dismiss'
  dismiss.dataset.track = 'clip.bar_dismiss'
  dismiss.textContent = '×'
  dismiss.title = t('Hide these tools')
  dismiss.setAttribute('aria-label', t('Hide these tools'))
  dismiss.addEventListener('click', () => {
    dismissClipBar()
    app.lastNewAudioClip = null
    bar.remove()
    track('clip_bar_dismiss')
  })
  bar.appendChild(dismiss)
  return bar
}
