import { t } from '../i18n/i18n'
import { shareableSong, songToHash } from './share-link'
import { clearChords } from './chords/state'
import { pendingSong } from '../player/pending'
import { toast } from '../ui/toast'
import { watchLink } from './ui/help-video'
// Tracks DAW entry: arrangement view + transport + bottom editor panel.
// Array (branding) + Satoshi (body) load via @font-face in style.css; mono
// readout face from @fontsource.
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'

import { analyzeBuffer } from '../test/offline'
import { KeyboardInput } from '../input/keyboard'
import { VoiceKeys } from '../input/voice-keys'
import { initMidi, type MidiSession } from '../input/midi'
import { registerMidiControl } from './midi-control'
import { buildInstrumentEditor, fxRack } from '../ui/panels'
import { Piano } from '../ui/piano'
import { drumKeyNote, padKeyNote } from './percussion-keys'
import { PresetBrowser } from '../ui/preset-browser'
import { DawApp } from './daw-app'
import { exportMidi, importMidi } from './midi'
import { encodeMp3 } from './mp3'
import type { CompressedFormat } from './compressed-export'
import {
  demoSong,
  downloadBlob,
  importProjectJson,
  library,
  loadSession,
  saveSession,
  serializeProjectForFile,
} from './persist'
import { fileBase, hasContent } from './library'
import { buildTemplate, emptySong, isTemplateId, TEMPLATE_IDS, type TemplateId } from './templates'
import { buildSongsPanel, songTitle } from './ui/songs-panel'
import { confirmStart } from './ui/start-confirm'
import { defaultEqBands, defaultMixer, defaultProject, migrateProject, newId, newTrack, projectEndBeat, TempoMap, type Project } from './project'
import { collectEvents } from './transport'
import { KeepAwake } from './keep-awake'
import { NowPlaying } from './now-playing'
import { SilentTrack } from './silent-audio'
import { saveSettings, settings } from './settings'
import { sampleStore } from './samples'
import { buildAudioTrackEditor } from './ui/audio-editor'
import { buildDrumEditor } from './ui/drum-editor'
import { buildPadsEditor } from './ui/pads-editor'
import { buildSamplerEditor } from './ui/sampler-editor'
import { buildSoundFontEditor } from './ui/soundfont-editor'
import { buildVoiceEditor } from './ui/voice-editor'
import { consider, isLight, onLightChange } from './light-mode'
import { syncVoices } from './voice/voice-clips'
import { BEAT_IDS } from './voice/beat-format'
import { soundFontStore } from './soundfont-store'
import { renderProjectToWav } from './render'
import { renderProject } from './render'
import { detectPitch } from './dsp/autotune'
import { ArrangeView } from './ui/arrange'
import { BottomPanel } from './ui/bottom'
import { buildHelpOverlay } from './ui/help'
import { isFirstVisit, showFirstVisitTip } from './ui/first-visit'
import { showStarterHint } from './ui/starter-hint'
import { confirmReplace } from './ui/replace-confirm'
import { takeScore } from '../sheet/handoff'
import { buildSettingsPanel } from './ui/settings-panel'
import { featureUse, isSongInProgress, track } from './analytics'
import { LiveKeysCounter } from './live-keys'
import { coffeeLink } from '../feedback/coffee'
import { watchLeave } from '../feedback/leave'
import { BackupNudge } from './backup-nudge'

const app = new DawApp()
// recover persisted samples (recordings/imports) before anything plays
void sampleStore.loadAll()
// recover persisted SoundFonts so loaded instruments survive a reload
void soundFontStore.loadAll()
// boot: last session if it exists, otherwise the demo song
const savedSession = loadSession()
let tipDismissed = false
try { tipDismissed = localStorage.getItem('tracks.tip.v1') !== null } catch { /* Storage may be unavailable. */ }
const firstVisit = isFirstVisit({ tipDismissed, keptSongs: library.list().length, pendingSong: !!pendingSong,
  search: location.search, savedSession: savedSession !== null })
// the demo and the starter songs are not worth listing until they are changed
library.untouched = [demoSong(), ...TEMPLATE_IDS.map(buildTemplate)]
// first run with the song list: a song in progress becomes its first entry
library.adoptSession(savedSession)
app.project = savedSession ?? demoSong()
syncVoices(app.project, 0) // a song with a voice track starts rendering its singing
track('studio_open')
if (isSongInProgress(savedSession, demoSong())) track('resume_project')

app.armedTrackId = app.project.tracks[0]?.id ?? null
const root = document.getElementById('app')!
const daw = document.createElement('div')
daw.className = 'daw'

const arrange = new ArrangeView(app)
daw.appendChild(arrange.el)

const bottom = new BottomPanel(app)
daw.appendChild(bottom.el)

const help = buildHelpOverlay()
const settingsPanel = buildSettingsPanel(app, () => autosaveChanged())

// synth editors are cached: knob subscriptions live on the track's store, so
// rebuilding each render would leak listeners. Drum/sampler editors hold no
// subscriptions and rebuild from live project data on every mount.
const instrumentCache = new Map<string, HTMLElement>()
// FX racks hold knob subscriptions on the track store → cache them too
const fxCache = new Map<string, HTMLElement>()
// evict editors for deleted tracks so their stores (and knob subscriptions) die
app.on('tracks', () => {
  for (const cache of [instrumentCache, fxCache]) {
    for (const id of cache.keys()) {
      if (!app.track(id)) cache.delete(id)
    }
  }
})
const trackFxRack = (trackId: string): HTMLElement | null => {
  const store = app.song?.store(trackId)
  if (!store) return null
  let rack = fxCache.get(trackId)
  if (!rack) {
    rack = document.createElement('div')
    rack.className = 'track-fx'
    const tag = document.createElement('span')
    tag.className = 'mix-tag'
    tag.textContent = t('Insert FX')
    rack.appendChild(tag)
    rack.appendChild(fxRack(store))
    fxCache.set(trackId, rack)
  }
  return rack
}
// on-screen keyboard shown under melodic instruments — same two-manual layout +
// computer-key hints as the synth page; clicking/touching plays the armed track.
const playPiano = new Piano({
  noteOn: n => app.liveNoteOn(n),
  noteOff: n => app.liveNoteOff(n),
})
const pianoSlot = document.createElement('div')
pianoSlot.className = 'instrument-piano'
const pianoHead = document.createElement('div')
pianoHead.className = 'piano-head'
const pianoLabel = document.createElement('span')
pianoLabel.className = 'piano-label'
pianoLabel.textContent = t('Keyboard — your computer keys play these notes')
const pianoToggle = document.createElement('button')
pianoToggle.dataset.track = 'instrument.keyboard_toggle'
pianoToggle.type = 'button'
pianoToggle.className = 'seg-btn piano-toggle'
const syncPiano = (): void => {
  const open = settings.showKeyboard
  pianoToggle.textContent = open ? t('Hide keyboard') : t('Show keyboard')
  pianoToggle.title = open ? t('Hide the on-screen keyboard (your computer keys still play)') : t('Show an on-screen keyboard you can click')
  pianoToggle.setAttribute('aria-expanded', String(open))
  playPiano.el.style.display = open ? '' : 'none'
  pianoSlot.classList.toggle('instrument-piano-closed', !open)
}
pianoToggle.addEventListener('click', () => {
  settings.showKeyboard = !settings.showKeyboard
  saveSettings()
  syncPiano()
})
pianoHead.appendChild(pianoLabel)
pianoHead.appendChild(pianoToggle)
pianoSlot.appendChild(pianoHead)
pianoSlot.appendChild(playPiano.el)
syncPiano()
const MELODIC = new Set<string>(['synth', 'sampler', 'soundfont'])

bottom.setInstrumentMount((host, trackId) => {
  const track = app.track(trackId)
  if (!track) return
  app.ensureAudio()
  if (track.kind === 'bus') {
    const note = document.createElement('p')
    note.className = 'bottom-hint'
    note.textContent = t('Group bus — route other tracks into it (their mixer “Out” menu). Shape the whole group with this strip’s EQ, dynamics, and insert FX, then ride one fader.')
    host.appendChild(note)
    const rack = trackFxRack(trackId)
    if (rack) host.appendChild(rack)
    return
  }
  if (track.kind !== 'synth') {
    const editor =
      track.kind === 'drums'
        ? buildDrumEditor(app, trackId)
        : track.kind === 'sampler'
          ? buildSamplerEditor(app, trackId)
          : track.kind === 'pads'
            ? buildPadsEditor(app, trackId)
            : track.kind === 'soundfont'
              ? buildSoundFontEditor(app, trackId)
              : track.kind === 'voice'
                ? buildVoiceEditor(app, trackId)
                : buildAudioTrackEditor(app, trackId)
    host.appendChild(editor)
    const rack = trackFxRack(trackId)
    if (rack) editor.appendChild(rack)
    if (MELODIC.has(track.kind)) host.appendChild(pianoSlot)
    return
  }
  const store = app.song?.store(trackId)
  if (!store) return
  let editor = instrumentCache.get(trackId)
  if (!editor) {
    editor = document.createElement('div')
    editor.className = 'instrument-host'
    const browser = new PresetBrowser(store)
    browser.showLoaded(store.getPatch())
    browser.el.classList.add('instrument-presets')
    editor.appendChild(browser.el)
    editor.appendChild(buildInstrumentEditor(store))
    store.subscribeAll((_v, path) => {
      if (path === '*') app.presetLoaded(trackId, store.getPatch().name)
    })
    instrumentCache.set(trackId, editor)
  }
  host.appendChild(editor)
  host.appendChild(pianoSlot) // synth is melodic → show the keyboard
})

root.appendChild(daw)
const foldFirstVisitTip = showFirstVisitTip(firstVisit)

// timers wrapped: the browser's setTimeout throws when called as a method of another object
const liveKeys = new LiveKeysCounter(() => Date.now(), (fn, ms) => setTimeout(fn, ms), t => clearTimeout(t),
  (method, count) => featureUse('live_keys', 'play', method, { count }))
window.addEventListener('pagehide', () => liveKeys.flush())
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') liveKeys.flush() })

