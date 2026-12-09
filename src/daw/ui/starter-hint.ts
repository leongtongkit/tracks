import { t } from '../../i18n/i18n'
import { track } from '../analytics'
import type { DawApp } from '../daw-app'

/** Clear timeline and session clips while preserving the tracks and their settings. */
export function clearTrackClips(project: DawApp['project']): void {
  for (const channel of project.tracks) {
    channel.clips = []
    channel.session = []
  }
}

/** Show the starter hint until it is dismissed or the song is edited. */
export function showStarterHint(app: DawApp, arrange: HTMLElement, onClear: () => void): () => void {
  const line = document.createElement('div')
  line.className = 'starter-hint'
  const label = document.createElement('span')
  label.textContent = t('This is a starter beat: change it, or clear it.')
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.dataset.track = 'scrim.starter_clear'
  clear.textContent = t('Clear tracks')
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.dataset.track = 'scrim.starter_dismiss'
  dismiss.setAttribute('aria-label', t('Hide this tip'))
  dismiss.textContent = '×'
  line.append(label, clear, dismiss)
  arrange.querySelector('.arrange-body')!.before(line)

  const hide = (): void => {
    line.remove()
    app.editListeners.delete(hide)
  }
  app.editListeners.add(hide)
  clear.addEventListener('click', () => {
    track('starter_clear')
    onClear()
    hide()
    app.transport.stop()
    app.song?.allNotesOff()
    app.emit('transport')
    app.checkpoint('clear tracks', false)
    clearTrackClips(app.project)
    app.selectedClip = null
    app.emit('tracks', 'clips', 'selection')
  })
  dismiss.addEventListener('click', () => { track('starter_hint_dismiss'); hide() })
  return hide
}
