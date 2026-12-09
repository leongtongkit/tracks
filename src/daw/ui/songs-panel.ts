import { t } from '../../i18n/i18n'
// Songs panel: rename the song, start a new one (empty or from a starter), and
// open or delete the songs kept in this browser. Same card style as the help
// and settings panels; Esc, Close and a click outside all close it.

import type { DawApp } from '../daw-app'
import type { SongLibrary } from '../library'
import { TEMPLATE_IDS, TEMPLATE_LABELS, type TemplateId } from '../templates'
import { watchLink } from './help-video'
import { confirmStart } from './start-confirm'

export interface SongsPanelDeps {
  app: DawApp
  library: SongLibrary
  startEmpty(): void
  startTemplate(id: TemplateId): void
  openSong(id: string): void
  openShow(files: File[]): Promise<void>
  deleted(): void
}

export interface SongsPanel {
  toggle(): void
  close(): void
  refresh(): void // redraw the list if the window is open
}

export function songTitle(name: string): string {
  return name.trim() || 'Untitled'
}

// The name a songs-list row (and its Delete question) shows for a kept song.
// The open song's row shows the live project name: a rename reaches the
// library entry only on the next debounced autosave, so the entry can still
// carry the old name right after a rename.
export function songRowTitle(entryName: string, isOpen: boolean, openName: string): string {
  return songTitle(isOpen ? openName : entryName)
}

export function buildSongsPanel(deps: SongsPanelDeps): SongsPanel {
  const { app, library } = deps
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay hidden'
  const card = document.createElement('div')
  card.className = 'help-card songs-card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t('Songs'))
  card.addEventListener('click', e => e.stopPropagation())

  const close = document.createElement('button')
  close.dataset.track = 'menu.songs_close'
  close.type = 'button'
  close.className = 'seg-btn help-close help-close-top'
  close.textContent = t('Close')
  card.appendChild(close)

  const title = document.createElement('h2')
  title.textContent = t('Songs')
  card.appendChild(title)
  card.appendChild(watchLink('saving'))

  const heading = (text: string): HTMLElement => {
    const h = document.createElement('h3')
    h.className = 'songs-heading'
    h.textContent = text
    card.appendChild(h)
    return h
  }

  heading(t('Song name'))
  const nameInput = document.createElement('input')
  nameInput.dataset.track = 'menu.song_rename'
  nameInput.type = 'text'
  nameInput.className = 'songs-name'
  nameInput.maxLength = 60
  nameInput.setAttribute('aria-label', t('Song name'))
  nameInput.addEventListener('input', () => {
    app.checkpoint('rename song')
    app.project.name = nameInput.value.slice(0, 60)
    app.emit('project')
  })
  nameInput.addEventListener('change', () => {
    if (!nameInput.value.trim()) {
      app.checkpoint('rename song')
      app.project.name = 'Untitled'
      nameInput.value = 'Untitled'
      app.emit('project')
    }
  })
  card.appendChild(nameInput)

  heading(t('Start a new song'))
  const starters = document.createElement('div')
  starters.className = 'songs-starters'
  const starter = (label: string, run: () => void): void => {
    const b = document.createElement('button')
    b.dataset.track = 'menu.song_start'
    b.type = 'button'
    b.className = 'seg-btn'
    b.textContent = label
    b.addEventListener('click', run)
    starters.appendChild(b)
  }
  starter(t('New empty song'), () => deps.startEmpty())
  for (const id of TEMPLATE_IDS) starter(TEMPLATE_LABELS[id], () => deps.startTemplate(id))
  // track: none (hidden input)
  const showInput = document.createElement('input')
  showInput.type = 'file'
  showInput.setAttribute('webkitdirectory', '')
  showInput.multiple = true
  showInput.hidden = true
  const showButton = document.createElement('button')
  showButton.type = 'button'
  showButton.className = 'seg-btn'
  showButton.dataset.track = 'menu.open_show'
  showButton.textContent = t('Open a duet show…')
  showButton.addEventListener('click', () => showInput.click())
  showInput.addEventListener('change', () => {
    const files = Array.from(showInput.files ?? [], file => {
      const name = file.name.split(/[\\/]/).pop() || file.name
      return name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified })
    })
    showInput.value = ''
    if (files.length) void deps.openShow(files).catch(error => alert((error as Error).message))
  })
  starters.append(showButton, showInput)
  card.appendChild(starters)

  heading(t('My songs in this browser'))
  const list = document.createElement('ul')
  list.className = 'songs-list'
  card.appendChild(list)

  const render = (): void => {
    if (document.activeElement !== nameInput) nameInput.value = app.project.name
    list.textContent = ''
    const songs = library.list()
    if (!songs.length) {
      const empty = document.createElement('li')
      empty.className = 'songs-empty'
      empty.textContent = t('No songs kept here yet. Songs you work on are kept here while autosave is on.')
      list.appendChild(empty)
      return
    }
    const current = library.currentId()
    for (const s of songs) {
      const isOpen = s.id === current
      const shown = songRowTitle(s.name, isOpen, app.project.name)
      const li = document.createElement('li')
      li.className = 'songs-row'
      const info = document.createElement('span')
      info.className = 'songs-info'
      const name = document.createElement('span')
      name.className = 'songs-title'
      name.textContent = isOpen ? t('{name} (open now)', { name: shown }) : shown
      const when = document.createElement('span')
      when.className = 'songs-when'
      when.textContent = new Date(s.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      info.append(name, when)
      const open = document.createElement('button')
      open.dataset.track = 'menu.song_open'
      open.type = 'button'
      open.className = 'seg-btn'
      open.textContent = t('Open')
      open.addEventListener('click', () => deps.openSong(s.id))
      const del = document.createElement('button')
      del.dataset.track = 'menu.song_delete'
      del.type = 'button'
      del.className = 'seg-btn'
      del.textContent = t('Delete')
      del.addEventListener('click', () => {
        const question = isOpen
          ? t('“{name}” is the song open now. Delete it from this browser? It stays open, but it is no longer kept here. This cannot be undone.', { name: shown })
          : t('Delete “{name}” from this browser? This cannot be undone.', { name: shown })
        confirmStart(question, t('Delete'), () => {
          library.remove(s.id)
          render()
          deps.deleted()
        })
      })
      li.append(info, open, del)
      list.appendChild(li)
    }
  }

  const hide = (): void => overlay.classList.add('hidden')
  close.addEventListener('click', hide)
  overlay.addEventListener('click', e => {
    if (e.target === overlay) hide()
  })
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hide()
  })
  overlay.appendChild(card)
  document.body.appendChild(overlay)
  app.on('project', () => {
    if (!overlay.classList.contains('hidden')) render()
  })

  return {
    toggle: () => {
      overlay.classList.toggle('hidden')
      if (!overlay.classList.contains('hidden')) render()
    },
    close: hide,
    refresh: () => {
      if (!overlay.classList.contains('hidden')) render()
    },
  }
}