// musical keyboard (same two-manual layout as the synth) plays the armed track
// and lights the matching keys on the instrument-section piano
const BEAT_PAD_CODES = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0']
const keys = new KeyboardInput({
  noteOn: n => {
    app.liveNoteOn(n)
    playPiano.highlight(n, true)
    liveKeys.note('key')
  },
  noteOff: n => {
    app.liveNoteOff(n)
    playPiano.highlight(n, false)
  },
  allNotesOff: () => {
    app.song?.allNotesOff()
    app.stopLiveVoice()
    playPiano.clearHighlights()
  },
  octaveChanged: o => playPiano.setOctave(o),
  bend: s => app.liveBend(s),
  // over the piano roll, Shift selects notes (box or shift-click), so it does not bend what is playing
  shiftSelects: () => document.querySelector('.proll-scroll:hover') !== null,
  // drum/pad tracks remap keys to specific voices instead of chromatic notes
  noteForCode: (() => {
    const voiceKeys = new VoiceKeys()
    return code => {
      const track = app.armedTrackId ? app.track(app.armedTrackId) : undefined
      const kind = track?.kind
      if (kind === 'voice') {
        // a beat clip: keys 1 to 0 are the pads (the site's Beatbox keys); the others hum the bass
        const pad = BEAT_PAD_CODES.indexOf(code)
        if (pad >= 0 && track && app.liveClip(track)?.beat) {
          app.beatPad(track.id, BEAT_IDS[pad])
          liveKeys.note('key')
          return null
        }
        const voice = track?.voice
        const mix = voice?.mix ?? { female: voice?.body === 'female' ? 1 : 0, child: voice?.body === 'child' ? 1 : 0 }
        return voiceKeys.noteFor(code, mix)
      }
      if (kind === 'drums') return drumKeyNote(code) ?? null
      if (kind === 'pads') return padKeyNote(code) ?? null
      return undefined
    }
  })(),
})

// a Shift held from elsewhere that then presses in the roll is selecting: its bend lets go
document.addEventListener('pointerdown', e => {
  if (e.shiftKey && (e.target as Element | null)?.closest?.('.proll-scroll')) keys.releaseShiftBend()
}, true)

// hardware MIDI keyboard plays + records into the armed track (velocity +
// pitch-bend + sustain pedal). Requested once, on the first user gesture.
let midiSession: MidiSession | null = null
let midiInitStarted = false
registerMidiControl(
  () => midiSession?.inputs ?? [],
  name => midiSession?.setActiveInput(name),
)
async function initDawMidi(): Promise<void> {
  if (midiInitStarted) return
  midiInitStarted = true
  midiSession = await initMidi({
    noteOn: (n, v) => {
      // looper mode maps the bottom two octaves' worth of pads: 60–67 launch,
      // 68–75 record (fixed mapping, no learn yet — stated in the panel)
      if (app.looperMode && n >= 60 && n < 76) {
        const tracks = app.project.tracks
        const idx = n >= 68 ? n - 68 : n - 60
        if (idx < tracks.length) {
          if (n >= 68) void app.looperRecord(tracks[idx].id)
          else if (app.isSlotPlaying(tracks[idx].id, app.looperScene)) app.stopSlot(tracks[idx].id)
          else if (tracks[idx].session[app.looperScene]) app.launchSlot(tracks[idx].id, app.looperScene)
          return
        }
      }
      app.liveNoteOn(n, v)
      liveKeys.note('midi')
    },
    onConnect: () => featureUse('midi', 'connect', 'midi'),
    noteOff: n => app.liveNoteOff(n),
    bend: s => app.liveBend(s),
  })
  midiSession.setActiveInput(settings.midiInput)
}

// looper performance keys, capture phase: the digits are beat pads on voice
// tracks, so the looper must see them first while its mode is on
document.addEventListener('keydown', e => {
  if (!app.looperMode) return
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable || target.tagName === 'SELECT')) return
  const slotKeys = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8']
  const idx = slotKeys.indexOf(e.code)
  if (idx !== -1) {
    const tracks = app.project.tracks
    if (idx >= tracks.length) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.shiftKey) app.setMixer(tracks[idx].id, { mute: !tracks[idx].mixer.mute })
    else if (app.isSlotPlaying(tracks[idx].id, app.looperScene)) app.stopSlot(tracks[idx].id)
    else if (tracks[idx].session[app.looperScene]) app.launchSlot(tracks[idx].id, app.looperScene)
  } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
    e.preventDefault()
    e.stopImmediatePropagation()
    app.setLooperCrossfade(app.looperCrossfadeValue() + (e.code === 'BracketRight' ? 0.05 : -0.05))
  }
}, true)

export { bottom }

// autosave on every document change, debounced
let saveTimer: ReturnType<typeof setTimeout> | undefined
for (const ev of ['project', 'tracks', 'clips', 'mixer'] as const) {
  app.on(ev, () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (!settings.autosave) return
      showStorageFull(saveSession(app) === 'full')
      songsPanel.refresh() // a song kept for the first time joins the open list
    }, 900)
  })
}
window.addEventListener('beforeunload', () => {
  if (settings.autosave) saveSession(app)
})
// A share link opened in this tab only changes the #hash, which does not load
// a new page: reload so it opens in the player (the song is saved on unload).
window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#s=')) location.reload()
})

// ---------- songs: new, templates, my songs ----------

let closeShow: (() => void) | null = null
let hideStarterHint: (() => void) | null = null

// swap the open song for another; `kept` is its entry in the song list, if any
function loadSong(project: Project, kept: string | null): Promise<void> {
  // the picked save file belongs to the song being replaced, never the next
  // one — without this, Save after a switch writes over the previous song's file
  songFileHandle = null
  // and the next song does not inherit the previous one's decode warning
  decodeNote.hidden = true
  hideStarterHint?.()
  hideStarterHint = null
  closeShow?.()
  closeShow = null
  app.transport.stop()
  app.emit('transport')
  app.song?.allNotesOff()
  app.stopLiveVoice()
  app.history.clear()
  app.project = project
  app.selectedClip = null
  // the chord lane belonged to the previous song's clip
  clearChords()
  app.armedTrackId = project.tracks[0]?.id ?? null
  library.setCurrent(kept)
  const ready = app.song?.syncTracks(project) ?? Promise.resolve()
  app.emit('tracks', 'clips', 'project', 'selection')
  return ready
}

// Never lose work silently: a song with content that is safely in the song list
// gets a short question; one that is not gets Save first / Replace / Cancel.
function switchSong(opts: { message: (name: string) => string; startLabel: string; go: () => void }): void {
  const cur = app.project
  if (!hasContent(cur) || !library.worthKeeping(cur)) {
    opts.go()
    return
  }
  let kept = library.isKept(cur)
  if (!kept && settings.autosave) {
    showStorageFull(saveSession(app) === 'full')
    kept = library.isKept(cur)
  }
  if (kept) confirmStart(opts.message(songTitle(cur.name)), opts.startLabel, opts.go)
  else confirmReplace(saveProject, opts.go)
}

const newMessage = (name: string): string => t('Start a new song? “{name}” stays in My songs in this browser.', { name })
const openMessage = (name: string): string => t('Open this song? “{name}” stays in My songs in this browser.', { name })

function startEmpty(): void {
  switchSong({
    message: newMessage,
    startLabel: t('Start new'),
    go: () => {
      loadSong(emptySong(), null)
      track('new_song', { template: 'empty' })
      songsPanel.close()
    },
  })
}

function startTemplate(id: TemplateId, from: 'studio' | 'guide' | 'first-visit', onReady?: (ready: Promise<void>) => void): void {
  switchSong({
    message: newMessage,
    startLabel: t('Start new'),
    go: () => {
      const ready = loadSong(buildTemplate(id), null)
      onReady?.(ready)
      track('new_song', { template: id })
      track('template_open', { template: id, from })
      songsPanel.close()
    },
  })
}

function openKeptSong(id: string): void {
  if (id === library.currentId()) {
    songsPanel.close()
    return
  }
  switchSong({
    message: openMessage,
    startLabel: t('Open song'),
    go: () => {
      const project = library.open(id)
      if (!project) return
      loadSong(project, id)
      songsPanel.close()
    },
  })
}

// open a show folder as its own song (the Songs panel's folder picker and /studio?show=<id> links)
async function openShow(files: File[]): Promise<void> {
  const [{ DuetShow, clearActiveShow, foldShowLyrics }, { ShowPanel }, { importShow }] = await Promise.all([
    import('./ui/duet/duet-show'), import('./ui/duet/show-panel'), import('../show/import'),
  ])
  // parse and fold first: a broken folder or unfoldable lyrics reject here, before
  // the open song is touched
  const show = await importShow(files)
  await foldShowLyrics(show)
  // a show is its own song: start from an empty one, with the same never-lose-work guard as the other song starts
  // (loadSong closes a show already open, so Cancel leaves it and its Show tab as they were)
  const build = async (): Promise<void> => {
    await loadSong(emptySong(), null)
    await DuetShow.openParsed(app, show)
    const panel = new ShowPanel(app)
    const tabs = bottom.el.querySelector<HTMLElement>('.bottom-tabs')!
    const body = bottom.el.querySelector<HTMLElement>('.bottom-body')!
    let selected = false
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'seg-btn'
    button.dataset.track = 'clip.panel.show'
    button.textContent = t('Show')
    const hide = () => { selected = false; panel.stop(); panel.el.hidden = true; body.style.display = '';  button.classList.remove('seg-on') }
    button.addEventListener('click', () => {
      selected = true
      for (const other of tabs.querySelectorAll('.seg-on')) other.classList.remove('seg-on')
      button.classList.add('seg-on')
      body.style.display = 'none'
      panel.el.hidden = false
      panel.start()
    })
    const observer = new MutationObserver(() => {
      if (!button.isConnected) { hide(); tabs.appendChild(button) }
    })
    const onTabClick = (e: MouseEvent) => { if (e.target !== button && selected) hide() }
    tabs.addEventListener('click', onTabClick)
    observer.observe(tabs, { childList: true })
    tabs.appendChild(button)
    panel.el.hidden = true
    body.after(panel.el)
    closeShow = () => { observer.disconnect(); tabs.removeEventListener('click', onTabClick); hide(); button.remove(); panel.destroy(); clearActiveShow() }
    songsPanel.close()
  }
  switchSong({ message: newMessage, startLabel: t('Start new'), go: () => { void build().catch(e => alert((e as Error).message)) } })
}

const songsPanel = buildSongsPanel({
  app,
  library,
  startEmpty,
  startTemplate: id => startTemplate(id, 'studio'),
  openSong: openKeptSong,
  openShow,
  deleted: () => showNotice(),
})

