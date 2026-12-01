import { t } from '../../i18n/i18n'
import { featureUse } from '../analytics'
// Session view: a scenes × tracks grid of clip slots. Launch a slot to loop it
// on its track (overriding the arrangement, quantised to the next bar); launch a
// scene row to fire the whole row. Fill an empty slot from the selected
// arrangement clip (or a new empty clip). Toggled from the transport bar.

import type { DawApp } from '../daw-app'

export function buildSessionGrid(app: DawApp): { toggle(): void } {
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay hidden'
  const card = document.createElement('div')
  card.className = 'help-card session-card'
  card.addEventListener('click', e => e.stopPropagation())

  const head = document.createElement('div')
  head.className = 'session-head'
  const title = document.createElement('h2')
  title.textContent = t('Session')
  head.appendChild(title)
  const stopAll = document.createElement('button')
  stopAll.dataset.track = 'clip.session_stop_all'
  stopAll.type = 'button'
  stopAll.className = 'seg-btn'
  stopAll.textContent = t('Stop all')
  stopAll.addEventListener('click', () => app.stopAllSession())
  head.appendChild(stopAll)
  const addScene = document.createElement('button')
  addScene.dataset.track = 'clip.scene_add'
  addScene.type = 'button'
  addScene.className = 'seg-btn'
  addScene.textContent = t('+ Scene')
  addScene.addEventListener('click', () => app.addScene())
  head.appendChild(addScene)
  const close = document.createElement('button')
  close.dataset.track = 'clip.session_close'
  close.type = 'button'
  close.className = 'help-close'
  close.textContent = t('Done')
  close.addEventListener('click', () => hide())
  head.appendChild(close)
  card.appendChild(head)

  const grid = document.createElement('div')
  grid.className = 'session-grid'
  card.appendChild(grid)

  const hint = document.createElement('p')
  hint.className = 'audio-hint'
  hint.textContent = t('Click a clip to launch it (loops from the next bar); click again to stop. ▶ on a scene row launches every clip in it. Fill an empty slot with the clip selected in the arrangement, or a blank 4-beat clip.')
  card.appendChild(hint)

  overlay.appendChild(card)
  overlay.addEventListener('click', () => hide())
  document.body.appendChild(overlay)

  let open = false

  const sceneCount = (): number => {
    let n = Math.max(4, app.project.scenes.length)
    for (const track of app.project.tracks) n = Math.max(n, track.session.length)
    return n
  }

  function render(): void {
    grid.innerHTML = ''
    const tracks = app.project.tracks
    grid.style.gridTemplateColumns = `120px repeat(${tracks.length}, minmax(110px, 1fr))`

    // header row: empty corner + track names
    grid.appendChild(cell('session-corner', t('Scenes')))
    for (const t of tracks) grid.appendChild(cell('session-track-head', t.name))

    const scenes = sceneCount()
    for (let s = 0; s < scenes; s++) {
      // scene launch + name
      const sceneCell = document.createElement('div')
      sceneCell.className = 'session-scene'
      const launch = document.createElement('button')
      launch.dataset.track = 'clip.scene_launch'
      launch.type = 'button'
      launch.className = 'session-scene-launch'
      launch.textContent = '▶'
      launch.title = t('Launch every clip in this scene')
      launch.addEventListener('click', () => app.launchScene(s))
      const name = document.createElement('span')
      name.textContent = app.project.scenes[s]?.name ?? t('Scene {n}', { n: s + 1 })
      sceneCell.appendChild(launch)
      sceneCell.appendChild(name)
      grid.appendChild(sceneCell)

      // a slot per track
      for (const track of tracks) {
        const clip = track.session[s] ?? null
        const slot = document.createElement('div')
        slot.className = 'session-slot' + (clip ? ' session-filled' : ' session-empty')
        const playing = app.isSlotPlaying(track.id, s)
        if (playing) slot.classList.add('session-playing')
        if (clip) {
          const play = document.createElement('button')
          play.dataset.track = 'clip.session_toggle'
          play.type = 'button'
          play.className = 'session-clip'
          play.textContent = playing ? t('■ playing') : `▶ ${clip.notes.length ? t('{n} notes', { n: clip.notes.length }) : clip.audio ? t('audio') : t('clip')}`
          play.title = playing ? t('Stop') : t('Launch this clip')
          play.addEventListener('click', () => (playing ? app.stopSlot(track.id) : app.launchSlot(track.id, s)))
          slot.appendChild(play)
          const edit = document.createElement('button')
          edit.dataset.track = 'clip.session_edit'
          edit.type = 'button'
          edit.className = 'session-edit'
          edit.textContent = '✎'
          edit.title = t('Edit this clip in the piano roll')
          edit.addEventListener('click', () => {
            app.editSessionSlot(track.id, s)
            hide() // reveal the editor underneath
          })
          slot.appendChild(edit)
          const clr = document.createElement('button')
          clr.dataset.track = 'clip.session_clear'
          clr.type = 'button'
          clr.className = 'session-clear'
          clr.textContent = '×'
          clr.title = t('Clear this slot')
          clr.addEventListener('click', e => { app.clearSlot(track.id, s); featureUse('clip', 'delete', e.detail === 0 ? 'key' : 'click') })
          slot.appendChild(clr)
        } else {
          const add = document.createElement('button')
          add.dataset.track = 'clip.session_add'
          add.type = 'button'
          add.className = 'session-add'
          add.textContent = '+'
          add.title = t('Fill from the selected arrangement clip (or a blank clip)')
          add.addEventListener('click', e => {
            const selected = app.selectedClip && app.selectedClip.trackId === track.id && app.clip(app.selectedClip)
            app.captureToSlot(track.id, s)
            featureUse('clip', selected ? 'copy' : 'draw', e.detail === 0 ? 'key' : 'click')
          })
          slot.appendChild(add)
        }
        grid.appendChild(slot)
      }
    }
  }

  function cell(cls: string, text: string): HTMLElement {
    const el = document.createElement('div')
    el.className = cls
    el.textContent = text
    return el
  }

  // keep the grid live while open (launch state + track changes)
  const refresh = (): void => {
    if (open) render()
  }
  app.on('tracks', refresh)
  app.on('transport', refresh)

  function hide(): void {
    open = false
    overlay.classList.add('hidden')
  }

  return {
    toggle(): void {
      open = !open
      if (open) {
        render()
        overlay.classList.remove('hidden')
      } else {
        overlay.classList.add('hidden')
      }
    },
  }
}
