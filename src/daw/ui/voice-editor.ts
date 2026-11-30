// Singing voice: the track's voice (male, female, child), its vibrato and breathiness, and the
// lyrics box shown above a voice clip's piano roll. The engine itself loads only when a song has
// a voice track with notes (see voice/voice-clips.ts).

import type { DawApp } from '../daw-app'
import { MAX_LYRICS, type VoiceBody } from '../project'
import { onVoiceChange, sungSyllables, voiceStatus, liveVoiceSlow } from '../voice/voice-clips'

const BODIES: [VoiceBody, string][] = [
  ['male', 'Male'],
  ['female', 'Female'],
  ['child', 'Child'],
]

/** Keep `el` up to date with the singing while it is on the page. */
function live(el: HTMLElement, update: () => void): void {
  update()
  const stop = onVoiceChange(() => {
    if (!el.isConnected) stop()
    else update()
  })
}

function statusText(): string {
  const s = voiceStatus()
  return s.state === 'ready' || s.state === 'idle' ? '' : s.message
}

function slider(label: string, value: number, max: number, fmt: (v: number) => string, commit: (v: number) => void): HTMLElement {
  const row = document.createElement('label')
  row.className = 'voice-slider'
  const name = document.createElement('span')
  name.textContent = label
  const input = document.createElement('input')
  input.dataset.track = 'voice.parameter'
  input.type = 'range'
  input.min = '0'
  input.max = String(max)
  input.step = '1'
  input.value = String(value)
  input.setAttribute('aria-label', label)
  const out = document.createElement('output')
  out.textContent = fmt(value)
  input.addEventListener('input', () => (out.textContent = fmt(Number(input.value))))
  input.addEventListener('change', () => commit(Number(input.value)))
  row.append(name, input, out)
  return row
}

export function buildVoiceEditor(app: DawApp, trackId: string): HTMLElement {
  const root = document.createElement('div')
  root.className = 'sampler-editor voice-editor'
  const voice = app.track(trackId)?.voice
  if (!voice) return root

  const intro = document.createElement('p')
  intro.className = 'sampler-info'
  intro.textContent =
    'Sings the words you type, one syllable per note. Select a clip and type its lyrics on the Clip tab, above the piano roll. Extra notes hold the last vowel; extra words wait for the next clip.'

  const bodies = document.createElement('div')
  bodies.className = 'sampler-row'
  bodies.setAttribute('role', 'group')
  bodies.setAttribute('aria-label', 'Voice')
  for (const [body, label] of BODIES) {
    const b = document.createElement('button')
    b.dataset.track = 'voice.body'
    b.type = 'button'
    b.className = 'seg-btn'
    b.textContent = label
    b.setAttribute('aria-pressed', String(voice.body === body))
    b.classList.toggle('seg-on', voice.body === body)
    b.addEventListener('click', () => app.setVoice(trackId, { body }))
    bodies.appendChild(b)
  }

  const controls = document.createElement('div')
  controls.className = 'sampler-row'
  controls.append(
    slider('Vibrato', voice.vibrato, 100, v => `${v} cents`, v => app.setVoice(trackId, { vibrato: v })),
    slider('Breathiness', Math.round(voice.breathiness * 100), 100, v => `${v}%`, v => app.setVoice(trackId, { breathiness: v / 100 })),
  )

  const status = document.createElement('p')
  status.className = 'sampler-info voice-status'
  status.setAttribute('aria-live', 'polite')
  live(status, () => (status.textContent = statusText()))

  const credit = document.createElement('p')
  credit.className = 'sampler-info voice-credit'
  const link = document.createElement('a')
  link.dataset.track = 'voice.credit'
  link.href = 'https://github.com/jamesondh/chimera-vocal-synth'
  link.target = '_blank'
  link.rel = 'noopener'
  link.textContent = 'CHIMERA'
  credit.append('Voice engine: ', link, ' by Jameson Hodge (MIT licence).')

  root.append(intro, bodies, controls, status, credit)
  return root
}