// the song name sits next to the logo and opens the panel
const songLabel = document.createElement('button')
songLabel.dataset.track = 'toolbar.songs'
songLabel.type = 'button'
songLabel.className = 'song-name'
songLabel.title = t('Rename, start, or open a song')
songLabel.addEventListener('click', () => songsPanel.toggle())
const showSongName = (): void => {
  songLabel.textContent = songTitle(app.project.name)
}
showSongName()
app.on('project', showSongName)
arrange.el.querySelector('.brand')?.after(songLabel)

// the lock screen and headphone buttons play and pause the song, and the
// screen stays on while it plays or records (nothing new to see on screen)
const nowPlaying = new NowPlaying({
  session: () => navigator.mediaSession,
  makeMetadata: title => new MediaMetadata({ title, artist: 'Tracks' }),
  act: action => {
    if (action === 'play') {
      if (!app.transport.playing && !app.playPending) app.togglePlay()
    } else if (app.transport.playing || app.playPending) {
      app.togglePlay()
      if (action === 'stop') app.rewind()
    }
  },
})
const keepAwake = new KeepAwake({
  lock: () => navigator.wakeLock,
  visible: () => document.visibilityState === 'visible',
})
// the session is written when the element settles too: engines derive its
// state from the element on async events and can talk over an earlier write
const syncSession = (): void => {
  // how long the song is and where it stands: without it an iPhone lock screen
  // shows the name but no transport
  const map = new TempoMap(app.project.bpm, app.project.tempoMap)
  const duration = Math.max(1, map.secAtBeat(projectEndBeat(app.project)))
  const position = Math.min(duration, Math.max(0, map.secAtBeat(app.transport.positionBeat())))
  nowPlaying.update(songTitle(app.project.name), app.transport.playing, { duration, playbackRate: 1, position })
}
const silent = new SilentTrack(syncSession)
const syncMediaState = (): void => {
  const running = app.transport.playing || app.recording
  // the element moves first: Safari derives the session's state from it and
  // would talk over a state written while it still plays
  if (running) silent.start()
  else silent.stop()
  syncSession()
  keepAwake.setActive(running)
}
syncMediaState()
app.on('transport', syncMediaState)
app.on('project', syncMediaState)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake.visibleAgain() })

