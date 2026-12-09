import { engineLoadLine } from './engine-load'
import { t } from '../../i18n/i18n'
// Singing voice: the track's voice (male, female, child), its vibrato and breathiness, and the
// lyrics box shown above a voice clip's piano roll. The engine itself loads only when a song has
// a voice track with notes (see voice/voice-clips.ts).

import { bodyLabel, quantise } from '../voice/body'
import { bodyMix } from '../voice/body'
import { sungNoteAt } from '../voice/chips'
import type { DawApp } from '../daw-app'
import { downloadBlob } from '../persist'
import { track as analyticsTrack } from '../analytics'
import { MAX_LYRICS, type VoiceBody } from '../project'
import { onVoiceChange, sungSyllables, sungIntervals, currentVoiceSnapshot, voiceStatus, liveVoiceSlow } from '../voice/voice-clips'

let voiceControls: typeof import('./voice-controls') | null = null

// The tune chosen for each clip this session. The lyrics bar is rebuilt whenever its clip changes, and the
// site keeps its tune selected after singing, so a fitted clip still shows the tune, key and tempo box it used.
const tuneChoices = new Map<string, { tune: string, key: string, tempo: boolean }>()

const BODIES: [VoiceBody, string][] = [
  ['male', t('Male')],
  ['female', t('Female')],
  ['child', t('Child')],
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

function slider(label: string, value: number, max: number, fmt: (v: number) => string, commit: (v: number) => void, track = 'voice.parameter', min = 0, step = 1): HTMLElement {
  const row = document.createElement('label')
  row.className = 'voice-slider'
  const name = document.createElement('span')
  name.textContent = label
  const input = document.createElement('input')
  input.dataset.track = track
  input.type = 'range'
  input.min = String(min)
  input.max = String(max)
  input.step = String(step)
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
    t('Sings the words you type, one syllable per note. Select a clip and type its lyrics on the Clip tab, above the piano roll. Extra notes hold the last vowel; extra words wait for the next clip.')

  const bodies = document.createElement('div')
  bodies.className = 'sampler-row'
  bodies.setAttribute('role', 'group')
  bodies.setAttribute('aria-label', t('Voice'))
  for (const [body, label] of BODIES) {
    const b = document.createElement('button')
    b.dataset.track = 'voice.body'
    b.type = 'button'
    b.className = 'seg-btn'
    b.textContent = label
    b.setAttribute('aria-pressed', String(!voice.mix && voice.body === body))
    b.classList.toggle('seg-on', !voice.mix && voice.body === body)
    b.addEventListener('click', () => app.setVoice(trackId, { body, mix: undefined }))
    bodies.appendChild(b)
  }

  const blend = document.createElement('div')
  blend.className = 'sampler-row voice-blend'
  const pad = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  pad.setAttribute('viewBox', '0 0 220 150')
  pad.setAttribute('width', '220'); pad.setAttribute('height', '150')
  pad.setAttribute('role', 'slider'); pad.setAttribute('tabindex', '0')
  pad.setAttribute('aria-label', t('Body between male, female and child'))
  pad.setAttribute('aria-valuemin', '0'); pad.setAttribute('aria-valuemax', '100')
  pad.dataset.track = 'voice.blend'
  pad.style.touchAction = 'none'
  const shape = document.createElementNS(pad.namespaceURI, 'polygon')
  shape.setAttribute('points', '20,22 200,22 110,122')
  shape.setAttribute('class', 'voice-blend-shape')
  const dot = document.createElementNS(pad.namespaceURI, 'circle')
  dot.setAttribute('r', '5'); dot.setAttribute('class', 'voice-blend-dot')
  const title = document.createElementNS(pad.namespaceURI, 'title')
  const label = document.createElement('span')
  pad.append(shape, dot, title)
  for (const [x, y, text] of [[20, 15, t('Male')], [200, 15, t('Female')], [110, 145, t('Child')]] as const) {
    const corner = document.createElementNS(pad.namespaceURI, 'text')
    corner.setAttribute('x', String(x)); corner.setAttribute('y', String(y)); corner.setAttribute('text-anchor', 'middle')
    corner.setAttribute('fill', 'currentColor'); corner.setAttribute('font-size', '10'); corner.textContent = text; pad.append(corner)
  }
  let mix = { ...bodyMix(voice) }
  const draw = (): void => {
    const u = 0.5 + (mix.female - 0.5) * (1 - mix.child)
    dot.setAttribute('cx', String(20 + 180 * u)); dot.setAttribute('cy', String(22 + 100 * mix.child))
    const text = bodyLabel(mix, t); title.textContent = label.textContent = text
    pad.setAttribute('aria-valuetext', text); pad.setAttribute('aria-valuenow', String(Math.round(mix.child * 100)))
  }
  const move = (event: PointerEvent): void => {
    const r = pad.getBoundingClientRect()
    const u = Math.min(1, Math.max(0, ((event.clientX - r.left) / r.width * 220 - 20) / 180))
    const v = Math.min(1, Math.max(0, ((event.clientY - r.top) / r.height * 150 - 22) / 100))
    const child = quantise(v)
    mix = { child, female: child < 1 ? quantise(0.5 + (u - 0.5) / (1 - Math.min(v, 0.999))) : mix.female }
    draw()
  }
  pad.addEventListener('pointerdown', e => { pad.setPointerCapture(e.pointerId); move(e) })
  pad.addEventListener('pointermove', e => { if (pad.hasPointerCapture(e.pointerId)) move(e) })
  const finish = (e: PointerEvent): void => { if (pad.hasPointerCapture(e.pointerId)) { pad.releasePointerCapture(e.pointerId); app.setVoice(trackId, { mix }) } }
  pad.addEventListener('pointerup', finish); pad.addEventListener('pointercancel', finish)
  pad.addEventListener('keydown', e => {
    switch (e.key) {
      case 'Home': mix = { female: 0, child: 0 }; break
      case 'ArrowLeft': mix.female = quantise(mix.female - 0.05); break
      case 'ArrowRight': mix.female = quantise(mix.female + 0.05); break
      case 'ArrowUp': mix.child = quantise(mix.child - 0.05); break
      case 'ArrowDown': mix.child = quantise(mix.child + 0.05); break
      default: return
    }
    e.preventDefault(); draw(); app.setVoice(trackId, { mix })
    document.querySelector<SVGElement>('[data-track="voice.blend"]')?.focus()
  })
  draw(); blend.append(pad, label)

  const controls = document.createElement('div')
  controls.className = 'sampler-row'
  controls.append(
    slider(t('Vibrato'), voice.vibrato, 100, v => t('{v} cents', { v }), v => app.setVoice(trackId, { vibrato: v })),
    slider(t('Breathiness'), Math.round(voice.breathiness * 100), 100, v => `${v}%`, v => app.setVoice(trackId, { breathiness: v / 100 })),
    slider(t('Vibrato rate'), voice.vibratoRate ?? 6, 7.5, v => `${v.toFixed(1)} Hz`, v => app.setVoice(trackId, { vibratoRate: v }), 'voice.vibrato_rate', 3.5, 0.1),
    slider(t('Ring'), Math.round((voice.epilarynx ?? 0) * 100), 100, v => `${v}%`, v => app.setVoice(trackId, { epilarynx: v / 100 }), 'voice.ring'),
    slider(t('Bright'), Math.round((voice.brightness ?? 0.25) * 100), 100, v => `${v}%`, v => app.setVoice(trackId, { brightness: v / 100 }), 'voice.bright'),
  )

  // the rest of the site's Play controls, in pages: loaded when opened
  const more = document.createElement('button')
  more.type = 'button'; more.className = 'seg-btn'; more.dataset.track = 'voice.more_controls'
  const morePanel = document.createElement('div')
  const showMore = (): void => {
    more.textContent = controlsOpen ? t('Fewer voice controls') : t('More voice controls')
    more.setAttribute('aria-expanded', String(controlsOpen))
    if (!controlsOpen) { morePanel.replaceChildren(); return }
    // once loaded, a redraw mounts the pages at once, so a control keeps its focus
    if (voiceControls) return morePanel.replaceChildren(voiceControls.buildVoiceControls(app, trackId))
    void import('./voice-controls').then(m => { voiceControls = m; if (controlsOpen && morePanel.isConnected) morePanel.replaceChildren(m.buildVoiceControls(app, trackId)) })
  }
  more.addEventListener('click', () => { controlsOpen = !controlsOpen; showMore() })
  queueMicrotask(showMore)
  more.textContent = controlsOpen ? t('Fewer voice controls') : t('More voice controls')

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
  const [before, after] = t('Voice engine: {link} by Jameson Hodge (MIT licence).', { link: '\u0000' }).split('\u0000')
  credit.append(before, link, after)

  const exportButton = document.createElement('button')
  exportButton.className = 'seg-btn'
  exportButton.dataset.track = 'voice.plugin_export'
  exportButton.textContent = t('For your music app (CHIMERA plugin)')
  exportButton.title = t('Sing this part in your music app with the free CHIMERA plugin')
  exportButton.addEventListener('click', async () => {
    if (!app.track(trackId)?.clips.some(c => !c.audio && c.notes.length)) {
      status.textContent = t('Add notes to this track first.')
      return
    }
    exportButton.disabled = true
    exportButton.textContent = t('Preparing…')
    try {
      const { pluginExportFor } = await import('../voice/renderer')
      const result = await pluginExportFor(app.project, trackId)
      openPluginDialog(exportButton, result)
    } catch {
      status.textContent = t('Could not prepare the files. Please try again.')
    } finally {
      exportButton.disabled = false
      exportButton.textContent = t('For your music app (CHIMERA plugin)')
    }
  })
  root.append(intro, engineLoadLine())
  // a creature clip is played by its creature: its controls are in the Clip tab, not here
  if (app.track(trackId)?.clips.some(c => c.creature)) {
    const creature = document.createElement('p')
    creature.className = 'sampler-info'
    creature.textContent = t('A creature clip uses its own controls in the Clip tab. The voice settings below still apply to this track’s sung clips.')
    root.append(creature)
  }
  root.append(bodies, blend, controls, more, morePanel, exportButton, videoRow(app, trackId), status, credit)
  return root
}

// open or closed, kept while the instrument panel is rebuilt
let controlsOpen = false

// the song being filmed, kept while the panel is rebuilt
type Filming = { trackId: string; take: import('./duet/song-video').SongTake | null; seconds: number }
let filming: Filming | null = null
const rowShow = new WeakMap<Element, () => void>()
const showRows = (): void => document.querySelectorAll('.voice-video-row').forEach(row => rowShow.get(row)?.())

/** Record video: this voice singing the song as a 9:16 video with its sound (the filming loads when pressed). */
function videoRow(app: DawApp, trackId: string): HTMLElement {
  const row = document.createElement('div')
  row.className = 'voice-video-row'
  const button = (label: string, id: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'seg-btn'; b.dataset.track = id; b.textContent = label
    return b
  }
  const record = button(t('Record video'), 'voice.record_video'), cancel = button(t('Cancel'), 'voice.video_cancel'), save = button(t('Save'), 'voice.video_save')
  record.title = t('Film this voice singing the song from the top: a 9:16 video with sound')
  const note = document.createElement('span')
  note.className = 'sampler-info voice-video-note'
  const show = (): void => {
    const on = filming?.trackId === trackId
    record.hidden = on; record.disabled = !!filming && !on // one take at a time
    cancel.hidden = save.hidden = !on
    cancel.disabled = save.disabled = !filming?.take
    if (on) note.textContent = `${Math.floor(filming!.seconds)}s`
    else if (/^\d+s$/.test(note.textContent ?? '')) note.textContent = ''
  }
  record.addEventListener('click', () => {
    if (filming) return
    app.ensureAudio()
    const mine: Filming = { trackId, take: null, seconds: 0 }
    filming = mine
    showRows()
    const done = (): void => { if (filming === mine) filming = null; showRows() }
    void import('./duet/song-video')
      .then(({ filmSong }) => filmSong(app, trackId, { tick: s => { mine.seconds = s; showRows() }, end: done }))
      .then(take => {
        if (take) { mine.take = take; showRows(); return }
        done(); note.textContent = t('This browser cannot record video.')
      }, done)
  })
  cancel.addEventListener('click', () => filming?.take?.cancel())
  save.addEventListener('click', () => filming?.take?.save())
  rowShow.set(row, show)
  show()
  row.append(record, cancel, save, note)
  return row
}

/** Sing, Speak or Play: what a voice clip does with its notes. */
function clipKind(app: DawApp, trackId: string, clipId: string): HTMLElement {
  const clip = app.clip({ trackId, clipId })
  const now = clip?.creature ? 'creature' : clip?.beat ? 'beat' : clip?.speech ? 'speak' : clip?.play ? 'play' : 'sing'
  const group = document.createElement('div')
  group.className = 'voice-kind'
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', t('What this clip does'))
  // "Play notes", not "Play": the transport's Play starts the song
  for (const [kind, label, title] of [
    ['sing', t('Sing'), t('Sing the words, one syllable per note')],
    ['speak', t('Speak'), t('Say a text where the clip starts. Notes you draw then say a line each.')],
    ['play', t('Play notes'), t('Hold the voice at each note’s pitch, with its mouth shape')],
    ['beat', t('Beatbox'), t('Beatbox a pattern with the voice’s mouth, in time with the song')],
    ['creature', t('Creature'), t('Play the notes with a songbird, seal, alligator or elephant')],
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'seg-btn'; b.dataset.track = `voice.clip_${kind}`; b.textContent = label; b.title = title
    b.setAttribute('aria-pressed', String(kind === now)); b.classList.toggle('seg-on', kind === now)
    b.addEventListener('click', () => {
      if (kind !== 'speak') { app.setVoiceClipKind(trackId, clipId, kind); return }
      const lang = app.track(trackId)?.voice?.lang
      const own = clip?.lyrics?.trim() && clip.lyrics !== t('Type your own words here') ? clip.lyrics : ''
      // a new speech clip starts on its words, or on the language's first example, at rate 1
      void import('../voice/speech').then(({ EXAMPLES }) =>
        app.setVoiceClipKind(trackId, clipId, 'speak', { text: own || EXAMPLES[lang ?? 'en'][0], ...(lang ? { lang } : {}), rate: 1 }))
    })
    group.append(b)
  }
  return group
}

/** The bar above a voice clip's piano roll: the lyrics, the speech panel, or a Play clip's line; a beat clip's whole panel;
 *  a creature clip's panel (loaded when it opens). */
export function buildVoiceClipBar(app: DawApp, trackId: string, clipId: string): HTMLElement {
  const clip = app.clip({ trackId, clipId })
  if (clip?.creature) {
    const bar = document.createElement('div')
    bar.className = 'creature-panel'
    bar.append(clipKind(app, trackId, clipId))
    void import('./creature-panel').then(m => { if (bar.isConnected) bar.append(...m.buildCreaturePanel(app, trackId, clipId)) })
    return bar
  }
  if (clip?.beat) {
    const bar = document.createElement('div')
    bar.className = 'beat-panel'
    bar.append(clipKind(app, trackId, clipId))
    void import('./beat-editor').then(m => { if (bar.isConnected) bar.append(...m.buildBeatEditor(app, trackId, clipId)) })
    return bar
  }
  if (clip?.speech) {
    const bar = document.createElement('div')
    bar.className = 'voice-speech'
    bar.append(clipKind(app, trackId, clipId))
    void import('./speech-editor').then(m => { if (bar.isConnected) bar.append(...m.buildSpeechEditor(app, trackId, clipId)) })
    return bar
  }
  if (clip?.play) {
    const bar = document.createElement('div')
    bar.className = 'voice-lyrics voice-play-bar'
    const hint = document.createElement('p')
    hint.className = 'voice-hint'
    hint.textContent = t('Each note holds the voice at its pitch. Shape it with More voice controls on the Instrument tab.')
    bar.append(clipKind(app, trackId, clipId), hint, engineLoadLine())
    return bar
  }
  const bar = buildLyricsBar(app, trackId, clipId)
  bar.prepend(clipKind(app, trackId, clipId))
  return bar
}

function openPluginDialog(opener: HTMLButtonElement, result: Awaited<ReturnType<typeof import('../voice/renderer').pluginExportFor>>): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'fb-dialog voice-video-dialog voice-plugin-dialog'
  dialog.setAttribute('aria-label', t('Sing this part in your music app'))
  const title = document.createElement('h2')
  title.className = 'fb-title'
  title.textContent = t('Sing this part in your music app')
  const credit = document.createElement('p')
  credit.textContent = t('Tracks works with the free CHIMERA plugin. CHIMERA is made by Jameson Hodge, not by Tracks.')
  const steps = document.createElement('ol')
  const first = document.createElement('li')
  const link = document.createElement('a')
  link.href = 'https://chimera.audio/plugin/'
  link.target = '_blank'; link.rel = 'noopener'; link.dataset.track = 'voice.plugin_link'; link.textContent = t('Get the free CHIMERA plugin')
  first.append(link)
  const second = document.createElement('li')
  second.textContent = t('Add CHIMERA to a MIDI (instrument) track, set its Mode to Sing, and drop {base}.mid at the start of the song.', { base: result.base })
  const third = document.createElement('li')
  third.textContent = t('Open CHIMERA’s window and paste the lyrics into its lyrics box. Press play.')
  steps.append(first, second, third)
  const label = document.createElement('label')
  label.textContent = t('Lyrics for the plugin')
  const lyrics = document.createElement('textarea')
  lyrics.dataset.track = 'voice.plugin_lyrics'
  lyrics.readOnly = true; lyrics.value = result.lyrics; lyrics.setAttribute('aria-label', t('Lyrics for the plugin'))
  label.append(lyrics)
  const copy = document.createElement('button')
  copy.className = 'fb-btn'; copy.dataset.track = 'voice.plugin_copy'; copy.textContent = t('Copy lyrics')
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(result.lyrics); copy.textContent = t('Copied'); setTimeout(() => { copy.textContent = t('Copy lyrics') }, 2000) }
    catch { lyrics.focus(); lyrics.select() }
  })
  const settings = document.createElement('details')
  const summary = document.createElement('summary')
  summary.dataset.track = 'voice.plugin_settings'; summary.textContent = t('Plugin settings to sound like Tracks')
  const settingsText = document.createElement('pre'); settingsText.textContent = result.settings
  settings.append(summary, settingsText)
  const warnings = document.createElement('p'); warnings.setAttribute('role', 'status'); warnings.textContent = result.warnings.join(' ')
  const download = document.createElement('button')
  download.className = 'fb-btn'; download.dataset.track = 'voice.plugin_download'; download.textContent = t('Download files')
  download.addEventListener('click', async () => {
    const files: [Blob, string][] = [
      [new Blob([result.midi.buffer as ArrayBuffer], { type: 'audio/midi' }), `${result.base}.mid`],
      ...[['lyrics', result.lyrics], ['settings', result.settings], ['how-to', result.howTo]].map(([name, text]): [Blob, string] => [new Blob([text], { type: 'text/plain;charset=utf-8' }), `${result.base}-${name}.txt`]),
    ]
    for (let i = 0; i < files.length; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 400))
      downloadBlob(...files[i])
    }
    analyticsTrack('export_audio', { format: 'chimera' })
  })
  const close = document.createElement('button')
  close.className = 'fb-btn fb-close'; close.dataset.track = 'voice.plugin_close'; close.textContent = t('Close')
  close.addEventListener('click', () => dialog.close())
  const actions = document.createElement('div')
  actions.className = 'voice-plugin-actions'
  actions.append(download, close)
  dialog.append(title, credit, steps, label, copy, settings, warnings, actions)
  let downOutside = false
  dialog.addEventListener('pointerdown', e => { downOutside = e.target === dialog })
  dialog.addEventListener('click', e => { if (e.target === dialog && downOutside) dialog.close() })
  dialog.addEventListener('keydown', e => e.stopPropagation())
  dialog.addEventListener('close', () => { dialog.remove(); opener.focus() })
  document.body.appendChild(dialog); dialog.showModal()
}