/** Open the how-to only when requested, so its media is not loaded with the studio. */
function openVoiceVideo(opener: HTMLButtonElement): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'fb-dialog voice-video-dialog'
  dialog.setAttribute('aria-label', 'How to make Tracks sing')
  const title = document.createElement('h2')
  title.className = 'fb-title'
  title.textContent = 'How to make Tracks sing'
  const video = document.createElement('video')
  video.controls = true
  video.playsInline = true
  video.poster = '/media/singing-howto-poster.jpg'
  const source = document.createElement('source')
  source.src = '/media/singing-howto.mp4'
  source.type = 'video/mp4'
  const captions = document.createElement('track')
  captions.kind = 'captions'
  captions.src = '/media/singing-howto.en.vtt'
  captions.srclang = 'en'
  captions.label = 'English'
  captions.default = true
  video.append(source, captions)
  const close = document.createElement('button')
  close.dataset.track = 'voice.video_close'
  close.type = 'button'
  close.className = 'fb-btn fb-close'
  close.textContent = 'Close'
  close.addEventListener('click', () => dialog.close())
  dialog.append(title, video, close)
  let downOutside = false
  dialog.addEventListener('pointerdown', e => (downOutside = e.target === dialog))
  dialog.addEventListener('click', e => {
    if (e.target === dialog && downOutside) dialog.close()
  })
  dialog.addEventListener('keydown', e => e.stopPropagation())
  dialog.addEventListener('close', () => {
    video.pause()
    dialog.remove()
    opener.focus()
  })
  document.body.appendChild(dialog)
  dialog.showModal()
  void video.play().catch(() => {})
}

/** The lyrics box for a voice clip, and what its notes will sing. */
export function buildLyricsBar(app: DawApp, trackId: string, clipId: string): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'voice-lyrics'
  const clip = app.track(trackId)?.clips.find(c => c.id === clipId)

  const input = document.createElement('input')
  input.dataset.track = 'voice.lyrics'
  input.type = 'text'
  input.maxLength = MAX_LYRICS
  input.value = clip?.lyrics ?? ''
  input.placeholder = 'Type the words this clip sings, e.g. Hello there, I am a voice'
  input.setAttribute('aria-label', 'Lyrics')
  input.spellcheck = true
  input.addEventListener('change', () => app.setClipLyrics(trackId, clipId, input.value))
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') input.blur() // commits the words (a change event)
  })

  const label = document.createElement('label')
  label.textContent = 'Lyrics'
  label.htmlFor = `lyrics-${clipId}`
  input.id = label.htmlFor
  const make = document.createElement('button')
  make.dataset.track = 'voice.lyrics_to_notes'
  make.type = 'button'
  make.className = 'seg-btn'
  make.textContent = 'Make notes from my words'
  const updateButton = (): void => {
    make.disabled = !input.value.trim()
    make.title = make.disabled ? 'Type lyrics first' : ''
  }
  input.addEventListener('input', updateButton)
  updateButton()
  make.addEventListener('pointerdown', e => e.preventDefault())
  make.addEventListener('click', () => {
    const words = input.value
    const panel = bar.parentElement
    app.setClipLyrics(trackId, clipId, words)
    make.disabled = true
    void import('../voice/renderer').then(r => r.voiceNoteCount(words)).then(count => {
      const current = app.clip({ trackId, clipId })
      if (current && current.lyrics === words && count) app.makeVoiceNotes(trackId, clipId, count)
    }).catch(() => {
      const selected = app.selectedClip
      const currentHint = panel?.querySelector<HTMLElement>('.voice-hint')
      if (selected?.trackId === trackId && selected.clipId === clipId && currentHint) {
        currentHint.dataset.error = 'Could not read the lyrics. Please try again.'
        currentHint.textContent = currentHint.title = statusText() || currentHint.dataset.error
      }
    }).finally(updateButton)
  })

  const watch = document.createElement('button')
  watch.dataset.track = 'voice.video_open'
  watch.type = 'button'
  watch.className = 'voice-watch'
  watch.textContent = 'Watch how'
  watch.addEventListener('click', () => openVoiceVideo(watch))

  const sung = document.createElement('p')
  sung.className = 'voice-sung'
  sung.setAttribute('aria-live', 'polite')
  live(sung, () => {
    const syllables = sungSyllables(clipId)
    sung.textContent = syllables?.length ? `Sings: ${syllables.join(' ')}` : ''
  })

  const hint = document.createElement('p')
  hint.className = 'voice-hint'
  hint.setAttribute('aria-live', 'polite')
  live(hint, () => {
    const steps = '1 Type the words · 2 Each note sings one syllable · 3 Press Play · '
    const text = statusText() || hint.dataset.error || steps + (liveVoiceSlow()
      ? 'Live singing may crackle on this computer; Make notes from my words always works'
      : 'or arm the track and play your keys to sing live')
    hint.textContent = hint.title = text
  })
  const guide = document.createElement('p')
  guide.className = 'voice-guide'
  guide.textContent = 'Click a syllable on a note to change it · hap-py splits a word · _ holds a note longer · of+the shares a note'
  bar.append(label, input, make, watch, hint, guide, sung)
  return bar
}