// file actions live on the transport bar's right side
const fileBar = document.querySelector('.bar-space')!
const topRight = document.querySelector('.bar-top-right')!
// a microphone problem shows wherever the person is, not only on the audio editor
const micNotice = document.createElement('p')
micNotice.className = 'audio-error mic-error-notice'
micNotice.setAttribute('role', 'status')
micNotice.hidden = true
topRight.prepend(micNotice)
let lastMicError: string | null = null
app.on('transport', () => {
  if (app.micError === lastMicError) return
  lastMicError = app.micError
  micNotice.textContent = app.micError ?? ''
  micNotice.hidden = !app.micError
})
const offer = document.createElement('div')
offer.className = 'export-share-offer'
offer.setAttribute('role', 'status')
offer.hidden = true
offer.innerHTML = `<span>${t('Exported. Share a link to this song?')}</span> <button data-track="toolbar.share_offer" type="button">${t('Share a link')}</button> <button data-track="toolbar.share_offer_close" type="button" aria-label="${t('Close share offer')}">×</button>`
let offerTimer: ReturnType<typeof setTimeout>
const hideOffer = (): void => { offer.hidden = true; clearTimeout(offerTimer) }
const showOffer = (): void => {
  clearTimeout(offerTimer)
  offer.hidden = false
  offerTimer = setTimeout(hideOffer, 15_000)
}
offer.querySelectorAll('button')[0].addEventListener('click', () => { hideOffer(); openShare('export') })
offer.querySelectorAll('button')[1].addEventListener('click', hideOffer)
offer.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); hideOffer() } })
const wavBtn = document.createElement('button')
wavBtn.dataset.track = 'toolbar.export_wav'
wavBtn.type = 'button'
wavBtn.className = 'seg-btn'
wavBtn.textContent = t('Export WAV')
wavBtn.title = t('Render the whole song to a WAV file')
wavBtn.addEventListener('click', () => {
  void (async () => {
    wavBtn.disabled = true
    wavBtn.textContent = t('Rendering...')
    try {
      app.song?.collectPatches(app.project)
      const blob = await renderProjectToWav(app.project, settings.exportRate)
      downloadBlob(blob, `${fileBase(app.project.name)}.wav`)
      track('export_audio', { format: 'wav' })
      showOffer()
    } finally {
      wavBtn.disabled = false
      wavBtn.textContent = t('Export WAV')
    }
  })()
})
const mp3Btn = document.createElement('button')
mp3Btn.dataset.track = 'toolbar.export_mp3'
mp3Btn.type = 'button'
mp3Btn.className = 'seg-btn'
mp3Btn.textContent = 'MP3'
mp3Btn.title = t('Render the song to a small MP3 (bitrate in Settings)')
mp3Btn.addEventListener('click', () => {
  void (async () => {
    mp3Btn.disabled = true
    mp3Btn.textContent = t('Rendering...')
    try {
      app.song?.collectPatches(app.project)
      const buf = await renderProject(app.project, settings.exportRate)
      mp3Btn.textContent = t('Encoding...')
      await new Promise(r => setTimeout(r, 30)) // let the label paint
      const blob = encodeMp3(buf, settings.mp3Kbps)
      downloadBlob(blob, `${fileBase(app.project.name)}.mp3`)
      track('export_audio', { format: 'mp3' })
      showOffer()
    } finally {
      mp3Btn.disabled = false
      mp3Btn.textContent = 'MP3'
    }
  })()
})
// M4A and Opus come from the browser's own encoder (WebCodecs), so each button shows only where this
// browser can make that file. M4A renders at the export rate, as WAV and MP3 do. Opus only runs at
// 48 kHz, so its song renders at 48 kHz: an encoder's own rate conversion starts the sound late.
const canEncodeAudio = async (codec: string, sampleRate: number, bitrate: number): Promise<boolean> => {
  if (typeof AudioEncoder === 'undefined') return false
  try {
    return (await AudioEncoder.isConfigSupported({ codec, sampleRate, numberOfChannels: 2, bitrate })).supported === true
  } catch {
    return false
  }
}
// WebKit's Opus encoder cuts the bass (5 dB at 40-80 Hz) and starts the sound early, whatever it is
// asked, so Safari and every iPhone browser offer M4A only, with a note in Opus's place saying why
const withholdsOpus = navigator.vendor.startsWith('Apple')
const compressedBtn = (format: CompressedFormat, codec: string, bitrate: number, label: string, title: string): HTMLButtonElement => {
  const btn = document.createElement('button')
  btn.dataset.track = `toolbar.export_${format}`
  btn.type = 'button'
  btn.className = 'seg-btn'
  btn.textContent = label
  btn.title = title
  btn.hidden = true
  const rate = (): number => (format === 'opus' ? 48000 : settings.exportRate)
  const keepsSound = format !== 'opus' || !withholdsOpus
  if (keepsSound) void canEncodeAudio(codec, rate(), bitrate).then(ok => { btn.hidden = !ok })
  btn.addEventListener('click', () => {
    void (async () => {
      btn.disabled = true
      btn.textContent = t('Rendering...')
      try {
        app.song?.collectPatches(app.project)
        const [buf, { encodeCompressed }] = await Promise.all([renderProject(app.project, rate()), import('./compressed-export')])
        btn.textContent = t('Encoding...')
        const blob = await encodeCompressed(buf, format, bitrate)
        downloadBlob(blob, `${fileBase(app.project.name)}.${format}`)
        track('export_audio', { format })
        showOffer()
      } catch {
        toast(t('This browser could not make the {format} file. Try WAV or MP3.', { format: label }))
      } finally {
        btn.disabled = false
        btn.textContent = label
      }
    })()
  })
  return btn
}
const m4aBtn = compressedBtn('m4a', 'mp4a.40.2', 192_000, 'M4A', t('Render the song to a small M4A file that plays on iPhone'))
const opusBtn = compressedBtn('opus', 'opus', 160_000, 'Opus', t('Render the song to an Opus file: smaller than MP3, same sound'))
const opusNote = document.createElement('button')
opusNote.dataset.track = 'toolbar.opus_note'
opusNote.type = 'button'
opusNote.className = 'seg-btn bar-note'
opusNote.textContent = t('No Opus in Safari')
opusNote.title = t("Opus isn't offered in Safari: its encoder cuts the bass. M4A plays everywhere.")
opusNote.hidden = !withholdsOpus
opusNote.addEventListener('click', () => toast(opusNote.title))
const midiBtn = document.createElement('button')
midiBtn.dataset.track = 'toolbar.export_midi'
midiBtn.type = 'button'
midiBtn.className = 'seg-btn'
midiBtn.textContent = 'MIDI'
midiBtn.title = t('Export all note tracks as a standard MIDI file')
midiBtn.addEventListener('click', () => {
  const bytes = exportMidi(app.project)
  downloadBlob(new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/midi' }), `${fileBase(app.project.name)}.mid`)
  track('export_audio', { format: 'midi' })
  showOffer()
})
const stemsBtn = document.createElement('button')
stemsBtn.dataset.track = 'toolbar.export_stems'
stemsBtn.type = 'button'
stemsBtn.className = 'seg-btn'
stemsBtn.textContent = t('Stems')
stemsBtn.title = t('Render each track to its own WAV file')
stemsBtn.addEventListener('click', () => {
  void (async () => {
    stemsBtn.disabled = true
    try {
      app.song?.collectPatches(app.project)
      const base = fileBase(app.project.name)
      const tracks = app.project.tracks.filter(t => t.clips.length > 0)
      for (let i = 0; i < tracks.length; i++) {
        stemsBtn.textContent = t('Stem {current}/{total}', { current: i + 1, total: tracks.length })
        const solo = structuredClone(app.project)
        for (const t of solo.tracks) {
          t.mixer.mute = t.id !== tracks[i].id
          t.mixer.solo = false
        }
        const blob = await renderProjectToWav(solo, settings.exportRate)
        downloadBlob(blob, `${base}-${tracks[i].name.replaceAll(/\W+/g, '-')}.wav`)
        await new Promise(r => setTimeout(r, 400)) // keep the browser's download UI happy
      }
      if (tracks.length) { track('export_audio', { format: 'stems' }); showOffer() }
    } finally {
      stemsBtn.disabled = false
      stemsBtn.textContent = t('Stems')
    }
  })()
})
const saveBtn = document.createElement('button')
saveBtn.dataset.track = 'toolbar.save'
saveBtn.type = 'button'
saveBtn.className = 'seg-btn'
saveBtn.textContent = t('Save')
saveBtn.title = t('Download the project as a file')
// Chrome and Edge keep writing to the file the person picked once, so a file
// in a synced Drive folder stays current; every other browser downloads.
declare global {
  interface Window {
    showSaveFilePicker?: (options?: { suggestedName?: string; types?: { description?: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>
  }
}
let songFileHandle: FileSystemFileHandle | null = null
// resolves true when the song reached a file (picked or downloaded); false when
// it did not, with the plain words already on screen — the replace-confirm flow
// only swaps the song after a true
const saveProject = async (): Promise<boolean> => {
  const filename = `${fileBase(app.project.name)}.tracks.json`
  // pick FIRST, while the click's user gesture is still warm: serializing a
  // long song (the opus encode of a 25 MB+ take) can outlast Chrome's ~5s
  // gesture window, and a picker called after it throws SecurityError — the
  // save would silently fall back to a download and never write the person's
  // Drive file, which is the point of the feature
  let handle = songFileHandle
  if (!handle && typeof window.showSaveFilePicker === 'function') {
    try {
      handle = songFileHandle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'Tracks song', accept: { 'application/json': ['.tracks.json'] } }],
      })
    } catch (error) {
      if ((error as DOMException)?.name === 'AbortError') {
        // a cancelled picker and a browser that blocks file dialogs both land
        // here — either way nothing was saved, and the person must hear that
        saveNote.textContent = t('Not saved.')
        nudgeLine.hidden = false
        return false
      }
      handle = songFileHandle = null // a blocked picker falls back to a download
    }
  }
  // serializeProjectForFile is imported statically, so the CURRENT song is read
  // before any await; the confirm card cannot swap it out mid-save any more
  const text = await serializeProjectForFile(app)
  if (handle) {
    try {
      const writable = await handle.createWritable()
      await writable.write(new Blob([text], { type: 'application/json' }))
      await writable.close()
      track('save_to_same_file', { ok: 1 })
      saveNote.textContent = t('Saved to {name}. Keep it in iCloud Drive or Google Drive to play it on your phone.', { name: handle.name })
      // the note sits in the backup-reminder line, which starts hidden — a
      // successful save is exactly when the person should see it
      nudgeLine.hidden = false
      nudge.save(Date.now(), library.currentId(), document.visibilityState === 'visible')
      return true
    } catch {
      songFileHandle = null // fall back to a download
    }
  }
  try {
    downloadBlob(new Blob([text], { type: 'application/json' }), filename)
    track('project_save')
    nudge.save(Date.now(), library.currentId(), document.visibilityState === 'visible')
    return true
  } catch {
    saveNote.textContent = t('Not saved.')
    nudgeLine.hidden = false
    return false
  }
}
const nudgeLine = document.createElement('div')
nudgeLine.className = 'backup-nudge'
nudgeLine.hidden = true
nudgeLine.innerHTML = t('Keep a copy: {backup} {close}', { backup: `<button data-track="toolbar.backup" type="button">${t('download a backup.')}</button>`, close: `<button data-track="toolbar.backup_reminder_close" type="button" aria-label="${t('Close backup reminder')}">×</button>` })
const saveNote = document.createElement('p')
saveNote.className = 'save-note'
saveNote.setAttribute('aria-live', 'polite')
nudgeLine.append(saveNote)
arrange.el.prepend(nudgeLine)
// a recording the browser cannot decode is a warning that must outlive the
// toast (which faded under the knobs) and the backup nudge's own show/hide
// cycle — this line stays until another song is opened
const decodeNote = document.createElement('div')
decodeNote.className = 'decode-warning'
decodeNote.hidden = true
decodeNote.setAttribute('role', 'status')
decodeNote.textContent = ''
arrange.el.prepend(decodeNote)
const showDecodeWarning = (): void => {
  decodeNote.textContent = t('This browser could not play the recordings in this song; update it or open the song in another browser.')
  decodeNote.hidden = false
}
const nudge = new BackupNudge(localStorage, Date.now(), document.visibilityState === 'visible', () => {
  nudgeLine.hidden = false
  track('backup_nudge_shown')
})
let nudgeSong: string | null = null
const nudgeTick = (): void => {
  const id = library.currentId()
  if (id !== nudgeSong) nudgeLine.hidden = true
  nudge.tick(Date.now(), id, document.visibilityState === 'visible')
  nudgeSong = id
}
for (const ev of ['project', 'tracks', 'clips', 'mixer'] as const) {
  app.on(ev, () => {
    const id = library.currentId()
    if (id !== nudgeSong) nudgeLine.hidden = true
    nudge.change(Date.now(), id, document.visibilityState === 'visible')
    nudgeSong = id
  })
}
setInterval(nudgeTick, 1000)
document.addEventListener('visibilitychange', nudgeTick)
nudgeLine.querySelectorAll('button')[0].addEventListener('click', () => { saveProject(); nudgeLine.hidden = true })
nudgeLine.querySelectorAll('button')[1].addEventListener('click', () => { nudgeLine.hidden = true })
saveBtn.addEventListener('click', saveProject)
const shareBtn = document.createElement('button')
shareBtn.dataset.track = 'toolbar.share'
shareBtn.type = 'button'
shareBtn.className = 'seg-btn'
shareBtn.textContent = t('Share')
const openShare = (from: 'button' | 'export'): void => {
  hideOffer()
  void (async () => {
    app.song?.collectPatches(app.project)
    const { song, leftOut } = shareableSong(app.project)
    const hash = await songToHash(song)
    const link = `${location.origin}/studio${hash}`
    const safeTitle = t('{name} on Tracks', { name: song.name }).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const embed = `<iframe src="${location.origin}/embed${hash}" title="${safeTitle}" width="100%" height="140" style="border:0;border-radius:8px" loading="lazy" allow="autoplay"></iframe>`
    try { await navigator.clipboard.writeText(link); toast(t('Link copied. Anyone with it can listen and make their own copy.')) } catch { toast(t('Copy the link below to share it.')) }
    const overlay = document.createElement('div')
    overlay.className = 'help-overlay'
    const card = document.createElement('div')
    card.className = 'help-card replace-card share-card'
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-label', t('Share song'))
    const heading = document.createElement('h2')
    heading.textContent = t('Share song')
    card.append(heading, watchLink('export'))
    const makeEmbedField = (): HTMLTextAreaElement => {
      const field = document.createElement('textarea')
      field.dataset.track = 'menu.share_embed'
      return field
    }
    const makeLinkField = (): HTMLInputElement => {
      const field = document.createElement('input')
      field.dataset.track = 'menu.share_link'
      return field
    }
    const addField = (label: string, value: string, multiline: boolean): void => {
      const wrapper = document.createElement('label')
      wrapper.textContent = label
      const field = multiline ? makeEmbedField() : makeLinkField()
      field.value = value
      field.readOnly = true
      field.setAttribute('aria-label', label)
      wrapper.appendChild(field)
      const copy = document.createElement('button')
      copy.dataset.track = multiline ? 'menu.copy_embed' : 'menu.copy_link'
      copy.className = 'seg-btn'
      copy.textContent = multiline ? t('Copy embed code') : t('Copy link')
      copy.addEventListener('click', () => { void navigator.clipboard.writeText(value).then(() => toast(t('Copied.'))).catch(() => { field.focus(); field.select() }) })
      card.append(wrapper, copy)
    }
    addField(t('Link'), link, false)
    addField(t('Embed code'), embed, true)
    if (leftOut.length) {
      const note = document.createElement('p')
      note.textContent = t("Not included: {tracks}. They use your own recordings or samples, which can't travel in a link.", { tracks: leftOut.join(', ') })
      card.appendChild(note)
    }
    const close = document.createElement('button')
    close.dataset.track = 'menu.share_close'
    close.className = 'seg-btn'
    close.textContent = t('Close')
    close.addEventListener('click', () => overlay.remove())
    card.appendChild(close)
    overlay.appendChild(card)
    document.body.appendChild(overlay)
    track('share_link', { tracks: song.tracks.length, left_out: leftOut.length, from })
  })()
}
shareBtn.addEventListener('click', () => openShare('button'))
const openBtn = document.createElement('button')
openBtn.dataset.track = 'toolbar.open'
openBtn.type = 'button'
openBtn.className = 'seg-btn'
openBtn.textContent = t('Open')
openBtn.title = t('Open a saved project (.tracks.json) or a MIDI file (.mid)')
// track: none (file picker opened by the Open button)
const fileInput = document.createElement('input')
fileInput.type = 'file'
fileInput.accept = '.json,application/json,.mid,.midi,audio/midi,.abc,text/vnd.abc,text/plain'
fileInput.style.display = 'none'
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0]
  if (!f) return
  if (/\.abc$/i.test(f.name)) { void importSheet(f); fileInput.value = ''; return }
  const isMidi = /\.midi?$/i.test(f.name)
  const report = { decodeFailed: 0 }
  const loader = isMidi
    ? f.arrayBuffer().then(buf => importMidi(new Uint8Array(buf)))
    : importProjectJson(f, report)
  void loader
    .then(project => {
      const replace = (): void => {
        loadSong(project, null)
        track('project_open', { file: isMidi ? 'midi' : 'project' })
        if (report.decodeFailed) showDecodeWarning()
      }
      // the same check as the Songs window: a new, empty song opens the file without a question
      if (hasContent(app.project)) confirmReplace(saveProject, replace)
      else replace()
    })
    .catch(() => alert(t('That file is not a Tracks project or readable MIDI file.')))
  fileInput.value = ''
})
openBtn.addEventListener('click', () => fileInput.click())
let sheetStatus: HTMLElement | null = null
let sheetClose: (() => void) | null = null
// `from` is 'sheet-music' when the sheet music editor sent the score here; `lyrics` when it was
// singing the Vocal part, which then comes in as a Singing voice track with those lyrics
async function importSheet(file: File, from: 'file' | 'sheet-music' = 'file', lyrics?: string): Promise<void> {
  try {
    const abc = await import('./abc')
    const parsed = abc.parseAbc(await file.text())
    if (parsed.error) { if (sheetStatus) sheetStatus.textContent = parsed.error; else toast(parsed.error); return }
    let project = abc.abcToProject(parsed, file.name)
    const sings = lyrics !== undefined
    if (sings) project = migrateProject((await import('../sheet/sing')).withSinging(project, lyrics))
    const notes = parsed.voices.reduce((n, v) => n + v.notes.length, 0)
    const replace = (): void => {
      loadSong(project, null)
      sheetClose?.()
      toast(t('Opened {name}: {notes} notes, {chords} chords.', { name: project.name, notes, chords: parsed.chords.length }) + (sings ? t(' The Vocal part sings your lyrics.') : parsed.lyrics ? t(" Lyrics weren't imported.") : '') + (parsed.skipped.length ? t(' Skipped: {skipped}.', { skipped: parsed.skipped.join(', ') }) : ''))
      if (from === 'file') track('abc_import', { notes, chords: parsed.chords.length, skipped: parsed.skipped.length, lyrics: parsed.lyrics ? 1 : 0 })
    }
    if (from === 'sheet-music') {
      track('sheet_to_studio', { notes, chords: parsed.chords.length, sings: sings ? 1 : 0 })
      switchSong({ message: openMessage, startLabel: t('Open score'), go: replace })
      return
    }
    if (hasContent(app.project)) confirmReplace(saveProject, replace); else replace()
  } catch { if (sheetStatus) sheetStatus.textContent = t('Could not open that file.'); else toast(t('Could not open that file.')) }
}
const sheetBtn = document.createElement('button')
sheetBtn.dataset.track = 'toolbar.sheet'
sheetBtn.className = 'seg-btn'
sheetBtn.textContent = t('Sheet music')
sheetBtn.title = t('See a track as sheet music, print it, or import and export ABC (for example for YuE2)')
sheetBtn.addEventListener('click', () => {
  if (sheetClose || sheetBtn.disabled) return
  sheetBtn.disabled = true
  void import('./sheet-dialog')
    .then(({ openSheetDialog }) => {
      const dialog = openSheetDialog({ app, importSheet: f => { void importSheet(f) }, onClose: () => { sheetClose = null; sheetStatus = null } })
      sheetClose = dialog.close; sheetStatus = dialog.status
    })
    .catch(() => toast(t('Could not open sheet music. Check your connection and try again.')))
    .finally(() => { sheetBtn.disabled = false })
})
window.addEventListener('dragover', e => { if (!e.defaultPrevented && [...(e.dataTransfer?.items ?? [])].some(item => item.kind === 'file')) e.preventDefault() })
window.addEventListener('drop', e => { if (e.defaultPrevented) return; const f = e.dataTransfer?.files[0]; if (f && /\.abc$/i.test(f.name)) { e.preventDefault(); void importSheet(f) } })
const helpBtn = document.createElement('button')
helpBtn.dataset.track = 'toolbar.help'
helpBtn.type = 'button'
helpBtn.className = 'seg-btn'
helpBtn.textContent = '?'
helpBtn.title = t('Keyboard shortcuts')
helpBtn.addEventListener('click', () => help.toggle())
fileBar.appendChild(helpBtn)
const settingsBtn = document.createElement('button')
settingsBtn.dataset.track = 'toolbar.settings'
settingsBtn.type = 'button'
settingsBtn.className = 'seg-btn'
settingsBtn.textContent = t('Settings')
settingsBtn.title = t('App settings (sound, recording, editing, export)')
settingsBtn.addEventListener('click', () => settingsPanel.toggle())
fileBar.appendChild(settingsBtn)
fileBar.appendChild(wavBtn)
fileBar.appendChild(mp3Btn)
fileBar.appendChild(m4aBtn)
fileBar.appendChild(opusBtn)
fileBar.appendChild(opusNote)
fileBar.appendChild(stemsBtn)
fileBar.appendChild(midiBtn)
const songsBtn = document.createElement('button')
songsBtn.dataset.track = 'toolbar.songs'
songsBtn.type = 'button'
songsBtn.className = 'seg-btn'
songsBtn.textContent = t('Songs')
songsBtn.title = t('Rename this song, start a new one, or open one kept in this browser')
songsBtn.addEventListener('click', () => songsPanel.toggle())
fileBar.appendChild(songsBtn)
fileBar.appendChild(saveBtn)
fileBar.appendChild(shareBtn)
fileBar.appendChild(openBtn)
fileBar.appendChild(offer)
fileBar.appendChild(sheetBtn)
const feedbackBtn = document.createElement('button')
feedbackBtn.dataset.track = 'toolbar.feedback'
feedbackBtn.type = 'button'
feedbackBtn.className = 'seg-btn'
feedbackBtn.textContent = t('Feedback')
feedbackBtn.title = t("Tell us what works, what doesn't, or what you'd like next")
feedbackBtn.addEventListener('click', () => {
  void import('../feedback/form')
    .then(({ openFeedbackDialog }) => openFeedbackDialog('studio', feedbackBtn))
    .catch(() => toast(t('Could not open the feedback form. Check your connection and try again.')))
})
topRight.appendChild(feedbackBtn)
const coffee = coffeeLink('studio', t('Buy the creator a coffee'))
coffee.className = 'seg-btn'
coffee.title = t('Buy the creator a coffee')
const coffeeLong = document.createElement('span')
coffeeLong.className = 'coffee-long'
coffeeLong.textContent = t('Buy the creator a coffee')
const coffeeShort = document.createElement('span')
coffeeShort.className = 'coffee-short'
coffeeShort.textContent = t('Buy me a coffee')
coffee.replaceChildren(coffeeLong, coffeeShort)
topRight.appendChild(coffee)
fileBar.appendChild(fileInput)
// the "how was it?" card as a desktop visitor leaves, only once they have edited or played
const leaving = watchLeave('studio')
for (const ev of ['tracks', 'clips', 'mixer', 'transport'] as const) {
  app.on(ev, () => {
    if (app.history.canUndo() || app.transport.playing) leaving.markUsed()
  })
}
const backupNotice = document.createElement('div')
backupNotice.className = 'backup-notice'
const noticeText = document.createElement('span')
const backup = document.createElement('button')
backup.dataset.track = 'toolbar.backup'
backup.type = 'button'
backup.addEventListener('click', saveProject)
backupNotice.append(noticeText, backup)
let storageFull = false // the last save was refused
// The line says only what is true now: autosave off, storage full, the open song deleted from My songs, or saved.
function showNotice(): void {
  const full = settings.autosave && storageFull
  backupNotice.classList.toggle('backup-warn', full)
  noticeText.textContent = !settings.autosave
    ? t('Autosave is off. ')
    : full
      ? t('Browser storage is full. ')
      : library.isDetached()
        ? t('Not kept in this browser. ')
        : t('Saved in this browser. ')
  backup.textContent = full ? t('Download a backup with Save.') : t('Download a backup.')
}
function showStorageFull(full: boolean): void {
  storageFull = full
  showNotice()
}
// Autosave turned on keeps the song at once, so "Saved in this browser." is true as soon as it shows.
let autosaveWas = settings.autosave
function autosaveChanged(): void {
  if (settings.autosave === autosaveWas) return
  autosaveWas = settings.autosave
  if (settings.autosave) {
    showStorageFull(saveSession(app) === 'full')
    songsPanel.refresh()
  } else showNotice()
}
showNotice()
app.on('project', showNotice) // another song opened or started: it is kept again
bottom.el.appendChild(backupNotice) // sits in the empty right end of the tab row