/** Open the how-to only when requested, so its media is not loaded with the studio. */
function openVoiceVideo(opener: HTMLButtonElement): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'fb-dialog voice-video-dialog'
  dialog.setAttribute('aria-label', t('How to make Tracks sing'))
  const title = document.createElement('h2')
  title.className = 'fb-title'
  title.textContent = t('How to make Tracks sing')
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
  captions.label = t('English')
  captions.default = true
  video.append(source, captions)
  video.addEventListener('play', () => analyticsTrack('help_video_play', { video: 'singing', from: 'panel' }), { once: true })
  const close = document.createElement('button')
  close.dataset.track = 'voice.video_close'
  close.type = 'button'
  close.className = 'fb-btn fb-close'
  close.textContent = t('Close')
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
  input.placeholder = t('Type the words this clip sings, e.g. Hello there, I am a voice')
  input.setAttribute('aria-label', t('Lyrics'))
  input.spellcheck = true
  input.addEventListener('change', () => app.setClipLyrics(trackId, clipId, input.value))
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') input.blur() // commits the words (a change event)
  })

  const label = document.createElement('label')
  label.textContent = t('Lyrics')
  label.htmlFor = `lyrics-${clipId}`
  input.id = label.htmlFor
  const make = document.createElement('button')
  make.dataset.track = 'voice.lyrics_to_notes'
  make.type = 'button'
  make.className = 'seg-btn'
  make.textContent = t('Make notes from my words')
  const updateButton = (): void => {
    make.disabled = !input.value.trim()
    make.title = make.disabled ? t('Type lyrics first') : ''
  }
  input.addEventListener('input', updateButton)
  updateButton()
  make.addEventListener('pointerdown', e => e.preventDefault())
  make.addEventListener('click', () => {
    const words = input.value
    const panel = bar.parentElement
    app.setClipLyrics(trackId, clipId, words)
    make.disabled = true
    void import('../voice/renderer').then(r => r.voiceNoteCount(words, app.track(trackId)?.voice?.lyricRules ?? 1, app.track(trackId)?.voice?.lang)).then(count => {
      const current = app.clip({ trackId, clipId })
      if (current && current.lyrics === words && count) app.makeVoiceNotes(trackId, clipId, count)
    }).catch(() => {
      const selected = app.selectedClip
      const currentHint = panel?.querySelector<HTMLElement>('.voice-hint')
      if (selected?.trackId === trackId && selected.clipId === clipId && currentHint) {
        currentHint.dataset.error = t('Could not read the lyrics. Please try again.')
        currentHint.textContent = currentHint.title = statusText() || currentHint.dataset.error
      }
    }).finally(updateButton)
  })

  const tuneLabel = document.createElement('label')
  tuneLabel.textContent = t('Tune ')
  const tuneSelect = document.createElement('select')
  tuneSelect.dataset.track = 'voice.tune'
  tuneSelect.setAttribute('aria-label', t('Tune'))
  // Plain is today's one note per syllable, made by the button beside it
  const plain = document.createElement('option'); plain.value = ''; plain.textContent = t('Plain')
  tuneSelect.append(plain)
  const keyLabel = document.createElement('label')
  keyLabel.textContent = t('Key ')
  const keySelect = document.createElement('select')
  keySelect.dataset.track = 'voice.tune_key'
  keySelect.setAttribute('aria-label', t('Key'))
  for (let i = -12; i <= 12; i++) { const option = document.createElement('option'); option.value = String(i); option.textContent = String(i); option.selected = i === 0; keySelect.append(option) }
  keyLabel.append(keySelect)
  const tempoLabel = document.createElement('label')
  tempoLabel.className = 'voice-tempo'
  const tempo = document.createElement('input')
  tempo.type = 'checkbox'; tempo.dataset.track = 'voice.tune_tempo'
  const tempoText = document.createTextNode('')
  tempoLabel.append(tempo, tempoText)
  const fit = document.createElement('button')
  fit.type = 'button'; fit.className = 'seg-btn'; fit.dataset.track = 'voice.tune_fit'; fit.textContent = t('Fit the tune to my words'); fit.disabled = true
  tuneLabel.append(tuneSelect)
  fit.addEventListener('pointerdown', e => e.preventDefault())
  void Promise.all([import('../voice/renderer'), import('../voice/tunes')]).then(async ([renderer, module]) => {
    const tunes = module.tunes(await renderer.voiceCatalog())
    const group = document.createElement('optgroup'); group.label = t('Ready songs')
    tunes.forEach(t => { const o = document.createElement('option'); o.value = t.id; o.textContent = t.name; (t.lyrics ? group : tuneSelect).append(o) })
    tuneSelect.append(group)
    const chosen = () => tunes.find(t => t.id === tuneSelect.value)!
    const update = () => { if (tuneSelect.value) tempoText.textContent = t(' Its tempo ({bpm} BPM)', { bpm: chosen().bpm }) }
    const choiceKey = `${trackId}/${clipId}`
    const saved = tuneChoices.get(choiceKey)
    if (saved && tunes.some(t => t.id === saved.tune)) {
      tuneSelect.value = saved.tune; keySelect.value = saved.key; tempo.checked = saved.tempo
      showTune()
    }
    const remember = (): void => { tuneChoices.set(choiceKey, { tune: tuneSelect.value, key: keySelect.value, tempo: tempo.checked }) }
    for (const control of [tuneSelect, keySelect, tempo]) control.addEventListener('change', remember)
    tuneSelect.addEventListener('change', update); update(); fit.disabled = false
    fit.addEventListener('click', () => {
      fit.disabled = true
      void (async () => {
        const { la } = await import('../voice/fit')
        const { fitClip } = await import('../voice/fit-clip')
        const t = chosen(), words = t.lyrics ?? (input.value.trim() ? input.value : la(t))
        const voice = app.track(trackId)?.voice
        if (!voice) return
        const slots = await renderer.readLyricSlots(words, voice.lyricRules ?? 1, voice.lang)
        const result = fitClip(t, words, slots, voice, Number(keySelect.value))
        app.applyVoiceFit(trackId, clipId, words, result, tempo.checked ? t.bpm : undefined)
      })().catch(() => { hint.textContent = t('Could not fit the tune. Please try again.') }).finally(() => { fit.disabled = false })
    })
  }).catch(() => { fit.title = t('Could not load tunes') })

  const watch = document.createElement('button')
  watch.dataset.track = 'voice.video_open'
  watch.type = 'button'
  watch.className = 'voice-watch'
  watch.textContent = t('Watch how')
  watch.addEventListener('click', () => openVoiceVideo(watch))

  const sung = document.createElement('p')
  sung.className = 'voice-sung'
  // as on the site: back to the first syllable, for the song and for the next live key
  const fromStart = document.createElement('button')
  fromStart.type = 'button'; fromStart.className = 'seg-btn voice-from-start'; fromStart.dataset.track = 'voice.from_start'
  fromStart.textContent = t('From the start'); fromStart.hidden = true
  fromStart.addEventListener('click', () => {
    const current = app.clip({ trackId, clipId })
    if (!current) return
    app.seekLiveSyllable(trackId, clipId, 'start')
    app.transport.setPosition(current.start + (sungIntervals(clipId)?.[0]?.start ?? 0))
    if (!app.transport.playing) app.togglePlay()
    else app.emit('transport')
  })
  let frame = 0
  const draw = (): void => {
    frame = 0
    if (!sung.isConnected) return
    const intervals = sungIntervals(clipId) ?? []
    const selected = app.selectedClip
    const currentClip = app.clip({ trackId, clipId })
    const active = app.transport.playing && currentClip && selected?.trackId === trackId && selected.clipId === clipId && currentVoiceSnapshot(app.project)
      ? sungNoteAt(intervals, app.transport.positionBeat() - currentClip.start) : -1
    // as on the site: the syllable the next live key sings
    const next = currentVoiceSnapshot(app.project) ? app.nextLiveChip(trackId, clipId) : -1
    sung.querySelectorAll<HTMLButtonElement>('button').forEach((button, i) => {
      button.classList.toggle('now', i === active)
      button.classList.toggle('sung', active >= 0 && i < active)
      button.classList.toggle('next', i === next)
      if (i === active) button.setAttribute('aria-current', 'true')
      else if (i === next) button.setAttribute('aria-current', 'step')
      else button.removeAttribute('aria-current')
    })
    if (app.transport.playing) frame = requestAnimationFrame(draw)
  }
  const followed = ['transport', 'syllable', 'arm', 'selection'] as const
  const follow = (): void => {
    if (!sung.isConnected) { for (const event of followed) app.off(event, follow); if (frame) cancelAnimationFrame(frame); return }
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    draw()
  }
  live(sung, () => {
    const syllables = sungSyllables(clipId) ?? []
    const intervals = sungIntervals(clipId) ?? []
    sung.replaceChildren()
    if (syllables.length) sung.append(t('Sings: '))
    syllables.forEach((text, i) => {
      const button = document.createElement('button')
      button.type = 'button'; button.dataset.track = 'voice.syllable_chip'; button.textContent = text
      button.setAttribute('aria-label', t('Sing from syllable {number}: {text}', { number: i + 1, text }))
      button.addEventListener('click', () => {
        const current = app.clip({ trackId, clipId })
        if (!current || !intervals[i]) return
        app.seekLiveSyllable(trackId, clipId, i, text)
        app.transport.setPosition(current.start + intervals[i].start)
        if (!app.transport.playing) app.togglePlay()
        else app.emit('transport')
      })
      sung.append(button)
      // as on the site: a breath mark where a phrase ends
      if (intervals[i]?.breath) {
        const mark = document.createElement('span')
        mark.className = 'voice-breath'; mark.textContent = '’'
        mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', t('breath')); mark.title = t('breath')
        sung.append(mark)
      }
      sung.append(' ')
    })
    if (!(app.clip({ trackId, clipId })?.lyrics ?? '').trim()) {
      const none = document.createElement('span')
      none.className = 'voice-no-words'; none.textContent = t('No words: the keys sing “ah”')
      sung.append(none)
    }
    fromStart.hidden = !syllables.length
    // a new bar is drawn before it is placed: mark it once it is on the page (a bar never placed lets go then)
    if (sung.isConnected) follow(); else requestAnimationFrame(follow)
  })
  for (const event of followed) app.on(event, follow)

  const hint = document.createElement('p')
  hint.className = 'voice-hint'
  hint.setAttribute('aria-live', 'polite')
  live(hint, () => {
    const text = statusText() || hint.dataset.error || (liveVoiceSlow()
      ? t('1 Type the words · 2 Each note sings one syllable · 3 Press Play · Live singing may crackle on this computer; Make notes from my words always works')
      : t('1 Type the words · 2 Each note sings one syllable · 3 Press Play · or arm the track and play your keys to sing live'))
    hint.textContent = hint.title = text
  })
  const guide = document.createElement('p')
  guide.className = 'voice-guide'
  guide.textContent = t('Click a syllable on a note to change it · hap-py splits a word · _ holds a note longer · of+the shares a note. A lone - or ~ also holds, as in other singing apps.')
  // The tune sits beside the button on the words row: Plain keeps "Make notes from my words"; a mood
  // or a ready song swaps in "Fit the tune to my words" with its key and tempo.
  const showTune = (): void => {
    const fitting = tuneSelect.value !== ''
    make.hidden = fitting
    fit.hidden = keyLabel.hidden = tempoLabel.hidden = !fitting
  }
  tuneSelect.addEventListener('change', showTune)
  showTune()
  const tools = document.createElement('div')
  tools.className = 'voice-tune'
  // how Latin-script words are read: English unless TR or FI is chosen (the app's own language never decides this)
  const langs = document.createElement('div')
  langs.setAttribute('role', 'group')
  langs.setAttribute('aria-label', t('Language of the words'))
  const langButtons = ([['en', 'EN', t('English'), undefined], ['tr', 'TR', t('Turkish'), 'tr'], ['fi', 'FI', t('Finnish'), 'fi']] as const).map(([id, text, name, lang]) => {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'seg-btn'; b.dataset.track = `voice.lang_${id}`; b.textContent = text
    b.title = name; b.setAttribute('aria-label', name)
    // like Make notes: keep the box focused (leaving it redraws the bar and would lose this click),
    // and sing the words typed so far in the language picked
    b.addEventListener('pointerdown', e => e.preventDefault())
    b.addEventListener('click', () => {
      if (input.value !== (app.clip({ trackId, clipId })?.lyrics ?? '')) app.setClipLyrics(trackId, clipId, input.value)
      app.setVoice(trackId, { lang })
    })
    return { b, lang }
  })
  const showLang = (): void => {
    if (!langs.isConnected && langs.dataset.shown) { app.off('tracks', showLang); return }
    langs.dataset.shown = '1'
    const current = app.track(trackId)?.voice?.lang
    for (const { b, lang } of langButtons) {
      b.setAttribute('aria-pressed', String(lang === current))
      b.classList.toggle('seg-on', lang === current)
    }
  }
  langs.append(...langButtons.map(x => x.b))
  showLang()
  app.on('tracks', showLang)
  tools.append(langs, tuneLabel, make, keyLabel, fit, tempoLabel)
  const singRow = document.createElement('div')
  singRow.className = 'voice-sing-row'
  singRow.append(sung, fromStart)
  bar.append(label, input, tools, watch, hint, engineLoadLine(), guide, singRow)
  return bar
}
