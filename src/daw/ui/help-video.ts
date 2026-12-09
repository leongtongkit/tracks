import { t } from '../../i18n/i18n'
import { track } from '../analytics'
// "Watch how" links: a small quiet button on a studio panel that opens that panel's how-to
// video in a player on top of the studio. The video element is made only when it is opened.

export type VideoName = 'controls' | 'sound_design' | 'mixing' | 'sheet' | 'export' | 'clips' | 'saving' | 'drums' | 'recording' | 'singing'

// the file name stem under /media (the help page uses the same files)
const FILE: Record<VideoName, string> = {
  controls: 'controls',
  sound_design: 'sound-design',
  mixing: 'mixing',
  sheet: 'sheet',
  export: 'export',
  clips: 'clips',
  saving: 'saving',
  drums: 'drums',
  recording: 'recording',
  singing: 'singing',
}

export function openHelpVideo(video: VideoName): void {
  const file = FILE[video]
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay help-video-overlay'
  const card = document.createElement('div')
  card.className = 'help-card help-video-card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t('How-to video'))
  card.addEventListener('click', e => e.stopPropagation())

  const close = document.createElement('button')
  close.dataset.track = 'help.video_close'
  close.type = 'button'
  close.className = 'seg-btn help-close help-close-top'
  close.textContent = t('Close')

  const el = document.createElement('video')
  el.controls = true
  el.playsInline = true
  el.preload = 'none'
  el.poster = `/media/${file}-howto-poster.jpg`
  const source = document.createElement('source')
  source.src = `/media/${file}-howto.mp4`
  source.type = 'video/mp4'
  const captions = document.createElement('track')
  captions.kind = 'captions'
  captions.src = `/media/${file}-howto.en.vtt`
  captions.srclang = 'en'
  captions.label = 'English'
  captions.default = true
  el.append(source, captions)
  el.addEventListener('play', () => track('help_video_play', { video, from: 'panel' }), { once: true })

  card.append(close, el)
  overlay.appendChild(card)

  const stop = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return
    e.stopImmediatePropagation()
    e.preventDefault()
    shut()
  }
  const shut = (): void => {
    el.pause()
    el.removeAttribute('src')
    source.remove()
    el.load()
    window.removeEventListener('keydown', stop, true)
    overlay.remove()
  }
  close.addEventListener('click', shut)
  overlay.addEventListener('click', shut)
  // other keys stay out of the studio behind (Space, Delete ...)
  overlay.addEventListener('keydown', e => e.stopPropagation())
  window.addEventListener('keydown', stop, true)
  document.body.appendChild(overlay)
  close.focus()
}

export function watchLink(video: VideoName): HTMLElement {
  const b = document.createElement('button')
  b.dataset.track = `help.panel_video.${video}`
  b.type = 'button'
  b.className = 'watch-how'
  b.textContent = t('Watch how')
  b.addEventListener('click', () => openHelpVideo(video))
  return b
}