// ---------- global keys ----------

let swallowSpaceUp = false
window.addEventListener('keyup', e => {
  if (swallowSpaceUp && e.code === 'Space') {
    e.preventDefault()
    swallowSpaceUp = false
  }
})

window.addEventListener('keydown', e => {
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
  // inside an open overlay (the looper, the session grid, dialogs), a focused
  // control answers Enter itself, the browser's native activation. Space never
  // activates a control: it always plays and stops the song, one rule with no
  // modes for a performer (:focus-visible cannot make this call — the key
  // press itself flips it on in Chromium)
  const overlayFocused = !!target?.closest?.('.help-overlay:not(.hidden), dialog')
  const cmd = e.metaKey || e.ctrlKey
  if (e.key === '?') {
    e.preventDefault()
    help.toggle()
    featureUse('shortcut', 'help', 'key')
  } else if (cmd && e.code === 'KeyZ') {
    e.preventDefault()
    if (e.shiftKey) { app.redo(); featureUse('shortcut', 'redo', 'key'); featureUse('history', 'redo', 'key') }
    else { app.undo(); featureUse('shortcut', 'undo', 'key'); featureUse('history', 'undo', 'key') }
  } else if (cmd && e.code === 'KeyY') {
    e.preventDefault()
    app.redo()
    featureUse('shortcut', 'redo', 'key'); featureUse('history', 'redo', 'key')
  } else if (cmd && e.code === 'KeyC') {
    // selected notes in the roll first, else the clip
    if (bottom.roll.copySelection() || app.copyClip()) { e.preventDefault(); featureUse('shortcut', 'copy', 'key') }
  } else if (cmd && e.code === 'KeyV') {
    if (bottom.roll.pasteNotes() || app.pasteClip()) { e.preventDefault(); featureUse('shortcut', 'paste', 'key') }
  } else if (cmd && e.code === 'KeyD') {
    if (bottom.roll.duplicateSelection()) {
      e.preventDefault()
      featureUse('shortcut', 'duplicate', 'key')
    } else if (app.selectedClip) {
      e.preventDefault()
      app.duplicateClip(app.selectedClip.trackId, app.selectedClip.clipId)
      featureUse('shortcut', 'duplicate', 'key')
    }
  } else if (cmd && e.code === 'KeyE') {
    if (app.selectedClip) {
      e.preventDefault()
      app.splitClip(app.selectedClip.trackId, app.selectedClip.clipId, app.transport.positionBeat())
      featureUse('shortcut', 'split', 'key')
    }
  } else if (e.code === 'Space') {
    e.preventDefault() // stops scrolling, and the control's keyup activation
    if (target?.tagName === 'BUTTON') swallowSpaceUp = true // Chromium fires a button's Space activation on keyup even when keydown was prevented
    app.togglePlay()
      featureUse('shortcut', 'play_stop', 'key')
  } else if (e.code === 'Enter') {
    // inside an overlay the focused control takes Enter (and the song must
    // not jump to the start mid-performance); outside, the studio's Enter
    // rewinds AND the browser's own activation stands (toolbar buttons open
    // from the keyboard that way)
    if (overlayFocused) return
    app.rewind()
      featureUse('shortcut', 'rewind', 'key')
  } else if (e.code === 'Delete' || e.code === 'Backspace') {
    // whatever was picked last goes, never the other: the notes picked in the roll, or the clip
    if (app.lastPick === 'notes') {
      e.preventDefault()
      bottom.roll.deleteSelection()
    } else if (app.selectedClip) {
      e.preventDefault()
      app.deleteClip(app.selectedClip.trackId, app.selectedClip.clipId)
      featureUse('shortcut', 'delete', 'key')
    }
  }
})

