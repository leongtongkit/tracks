import { t } from '../i18n/i18n'
import { hashToSong } from '../daw/share-link'
import { renderProject } from '../daw/render'
import { track } from '../daw/analytics'
import { KeepAwake } from '../daw/keep-awake'
import { NowPlaying } from '../daw/now-playing'
import { SilentTrack } from '../daw/silent-audio'
import { setPendingSong } from './pending'
import type { Project } from '../daw/project'
import './player.css'

type PlayerState = { state: 'loading' | 'ready' | 'playing' | 'error'; peak: number; durationSec: number }
declare global { interface Window { __tracksPlayer: PlayerState } }

export async function showPlayer(device: 'phone' | 'desktop' | 'embed'): Promise<void> {
  const root = document.getElementById('app')!
  root.replaceChildren()
  const card = document.createElement('section')
  card.className = `shared-player ${device === 'embed' ? 'compact' : ''}`
  root.appendChild(card)
  window.__tracksPlayer = { state: 'loading', peak: 0, durationSec: 0 }
  const song = await hashToSong(location.hash)
  if (!song) {
    window.__tracksPlayer.state = 'error'
    card.innerHTML = `<p>${t("This link doesn't contain a song we can open.")}</p><a data-track="phone.open_studio" href="/studio">${t('Open the studio')}</a>`
    return
  }
  track('shared_open', { device })
  await playSong(song, device)
}

/** play a loaded song (share link or an opened file) in this page */
export async function playSong(song: Project, device: 'phone' | 'desktop' | 'embed', opts: { fromFile?: boolean, decodeFailed?: number } = {}): Promise<void> {
  const root = document.getElementById('app')!
  root.replaceChildren()
  const card = document.createElement('section')
  card.className = `shared-player ${device === 'embed' ? 'compact' : ''}`
  root.appendChild(card)
  window.__tracksPlayer = { state: 'loading', peak: 0, durationSec: 0 }
  const label = document.createElement('div')
  label.className = 'player-label'
  const title = document.createElement('h1')
  title.textContent = song.name
  const subtitle = document.createElement('p')
  // a share link is something someone else sent; a file is the person's own
  subtitle.textContent = opts.fromFile ? t('From your song file') : t('Shared from Tracks')
  label.append(title, subtitle)
  const button = document.createElement('button')
  button.dataset.track = 'phone.play_stop'
  button.type = 'button'
  button.textContent = t('Getting the song ready…')
  button.disabled = true
  const progress = document.createElement('progress')
  progress.max = 1
  progress.value = 0
  progress.setAttribute('aria-label', t('Song progress'))
  const time = document.createElement('span')
  time.textContent = '0:00'
  const controls = document.createElement('div')
  controls.className = 'player-controls'
  controls.append(button, progress, time)
  let stopPlayback = (): void => {}
  const actions = document.createElement('div')
  actions.className = 'player-actions'
  if (device === 'desktop') {
    const remix = document.createElement('button')
    remix.dataset.track = 'phone.remix'
    remix.textContent = t('Remix this')
    remix.className = 'player-remix'
    remix.addEventListener('click', () => {
      stopPlayback()
      setPendingSong(song)
      root.replaceChildren()
      void import('../daw/boot')
    })
    const studio = document.createElement('a')
    studio.dataset.track = 'phone.open_studio'
    studio.href = '/studio'
    studio.textContent = t('Open the studio')
    actions.append(remix, studio)
  } else if (device === 'phone') {
    actions.textContent = opts.fromFile
      ? t('Open the same song file in the studio on a computer to remix it.')
      : t('Open this link on a computer to remix it.')
  } else {
    const link = document.createElement('a')
    link.dataset.track = 'phone.open_studio'
    link.href = 'https://freetracks.app/studio' + location.hash
    link.target = '_blank'
    link.rel = 'noopener'
    link.textContent = t('Make your own on Tracks')
    actions.append(link)
  }
  card.append(label, controls, actions)
  if (opts.decodeFailed) {
    // this device could not decode the song's recordings (they stay silent);
    // the rest of the song still plays, and the person is told, not left guessing
    const note = document.createElement('p')
    note.className = 'player-note'
    note.textContent = t('This phone could not play the recordings in this song; update the phone or open it on a computer.')
    card.append(note)
  }
  try {
    const buffer = await renderProject(song)
    let peak = 0
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel)
      for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]))
    }
    window.__tracksPlayer = { state: 'ready', peak, durationSec: buffer.duration }
    button.textContent = t('Play')
    button.disabled = false
    let context: AudioContext | null = null
    let source: AudioBufferSourceNode | null = null
    let start = 0
    let animation = 0
    const reset = (): void => {
      source = null
      cancelAnimationFrame(animation)
      progress.value = 0
      time.textContent = '0:00'
      button.textContent = t('Play')
      window.__tracksPlayer.state = 'ready'
      // engines keep calling the session "playing" while any audio is live, so
      // the context sleeps when the song does (and wakes on the next play)
      void context?.suspend().catch(() => {})
      playing(false)
    }
    stopPlayback = () => { if (source) { source.onended = null; source.stop(); reset() } }
    const tick = (): void => {
      if (!context || !source) return
      const elapsed = Math.min(buffer.duration, context.currentTime - start)
      progress.value = elapsed / buffer.duration
      time.textContent = `${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`
      animation = requestAnimationFrame(tick)
    }
    // the lock screen and headphone buttons play and pause the song, and the
    // screen stays on while it plays (nothing new to see on the card)
    const nowPlaying = new NowPlaying({
      session: () => navigator.mediaSession,
      makeMetadata: title => new MediaMetadata({ title, artist: 'Tracks' }),
      act: action => {
        if (action === 'play') { if (!source) startPlayback() }
        else stopPlayback()
      },
    })
    const keepAwake = new KeepAwake({
      lock: () => navigator.wakeLock,
      visible: () => document.visibilityState === 'visible',
    })
    // the session is written when the element settles too: engines derive its
    // state from the element on async events and can talk over an earlier write
    const syncSession = (): void => {
      // how long the song is (this player restarts from the top, so position 0):
      // without it an iPhone lock screen shows the name but no transport
      nowPlaying.update(song.name, source !== null, { duration: buffer.duration, playbackRate: 1, position: 0 })
    }
    const silent = new SilentTrack(syncSession)
    const playing = (on: boolean): void => {
      // the element moves first: Safari derives the session's state from it and
      // would talk over a state written while it still plays
      if (on) silent.start()
      else silent.stop()
      syncSession()
      keepAwake.setActive(on)
    }
    const startPlayback = (): void => {
      context ??= new AudioContext()
      void context.resume()
      source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      source.onended = reset
      start = context.currentTime
      source.start()
      button.textContent = t('Stop')
      window.__tracksPlayer.state = 'playing'
      playing(true)
      tick()
    }
    playing(false)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake.visibleAgain() })
    button.addEventListener('click', () => {
      if (source) { stopPlayback(); return }
      startPlayback()
      if (device === 'embed') track('embed_play')
    })
  } catch {
    window.__tracksPlayer.state = 'error'
    button.textContent = t('Could not prepare this song.')
  }
}
