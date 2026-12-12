import { t, LANGS, LANG_NAMES, lang, setLang, type Lang } from '../../i18n/i18n'
// Settings panel: every app-level preference in one place. All of it lives in
// this browser's localStorage — Tracks is a local tool, nothing is uploaded.

import type { DawApp } from '../daw-app'
import { midiInputs, setMidiInput } from '../midi-control'
import { saveSettings, settings, type AppSettings } from '../settings'
import { isLight, onLightChange, setLightMode } from '../light-mode'
import { miniDial } from './mini-dial'

export function buildSettingsPanel(app: DawApp, onChange: () => void = () => {}): { toggle(): void } {
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay hidden'
  const card = document.createElement('div')
  card.className = 'help-card settings-card'
  card.addEventListener('click', e => e.stopPropagation())

  const title = document.createElement('h2')
  title.textContent = t('Settings')
  card.appendChild(title)

  const privacy = document.createElement('p')
  privacy.className = 'audio-hint'
  privacy.textContent =
    t('Tracks is a local tool: projects, recordings, and these settings stay in this browser. Nothing is uploaded anywhere. ')
  // the Cookie settings link is picked up by consent.js's [data-cookie-settings] handler
  const privacyLink = document.createElement('a')
  privacyLink.dataset.track = 'settings.privacy'
  privacyLink.href = '/privacy'
  privacyLink.target = '_blank'
  privacyLink.rel = 'noopener'
  privacyLink.textContent = t('Privacy')
  const cookieLink = document.createElement('a')
  cookieLink.dataset.track = 'settings.cookie_settings'
  cookieLink.href = '/privacy#cookie-settings'
  cookieLink.dataset.cookieSettings = ''
  cookieLink.textContent = t('Cookie\u00a0settings')
  privacy.append(privacyLink, ' · ', cookieLink)
  card.appendChild(privacy)

  const changed = (): void => {
    saveSettings()
    app.applyAudioSettings()
    onChange()
  }

  const section = (name: string): HTMLElement => {
    const tag = document.createElement('span')
    tag.className = 'mix-tag'
    tag.textContent = name
    const row = document.createElement('div')
    row.className = 'sampler-row settings-row'
    row.appendChild(tag)
    card.appendChild(row)
    return row
  }

  const select = <K extends keyof AppSettings>(
    row: HTMLElement,
    label: string,
    title2: string,
    key: K,
    options: [AppSettings[K], string][],
  ): void => {
    const wrap = document.createElement('span')
    wrap.className = 'mini-dial'
    wrap.title = title2
    const tag = document.createElement('span')
    tag.textContent = label
    const sel = document.createElement('select')
    sel.dataset.track = 'settings.' + String(key).replace(/[A-Z]/g, c => '_' + c.toLowerCase())
    sel.className = 'seg-select'
    for (const [value, text] of options) {
      const o = document.createElement('option')
      o.value = String(value)
      o.textContent = text
      if (settings[key] === value) o.selected = true
      sel.appendChild(o)
    }
    sel.addEventListener('change', () => {
      const picked = options.find(([v]) => String(v) === sel.value)
      if (picked) settings[key] = picked[0]
      changed()
    })
    wrap.appendChild(tag)
    wrap.appendChild(sel)
    row.appendChild(wrap)
  }

  // ---------- sound ----------
  const sound = section(t('Sound'))
  sound.appendChild(
    miniDial({
      label: t('Output'),
      track: 'settings.output_volume',
      get: () => settings.outputVolume,
      set: v => {
        settings.outputVolume = v
        changed()
      },
      min: 0,
      max: 1,
      reset: 0.9,
      fmt: v => `${Math.round(v * 100)}%`,
    }),
  )
  sound.appendChild(
    miniDial({
      label: t('Click'),
      track: 'settings.click_volume',
      get: () => settings.clickVolume,
      set: v => {
        settings.clickVolume = v
        changed()
      },
      min: 0,
      max: 1,
      reset: 0.4,
      fmt: v => `${Math.round(v * 100)}%`,
    }),
  )

  // ---------- recording ----------
  const rec = section(t('Recording'))
  select(rec, t('Count-in'), t('Clicks before recording starts'), 'countInBars', [
    [0, t('Off')],
    [1, t('1 bar')],
    [2, t('2 bars')],
  ])
  select(rec, t('Mic'), t('Raw keeps the signal untouched (music); Voice enables echo/noise cleanup'), 'micProcessing', [
    [false, t('Raw (music)')],
    [true, t('Voice cleanup')],
  ])
  select(rec, t('Clean up takes'), t('Strip fan and room noise from each take recorded with Record my voice'), 'voiceCleanup', [
    [false, t('Off')],
    [true, t('After each take')],
  ])

  // MIDI device picker — populated live from the connected hardware
  const midiWrap = document.createElement('span')
  midiWrap.className = 'mini-dial'
  midiWrap.title = t('Hardware MIDI keyboard that plays/records into the armed track')
  const midiLabel = document.createElement('span')
  midiLabel.textContent = t('MIDI in')
  const midiSel = document.createElement('select')
  midiSel.dataset.track = 'settings.midi_input'
  midiSel.className = 'seg-select'
  const refreshMidi = (): void => {
    const devices = midiInputs()
    midiSel.innerHTML = ''
    const all = document.createElement('option')
    all.value = ''
    all.textContent = devices.length ? t('All devices') : t('None connected')
    midiSel.appendChild(all)
    for (const name of devices) {
      const o = document.createElement('option')
      o.value = name
      o.textContent = name
      if (settings.midiInput === name) o.selected = true
      midiSel.appendChild(o)
    }
  }
  midiSel.addEventListener('change', () => {
    settings.midiInput = midiSel.value || null
    setMidiInput(settings.midiInput)
    changed()
  })
  midiWrap.appendChild(midiLabel)
  midiWrap.appendChild(midiSel)
  rec.appendChild(midiWrap)

  // ---------- editing ----------
  const edit = section(t('Editing'))
  select(edit, t('Clip snap'), t('Grid for dragging/resizing clips and the loop ruler'), 'arrangeSnap', [
    [0.25, '1/16'],
    [0.5, '1/8'],
    [1, t('1/4 (beat)')],
    [2, t('1/2 bar')],
    [4, t('1 bar')],
  ])
  select(edit, t('Autosave'), t('Keep your session in this browser between visits'), 'autosave', [
    [true, t('On')],
    [false, t('Off')],
  ])

  const display = section(t('Display'))
  const languageLabel = document.createElement('label')
  languageLabel.className = 'mini-dial'
  const languageTag = document.createElement('span')
  languageTag.textContent = t('Language')
  const languageSelect = document.createElement('select')
  languageSelect.className = 'seg-select'
  languageSelect.dataset.track = 'settings.language'
  for (const value of LANGS) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = LANG_NAMES[value]
    option.selected = value === lang
    languageSelect.appendChild(option)
  }
  languageSelect.addEventListener('change', () => setLang(languageSelect.value as Lang))
  languageLabel.append(languageSelect, languageTag)
  display.appendChild(languageLabel)
  const lightLabel = document.createElement('label')
  lightLabel.className = 'mini-dial'
  const lightToggle = document.createElement('input')
  lightToggle.type = 'checkbox'
  lightToggle.dataset.track = 'settings.light_mode'
  lightToggle.checked = isLight()
  lightToggle.addEventListener('change', () => {
    setLightMode(lightToggle.checked ? 'on' : 'off')
  })
  lightLabel.title = t('Smoother playback on slower computers')
  const lightTag = document.createElement('span')
  lightTag.textContent = t('Light mode')
  lightLabel.append(lightToggle, lightTag)
  display.appendChild(lightLabel)
  const lightHint = document.createElement('p')
  lightHint.className = 'audio-hint'
  lightHint.textContent = t('Light mode makes playback smoother on slower computers: it draws meters and animations less often. It turns itself on if playback stutters.')
  card.appendChild(lightHint)
  onLightChange(() => { lightToggle.checked = isLight() })

  // ---------- export ----------
  const exp = section(t('Export'))
  select(exp, 'MP3', t('MP3 bitrate'), 'mp3Kbps', [
    [128, '128 kbps'],
    [192, '192 kbps'],
    [320, '320 kbps'],
  ])
  select(exp, t('Rate'), t('WAV/MP3/stem sample rate'), 'exportRate', [
    [44100, '44.1 kHz'],
    [48000, '48 kHz'],
  ])

  const close = document.createElement('button')
  close.dataset.track = 'settings.close'
  close.type = 'button'
  close.className = 'seg-btn settings-close'
  close.textContent = t('Done')
  close.addEventListener('click', () => overlay.classList.add('hidden'))
  card.appendChild(close)

  overlay.appendChild(card)
  overlay.addEventListener('click', () => overlay.classList.add('hidden'))
  document.body.appendChild(overlay)
  return {
    toggle: () => {
      const opening = overlay.classList.contains('hidden')
      if (opening) lightToggle.checked = isLight()
      if (opening) refreshMidi() // pick up devices connected since last open
      overlay.classList.toggle('hidden')
    },
  }
}