// ---------- unlock ----------

function unlock(event: Event): void {
  const button = event.type === 'pointerdown' && (event.target as Element).closest('[data-first-visit-start]')
  if (!button) {
    document.getElementById('scrim')?.classList.add('hidden')
    foldFirstVisitTip()
  }
  document.removeEventListener('pointerdown', unlock, true)
  document.removeEventListener('keydown', unlock, true)
  app.ensureAudio()
  void initDawMidi()
}
document.addEventListener('pointerdown', unlock, true)
document.addEventListener('keydown', unlock, true)

if (firstVisit) {
  const scrim = document.getElementById('scrim')!
  const actions = document.createElement('div')
  actions.className = 'scrim-actions'
  const beat = document.createElement('button')
  beat.type = 'button'
  beat.textContent = t('Start with a beat')
  beat.dataset.track = 'scrim.start_beat'
  beat.dataset.firstVisitStart = ''
  beat.className = 'scrim-start-beat'
  beat.addEventListener('click', () => {
    scrim.classList.add('hidden')
    foldFirstVisitTip(true)
    const ctx = app.audioCtx()
    const resumed = ctx && ctx.state !== 'running' ? ctx.resume() : Promise.resolve()
    startTemplate('lofi', 'first-visit', ready => {
      let cleared = false
      hideStarterHint = showStarterHint(app, arrange.el, () => { cleared = true })
      void Promise.all([ready, resumed]).then(() => { if (!cleared) { app.rewind(); app.togglePlay() } })
    })
  })
  const empty = document.createElement('button')
  empty.type = 'button'
  empty.textContent = t('Start empty')
  empty.dataset.track = 'scrim.start_empty'
  empty.dataset.firstVisitStart = ''
  empty.addEventListener('click', () => { scrim.classList.add('hidden'); foldFirstVisitTip(); startEmpty() })
  actions.append(beat, empty)
  scrim.appendChild(actions)
}

// ---------- verification harness ----------

declare global {
  interface Window {
    __tracksRenderTest: () => Promise<unknown>
    __tracksKitTest: () => Promise<unknown>
    __tracksMixTest: () => Promise<unknown>
    __tracksEqTest: () => Promise<unknown>
    __tracksRoutingTest: () => Promise<unknown>
    __tracksFreezeTest: () => Promise<unknown>
    __tracksSf2Test: () => Promise<unknown>
    __tracksTempoTest: () => Promise<unknown>
    __tracksCompTest: () => Promise<unknown>
    __tracksSwipeCompTest: () => Promise<unknown>
    __tracksAudioTest: () => Promise<unknown>
    __tracksAutoTest: () => Promise<unknown>
    __tracksPerf: DawApp['perf']
    __tracksApp: DawApp
    __tracksSampleChannels: (id: string) => { rate: number, channels: Float32Array[] } | null
  }
}

// a volume automation ramp 1→0 must fade the rendered audio accordingly
window.__tracksAutoTest = async () => {
  const p = defaultProject()
  p.tracks = [p.tracks[3]] // pad: sustained chord exposes the fade
  p.tracks[0].clips = [{
    id: 'au1', start: 0, length: 8,
    notes: [60, 64, 67].map(pitch => ({ start: 0, dur: 8, pitch, vel: 0.9 })),
  }]
  p.tracks[0].auto.volume = [
    { beat: 1, value: 1 },
    { beat: 7, value: 0 },
  ]
  const out = await renderProject(p)
  const rms = (from: number, to: number): number => {
    const ch = out.getChannelData(0)
    let s = 0
    const i0 = Math.floor(from * out.sampleRate)
    const i1 = Math.floor(to * out.sampleRate)
    for (let i = i0; i < i1; i++) s += ch[i] * ch[i]
    return Math.sqrt(s / (i1 - i0))
  }
  const spb = 60 / 120
  const early = rms(1.2 * spb, 2.2 * spb)
  const late = rms(5.8 * spb, 6.8 * spb)
  return { early, late, fades: late < early * 0.45 }
}

// an audio clip placed at beat 2 renders at the right time in the bounce
window.__tracksAudioTest = async () => {
  const rate = 44100
  const buf = new AudioBuffer({ length: rate, numberOfChannels: 1, sampleRate: rate })
  const d = buf.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.sin((i / rate) * 330 * 2 * Math.PI) * 0.8
  const sid = newId()
  sampleStore.put(sid, 'tone-1s', buf)
  const p = defaultProject()
  const t = newTrack('A', { kind: 'audio' })
  t.clips = [{ id: 'a1', start: 2, length: 2, notes: [], audio: { sampleId: sid, offsetSec: 0, gain: 1, warp: 'off', origBpm: 120, fadeIn: 0, fadeOut: 0 } }]
  p.tracks = [t]
  const out = await renderProject(p) // 120 bpm → clip spans 1.0s..2.0s
  const rms = (from: number, to: number): number => {
    const ch = out.getChannelData(0)
    let s = 0
    const i0 = Math.floor(from * out.sampleRate)
    const i1 = Math.floor(to * out.sampleRate)
    for (let i = i0; i < i1; i++) s += ch[i] * ch[i]
    return Math.sqrt(s / (i1 - i0))
  }
  return {
    beforeClip: rms(0.2, 0.9),
    duringClip: rms(1.2, 1.9),
    afterClip: rms(2.3, 3),
    placedRight: rms(1.2, 1.9) > 0.1 && rms(0.2, 0.9) < 0.01 && rms(2.3, 3) < 0.01,
  }
}

// channel strip + sends shape the rendered audio (EQ boost raises RMS,
// reverb send lengthens the tail)
window.__tracksMixTest = async () => {
  const mk = (): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    p.tracks = [p.tracks[0]]
    p.tracks[0].clips = [{
      id: 'm1', start: 0, length: 4,
      notes: [0, 1, 2, 3].map(i => ({ start: i, dur: 0.5, pitch: 48, vel: 0.9 })),
    }]
    return p
  }
  const rms = (b: AudioBuffer, from = 0, to = b.duration): number => {
    const d = b.getChannelData(0)
    const i0 = Math.floor(from * b.sampleRate)
    const i1 = Math.min(d.length, Math.floor(to * b.sampleRate))
    let s = 0
    for (let i = i0; i < i1; i++) s += d[i] * d[i]
    return Math.sqrt(s / Math.max(1, i1 - i0))
  }
  const dry = await renderProject(mk())
  const eq = mk()
  eq.tracks[0].mixer.eq[0].gain = 12
  const eqBuf = await renderProject(eq)
  const send = mk()
  send.tracks[0].mixer.sendA = 0.9
  const sendBuf = await renderProject(send)
  const comp = mk()
  comp.tracks[0].mixer.comp = { on: true, threshold: -40, ratio: 12, attack: 0.002, release: 0.15, makeup: 1 }
  const compBuf = await renderProject(comp)
  const spb = 60 / 120
  return {
    dryRms: rms(dry),
    eqRms: rms(eqBuf),
    eqBoosts: rms(eqBuf) > rms(dry) * 1.05,
    tailDry: rms(dry, 4 * spb + 0.8),
    tailSend: rms(sendBuf, 4 * spb + 0.8),
    sendAddsTail: rms(sendBuf, 4 * spb + 0.8) > rms(dry, 4 * spb + 0.8) * 1.5,
    compRms: rms(compBuf),
    compChanges: Math.abs(rms(compBuf) - rms(dry)) / rms(dry) > 0.03,
  }
}

// parametric EQ: a lowpass band must cut high-frequency energy, a band beyond
// the default three must still process, and an all-flat stack must be ~transparent.
window.__tracksEqTest = async () => {
  const mk = (): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    p.tracks = [newTrack('Saw', { preset: 'Fat Saw', kind: 'synth' })] // bright, harmonic-rich
    p.tracks[0].clips = [{
      id: 'e1', start: 0, length: 4,
      notes: [0, 1, 2, 3].map(i => ({ start: i, dur: 0.6, pitch: 50, vel: 0.95 })),
    }]
    return p
  }
  // high-frequency energy proxy: mean squared first-difference of the signal
  const hf = (b: AudioBuffer): number => {
    const d = b.getChannelData(0)
    let s = 0
    for (let i = 1; i < d.length; i++) {
      const diff = d[i] - d[i - 1]
      s += diff * diff
    }
    return s / d.length
  }
  const rms = (b: AudioBuffer): number => {
    const d = b.getChannelData(0)
    let s = 0
    for (let i = 0; i < d.length; i++) s += d[i] * d[i]
    return Math.sqrt(s / d.length)
  }
  const dry = await renderProject(mk())

  const lp = mk()
  lp.tracks[0].mixer.eq = [{ type: 'lowpass', freq: 350, gain: 0, q: 0.7, on: true }]
  const lpBuf = await renderProject(lp)

  // a high-shelf in slot 5 (beyond the default three) must still process
  const hi = mk()
  hi.tracks[0].mixer.eq = [
    ...defaultEqBands(),
    { type: 'peaking', freq: 2000, gain: 0, q: 1, on: true },
    { type: 'highshelf', freq: 3500, gain: 15, q: 0.7, on: true },
  ]
  const hiBuf = await renderProject(hi)

  const flat = mk()
  flat.tracks[0].mixer.eq = defaultEqBands() // all 0 dB → transparent
  const flatBuf = await renderProject(flat)

  // gate fully closed (threshold above any envelope) → near silence;
  // gate wide open (threshold below the envelope) → ~unchanged
  const gateClosed = mk()
  gateClosed.tracks[0].mixer.gate = { on: true, threshold: 0.5, floor: 0 }
  const gateClosedBuf = await renderProject(gateClosed)
  const gateOpen = mk()
  gateOpen.tracks[0].mixer.gate = { on: true, threshold: 0.001, floor: 0 }
  const gateOpenBuf = await renderProject(gateOpen)

  // de-esser tames sibilance: on a noise-rich (sibilant) source, engaging it
  // should pull high-frequency energy down versus de-ess off. Audio clip of
  // white noise = a faithful stand-in for harsh "sss" content.
  const noiseProject = (deEssOn: boolean): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    const fs = 44100
    const nb = new AudioBuffer({ length: fs * 2, numberOfChannels: 1, sampleRate: fs })
    const nd = nb.getChannelData(0)
    for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * 0.4
    const nid = newId()
    sampleStore.put(nid, 'sibilance', nb)
    const at = newTrack('Noise', { kind: 'audio' })
    at.clips = [{ id: 'nz', start: 0, length: 4, notes: [], audio: { sampleId: nid, offsetSec: 0, gain: 1, warp: 'off', origBpm: 120, fadeIn: 0, fadeOut: 0 } }]
    if (deEssOn) at.mixer.deEss = { on: true, amount: 1, freq: 6000 }
    p.tracks = [at]
    return p
  }
  const deEssOffBuf = await renderProject(noiseProject(false))
  const deEssBuf = await renderProject(noiseProject(true))

  return {
    dryHf: hf(dry),
    lpHf: hf(lpBuf),
    lowpassCutsHighs: hf(lpBuf) < hf(dry) * 0.5,
    hiHf: hf(hiBuf),
    band6BoostsHighs: hf(hiBuf) > hf(dry) * 1.15,
    flatTransparent: Math.abs(rms(flatBuf) - rms(dry)) / rms(dry) < 0.02,
    gateClosedRms: rms(gateClosedBuf),
    gateClosesWhenBelowThreshold: rms(gateClosedBuf) < rms(dry) * 0.2,
    gateOpenPasses: rms(gateOpenBuf) > rms(dry) * 0.8,
    deEssOffHf: hf(deEssOffBuf),
    deEssOnHf: hf(deEssBuf),
    deEssTamesHarshHighs: hf(deEssBuf) < hf(deEssOffBuf) * 0.9,
  }
}

// group/bus routing: a track routed into a bus is processed by that bus's strip;
// a routing cycle must fall back to master (no feedback loop, finite output).
window.__tracksRoutingTest = async () => {
  const mk = (configure: (a: ReturnType<typeof newTrack>, bus: ReturnType<typeof newTrack>) => void): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    const a = newTrack('Saw', { preset: 'Fat Saw', kind: 'synth' })
    a.clips = [{ id: 'r1', start: 0, length: 4, notes: [0, 1, 2, 3].map(i => ({ start: i, dur: 0.6, pitch: 50, vel: 0.95 })) }]
    const bus = newTrack('Group', { kind: 'bus' })
    configure(a, bus)
    p.tracks = [a, bus]
    return p
  }
  const rms = (b: AudioBuffer): number => {
    const d = b.getChannelData(0)
    let s = 0
    for (let i = 0; i < d.length; i++) s += d[i] * d[i]
    return Math.sqrt(s / d.length)
  }
  const hf = (b: AudioBuffer): number => {
    const d = b.getChannelData(0)
    let s = 0
    for (let i = 1; i < d.length; i++) s += (d[i] - d[i - 1]) * (d[i] - d[i - 1])
    return s / d.length
  }
  const finite = (b: AudioBuffer): boolean => {
    const d = b.getChannelData(0)
    for (let i = 0; i < d.length; i++) if (!Number.isFinite(d[i])) return false
    return true
  }

  const toMaster = await renderProject(mk(a => { a.mixer.output = 'master' }))
  const busSilent = await renderProject(mk((a, bus) => { a.mixer.output = bus.id; bus.mixer.volume = 0 }))
  const busLp = await renderProject(mk((a, bus) => { a.mixer.output = bus.id; bus.mixer.eq = [{ type: 'lowpass', freq: 350, gain: 0, q: 0.7, on: true }] }))
  const cycle = await renderProject(mk((a, bus) => { a.mixer.output = bus.id; bus.mixer.output = a.id }))

  return {
    masterRms: rms(toMaster),
    busSilentRms: rms(busSilent),
    busFaderControlsRoutedTrack: rms(busSilent) < rms(toMaster) * 0.05,
    busLpCutsHighs: hf(busLp) < hf(toMaster) * 0.6,
    cycleRms: rms(cycle),
    cycleStaysFiniteAndAudible: finite(cycle) && rms(cycle) > rms(toMaster) * 0.5,
  }
}

// track freeze: bouncing a track (neutral strip) then playing it back frozen
// must reproduce the live-synthesised sound, and frozen tracks must skip notes.
window.__tracksFreezeTest = async () => {
  const mk = (): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    const t = newTrack('Saw', { preset: 'Fat Saw', kind: 'synth' })
    t.clips = [{ id: 'f1', start: 0, length: 4, notes: [0, 1, 2, 3].map(i => ({ start: i, dur: 0.6, pitch: 50, vel: 0.9 })) }]
    p.tracks = [t]
    return p
  }
  const rms = (b: AudioBuffer, from: number, to: number): number => {
    const d = b.getChannelData(0)
    const i0 = Math.floor(from * b.sampleRate)
    const i1 = Math.min(d.length, Math.floor(to * b.sampleRate))
    let s = 0
    for (let i = i0; i < i1; i++) s += d[i] * d[i]
    return Math.sqrt(s / Math.max(1, i1 - i0))
  }
  const spb = 60 / 120
  const live = await renderProject(mk())

  // freeze: bounce with a neutral strip, then mark the track frozen
  const p2 = mk()
  const endBeat = projectEndBeat(p2)
  const clone = structuredClone(p2.tracks[0])
  clone.mixer = { ...defaultMixer(), volume: 1, output: 'master' }
  const bounce = await renderProject({ ...p2, tracks: [clone], loop: { on: false, start: 0, end: endBeat } }, 44100, { neutralMaster: true })
  const sid = newId()
  sampleStore.put(sid, 'frozen', bounce)
  p2.samples[sid] = { name: 'frozen', duration: bounce.duration }
  p2.tracks[0].frozen = { sampleId: sid, lengthBeats: endBeat }
  const frozen = await renderProject(p2)

  const liveRms = rms(live, 0, endBeat * spb)
  const frozenRms = rms(frozen, 0, endBeat * spb)
  return {
    liveRms,
    frozenRms,
    frozenMatchesLive: Math.abs(liveRms - frozenRms) / liveRms < 0.15,
    frozenIsAudible: frozenRms > 0.005,
    notesSkippedWhenFrozen: collectEvents(p2.tracks, 0, endBeat).length === 0,
  }
}

// SoundFont end-to-end: build a minimal .sf2 (one looped 220.5 Hz sine at root
// key 57), load it via the store, play notes on a soundfont track, and confirm
// the rendered pitch tracks the key (root → 220 Hz, +12 → 440 Hz).
window.__tracksSf2Test = async () => {
  // --- compact .sf2 builder ---
  const enc = (s: string, n: number): Uint8Array => { const o = new Uint8Array(n); for (let i = 0; i < Math.min(s.length, n); i++) o[i] = s.charCodeAt(i); return o }
  const cat = (...ps: Uint8Array[]): Uint8Array => { const out = new Uint8Array(ps.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of ps) { out.set(p, o); o += p.length } return out }
  const u16 = (v: number): Uint8Array => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b }
  const u32 = (v: number): Uint8Array => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b }
  const s16 = (v: number): Uint8Array => { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v, true); return b }
  const ck = (id: string, body: Uint8Array): Uint8Array => { const h = cat(enc(id, 4), u32(body.length)); return body.length & 1 ? cat(h, body, new Uint8Array(1)) : cat(h, body) }
  const lst = (t: string, ...s: Uint8Array[]): Uint8Array => ck('LIST', cat(enc(t, 4), ...s))
  const gen = (op: number, amt: number): Uint8Array => cat(u16(op), s16(amt))
  const Np = 200 // one period → 220.5 Hz at 44100
  const smplBody = new Uint8Array(Np * 2)
  const dv = new DataView(smplBody.buffer)
  for (let i = 0; i < Np; i++) dv.setInt16(i * 2, Math.round(Math.sin((i / Np) * Math.PI * 2) * 22000), true)
  const sdta = lst('sdta', ck('smpl', smplBody))
  const shdrRec = (name: string, st: number, en: number, ls: number, le: number, sr: number, root: number, type: number): Uint8Array =>
    cat(enc(name, 20), u32(st), u32(en), u32(ls), u32(le), u32(sr), new Uint8Array([root, 0]), u16(0), u16(type))
  const shdr = ck('shdr', cat(shdrRec('sine', 0, Np, 0, Np, 44100, 57, 1), shdrRec('EOS', 0, 0, 0, 0, 0, 0, 0)))
  const igen = ck('igen', cat(gen(43, 0 | (127 << 8)), gen(54, 1), gen(53, 0), gen(0, 0)))
  const ibag = ck('ibag', cat(u16(0), u16(0), u16(3), u16(0)))
  const imod = ck('imod', new Uint8Array(10))
  const inst = ck('inst', cat(cat(enc('inst0', 20), u16(0)), cat(enc('EOI', 20), u16(1))))
  const pgen = ck('pgen', cat(gen(41, 0), gen(0, 0)))
  const pbag = ck('pbag', cat(u16(0), u16(0), u16(1), u16(0)))
  const pmod = ck('pmod', new Uint8Array(10))
  const phdr = ck('phdr', cat(
    cat(enc('Sine', 20), u16(0), u16(0), u16(0), u32(0), u32(0), u32(0)),
    cat(enc('EOP', 20), u16(0), u16(0), u16(1), u32(0), u32(0), u32(0)),
  ))
  const pdta = lst('pdta', phdr, pbag, pmod, pgen, inst, ibag, imod, igen, shdr)
  const info = lst('INFO', ck('ifil', cat(u16(2), u16(1))))
  const sf2 = ck('RIFF', cat(enc('sfbk', 4), info, sdta, pdta)).buffer as ArrayBuffer

  const sfId = newId()
  soundFontStore.put(sfId, 'sine.sf2', sf2)

  const mk = (pitch: number): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    const t = newTrack('SF', { kind: 'soundfont' })
    t.soundfont = { id: sfId, name: 'sine.sf2', presetIndex: 0 }
    t.clips = [{ id: 's1', start: 0, length: 4, notes: [{ start: 0, dur: 3.5, pitch, vel: 0.9 }] }]
    p.tracks = [t]
    return p
  }
  const rms = (b: AudioBuffer): number => { const d = b.getChannelData(0); let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i]; return Math.sqrt(s / d.length) }

  const root = await renderProject(mk(57)) // → ~220 Hz
  const oct = await renderProject(mk(69)) // +12 → ~440 Hz
  const mid = Math.floor(root.length * 0.4)
  const pitchRoot = detectPitch(root.getChannelData(0), mid, 4096, root.sampleRate)
  const pitchOct = detectPitch(oct.getChannelData(0), mid, 4096, oct.sampleRate)
  return {
    presetsParsed: soundFontStore.get(sfId)?.presets.length ?? 0,
    samplesParsed: soundFontStore.get(sfId)?.samples.length ?? 0,
    rootRms: rms(root),
    rootIsAudible: rms(root) > 0.01,
    pitchRoot,
    pitchOct,
    rootPitchOk: Math.abs(pitchRoot - 220.5) < 12,
    octavePitchOk: Math.abs(pitchOct - 441) < 24,
  }
}

// tempo map: a note at beat 4 must land later when a tempo change slows the
// song before it — and the constant-tempo case must be unchanged.
window.__tracksTempoTest = async () => {
  const mk = (tempoMap: { beat: number; bpm: number }[]): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    p.bpm = 120
    p.tempoMap = tempoMap
    const t = newTrack('Hit', { kind: 'drums' })
    t.clips = [{ id: 't1', start: 0, length: 8, notes: [{ start: 4, dur: 0.5, pitch: 36, vel: 1 }] }]
    p.tracks = [t]
    return p
  }
  // onset time (s): first sample above threshold
  const onset = (b: AudioBuffer): number => {
    const d = b.getChannelData(0)
    for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 0.03) return i / b.sampleRate
    return -1
  }
  const constant = await renderProject(mk([])) // beat 4 @120 → 2.0s (+0.05 lead)
  const slowed = await renderProject(mk([{ beat: 2, bpm: 60 }])) // 2b@120 + 2b@60 = 3.0s
  const onsetConst = onset(constant)
  const onsetSlow = onset(slowed)
  return {
    onsetConstant: onsetConst,
    onsetSlowed: onsetSlow,
    constantUnchanged: Math.abs(onsetConst - 2.05) < 0.06, // regression: old constant-tempo math
    tempoDelaysTheNote: onsetSlow > onsetConst + 0.8 && Math.abs(onsetSlow - 3.05) < 0.08,
  }
}

// comping: switching the active take changes which sample the clip plays
window.__tracksCompTest = async () => {
  const rate = 44100
  const tone = (hz: number): string => {
    const buf = new AudioBuffer({ length: rate, numberOfChannels: 1, sampleRate: rate })
    const d = buf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.sin((i / rate) * hz * 2 * Math.PI) * 0.6
    const id = newId()
    sampleStore.put(id, `tone${hz}`, buf)
    return id
  }
  const idA = tone(220)
  const idB = tone(440)
  const region = (sampleId: string): { sampleId: string; offsetSec: number; gain: number; warp: 'off'; origBpm: number; fadeIn: number; fadeOut: number } =>
    ({ sampleId, offsetSec: 0, gain: 1, warp: 'off', origBpm: 120, fadeIn: 0, fadeOut: 0 })
  const mk = (active: number): ReturnType<typeof defaultProject> => {
    const p = defaultProject()
    const t = newTrack('Comp', { kind: 'audio' })
    const takes = [region(idA), region(idB)]
    t.clips = [{ id: 'c', start: 0, length: 4, notes: [], takes, activeTake: active, audio: takes[active] }]
    p.tracks = [t]
    return p
  }
  const pitchOf = async (active: number): Promise<number> => {
    const buf = await renderProject(mk(active))
    // sample ~0.35s in — within the 1s tone (the clip starts at the 0.05s lead)
    return detectPitch(buf.getChannelData(0), Math.floor(0.35 * buf.sampleRate), 4096, buf.sampleRate)
  }
  const take0 = await pitchOf(0)
  const take1 = await pitchOf(1)
  return {
    take0Pitch: take0,
    take1Pitch: take1,
    take0Is220: Math.abs(take0 - 220) < 12,
    take1Is440: Math.abs(take1 - 440) < 20,
    switchingChangesTake: Math.abs(take1 - take0) > 100,
  }
}

// swipe-comp: a clip comped to take 0 for its first half and take 1 for its
// second half must play take 0's pitch early and take 1's pitch late.
window.__tracksSwipeCompTest = async () => {
  const rate = 44100
  const tone = (hz: number): string => {
    const buf = new AudioBuffer({ length: rate * 2, numberOfChannels: 1, sampleRate: rate }) // 2s — spans the clip
    const d = buf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.sin((i / rate) * hz * 2 * Math.PI) * 0.6
    const id = newId()
    sampleStore.put(id, `t${hz}`, buf)
    return id
  }
  const idA = tone(220)
  const idB = tone(440)
  const region = (sampleId: string): { sampleId: string; offsetSec: number; gain: number; warp: 'off'; origBpm: number; fadeIn: number; fadeOut: number } =>
    ({ sampleId, offsetSec: 0, gain: 1, warp: 'off', origBpm: 120, fadeIn: 0, fadeOut: 0 })
  const p = defaultProject()
  const t = newTrack('Comp', { kind: 'audio' })
  const takes = [region(idA), region(idB)]
  // 4-beat clip @120 = 2s; comp: take 0 for beats 0-2, take 1 for beats 2-4
  t.clips = [{ id: 'c', start: 0, length: 4, notes: [], takes, activeTake: 0, audio: takes[0], comp: [{ atBeat: 0, take: 0 }, { atBeat: 2, take: 1 }] }]
  p.tracks = [t]
  const buf = await renderProject(p)
  const at = (sec: number): number => detectPitch(buf.getChannelData(0), Math.floor(sec * buf.sampleRate), 4096, buf.sampleRate)
  const early = at(0.45) // ~beat 0.8 → first half → take 0 (220)
  const late = at(1.5) // ~beat 2.9 → second half → take 1 (440)
  return {
    earlyPitch: early,
    latePitch: late,
    firstHalfIsTake0: Math.abs(early - 220) < 14,
    secondHalfIsTake1: Math.abs(late - 440) < 24,
  }
}

// drums + sampler render end-to-end in an offline context
window.__tracksKitTest = async () => {
  const p = defaultProject()
  const drums = newTrack('D', { kind: 'drums' })
  drums.clips = [{
    id: 'kd', start: 0, length: 4,
    notes: [36, 38, 42, 46, 41, 49, 39, 56].map((pitch, i) => ({ start: i * 0.5, dur: 0.25, pitch, vel: 0.9 })),
  }]
  const smp = newTrack('S', { kind: 'sampler' })
  // synthesize a one-shot so the sampler has something to play
  const rate = 44100
  const buf = new AudioBuffer({ length: rate / 2, numberOfChannels: 1, sampleRate: rate })
  const data = buf.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.sin((i / rate) * 440 * 2 * Math.PI) * Math.exp(-i / (rate * 0.2))
  const sid = newId()
  sampleStore.put(sid, 'test-tone', buf)
  smp.sampler.sampleId = sid
  smp.clips = [{
    id: 'ks', start: 0, length: 4,
    notes: [60, 64, 67, 72].map((pitch, i) => ({ start: i, dur: 0.5, pitch, vel: 0.9 })),
  }]
  p.tracks = [drums, smp]
  const t0 = performance.now()
  const out = await renderProject(p)
  return { ...analyzeBuffer(out), renderMs: Math.round(performance.now() - t0) }
}

window.__tracksApp = app
window.__tracksPerf = app.perf
// test hook: a stored sample's channels, so e2e can compare audio bit for bit
window.__tracksSampleChannels = (id: string): { rate: number, channels: Float32Array[] } | null => {
  const b = sampleStore.get(id)
  if (!b) return null
  const channels: Float32Array[] = []
  for (let c = 0; c < b.numberOfChannels; c++) channels.push(b.getChannelData(c).slice())
  return { rate: b.sampleRate, channels }
}
// Light mode switches itself on when playing stutters (see light-mode.ts); the page carries the state for styling and tests.
app.perf.onChange = consider
const markLight = (): void => { document.documentElement.dataset.light = isLight() ? 'on' : 'off' }
onLightChange(markLight)
markLight()
window.__tracksRenderTest = async () => {
  const p = defaultProject()
  p.tracks[0].clips = [{
    id: 'c1', start: 0, length: 4,
    notes: [0, 1, 2, 3].map(i => ({ start: i, dur: 0.5, pitch: 36 + (i % 2) * 12, vel: 0.9 })),
  }]
  p.tracks[3].clips = [{
    id: 'c2', start: 0, length: 4,
    notes: [60, 64, 67].map(pitch => ({ start: 0, dur: 4, pitch, vel: 0.7 })),
  }]
  const t0 = performance.now()
  const buf = await renderProject(p)
  return { ...analyzeBuffer(buf), renderMs: Math.round(performance.now() - t0) }
}

// /studio?template=<id> from a guide article: load that starter, then drop the
// query so a reload does not open it again. Unknown ids are ignored.
// Runs last: the dialogs it may open need the file bar built above.
{
  const url = new URL(window.location.href)
  const wanted = url.searchParams.get('template')
  if (isTemplateId(wanted)) {
    url.searchParams.delete('template')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
    startTemplate(wanted, 'guide')
  }
}

// /studio?from=sheet-music: the sheet music editor sent a score; open it as
// tracks (asking first, as for any song), then drop the query.
{
  const url = new URL(window.location.href)
  if (url.searchParams.get('from') === 'sheet-music') {
    url.searchParams.delete('from')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
    const sent = takeScore('studio')
    if (sent) void importSheet(new File([sent.text], sent.name, { type: 'text/vnd.abc' }), 'sheet-music', sent.lyrics)
  }
}

// /studio?show=<id>: open the show hosted at /shows/<id>/ as the Songs panel opens a show folder (asking first, as
// for any song), then drop the query. An unknown id or a broken folder says so and leaves the studio as it was.
{
  const url = new URL(window.location.href)
  const wanted = url.searchParams.get('show')
  if (wanted !== null) {
    url.searchParams.delete('show')
    history.replaceState(null, '', url.pathname + url.search + url.hash)
    void import('./ui/duet/show-link').then(m => m.openShowLink(wanted, openShow, toast))
  }
}

if (pendingSong) {
  const shared = pendingSong
  switchSong({
    message: openMessage,
    startLabel: t('Start remix'),
    go: () => {
      loadSong(shared, null)
      const status = library.createCopy(shared)
      showStorageFull(status === 'full')
      history.replaceState(null, '', location.pathname + location.search)
      track('remix', { tracks: shared.tracks.length })
    },
  })
}
