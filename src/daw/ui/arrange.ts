import { t } from '../../i18n/i18n'
import { toast } from '../../ui/toast'
import { frameDue } from '../light-mode'
import { featureUse } from '../analytics'
// Arrangement view: transport bar, track headers with mixer, beat-ruler with
// loop region, the clip grid with drag/move/resize, and the playhead.

import { AUTO_TARGETS, autoTargetMeta } from '../automation-targets'
import { displayChord } from '../chords/chord-names'
import { cancelChords, chords, chordsPercent, onChords, setChords } from '../chords/state'
import type { DawApp } from '../daw-app'
import { beatsPerBar, projectEndBeat, TempoMap, warpRate, type AutoTarget, type Clip, type TrackData } from '../project'
import { formatBeat } from '../voice/beat-format'
import { creatureName } from './creature-names'
import { buildClipBar, clipBarDismissed, shouldShowClipBar } from './clip-bar'
import { buildSessionGrid } from './session-grid'
import { buildLooperPanel } from './looper-panel'
import { sampleStore } from '../samples'
import { settings } from '../settings'
import { miniDial } from './mini-dial'
import { previewRects } from '../clip-preview'
import { CHANNELS_DEFAULT, CHANNELS_MIN, CHANNELS_STORAGE_KEY, channelsMax, clampChannelsWidth, restoreChannelsWidth } from './channels-width'

const ROW_H = 56
const AUTO_H = 44
// clip drag/resize + ruler snap comes from app settings (Settings panel)
const SNAP = (): number => settings.arrangeSnap
const AUTO_SNAP = 0.25

export class ArrangeView {
  readonly el: HTMLElement
  private readonly app: DawApp
  private ppb = 26 // pixels per beat (zoom)
  private readonly autoOpen = new Map<string, AutoTarget>()
  private ruler!: HTMLElement
  private lanes!: HTMLElement
  private headers!: HTMLElement
  private scroller!: HTMLElement
  private laneSpacer!: HTMLElement
  private scrollTop = 0
  private scrollLayoutPending = false
  // An add button that was just clicked, and where it was on screen: the list scrolls by the new row so the
  // button stays under the pointer. `tail` is the room below the buttons that makes that scroll possible
  // in a short list; it goes away as the list is scrolled back up.
  private holdAdd: { kind: string; top: number } | null = null
  private tail = 0
  private playhead!: HTMLElement
  private positionChip!: HTMLElement
  private playBtn!: HTMLButtonElement
  private recBtn!: HTMLButtonElement
  private loopBtn!: HTMLButtonElement
  private metroBtn!: HTMLButtonElement
  private writeBtn!: HTMLButtonElement
  // shows the open song's tempo, time signature and key (another song may be loaded)
  private syncSongFields: () => void = () => {}
  private readonly sessionGrid: { toggle(): void }
  private readonly looperPanel: { toggle(): void }

  constructor(app: DawApp) {
    this.app = app
    this.sessionGrid = buildSessionGrid(app)
    this.looperPanel = buildLooperPanel(app)
    this.el = document.createElement('div')
    this.el.className = 'arrange'
    this.el.appendChild(this.buildTransportBar())
    this.el.appendChild(this.buildBody())

    app.on('tracks', () => this.renderAll())
    app.on('clips', () => this.renderLanes())
    app.on('mixer', () => this.renderHeaders())
    app.on('selection', () => {
      const last = app.lastNewAudioClip
      if (last && (app.selectedClip?.trackId !== last.trackId || app.selectedClip?.clipId !== last.clipId)) app.lastNewAudioClip = null
      this.renderLanes()
    })
    app.on('project', () => {
      // bpm/time-sig/markers all affect the ruler + grid (and waveforms scale with bpm)
      this.syncSongFields()
      this.renderTransport()
      this.renderRuler()
      this.renderLanes()
    })
    app.on('transport', () => this.renderTransport())
    onChords(() => this.renderChordLane())

    this.scroller.addEventListener('scroll', () => { this.positionClipBar(); this.positionChordBar() })
    window.addEventListener('resize', () => { this.positionClipBar(); this.positionChordBar() })
    // the clip panel opening or a drag of the divider shrinks the lanes without a window resize
    new ResizeObserver(() => { this.positionClipBar(); this.positionChordBar() }).observe(this.scroller)
    this.renderAll()
    this.tickPlayhead()
  }

  // ---------- transport bar ----------

  private buildTransportBar(): HTMLElement {
    const bar = document.createElement('header')
    bar.className = 'transport-bar'

    const brand = document.createElement('span')
    brand.className = 'brand'
    brand.innerHTML = 'TRA<b>CKS</b>' // i18n: none (brand name)

    this.playBtn = btn(t('Play'), t('Play / stop (Space)'))
    this.playBtn.dataset.track = 'toolbar.play'
    this.playBtn.classList.add('transport-play')
    this.playBtn.addEventListener('click', () => this.app.togglePlay())

    const rewind = btn('|<', t('Back to start (Enter)'))
    rewind.dataset.track = 'toolbar.rewind'
    rewind.addEventListener('click', () => this.app.rewind())

    const recBtn = btn(t('Rec'), t('Record what you play into the armed track'))
    recBtn.dataset.track = 'toolbar.record'
    recBtn.classList.add('transport-rec')
    recBtn.addEventListener('click', () => this.app.toggleRecord())
    this.recBtn = recBtn

    this.loopBtn = btn(t('Loop'), t('Loop the marked region (drag on the ruler)'))
    this.loopBtn.dataset.track = 'toolbar.loop'
    this.loopBtn.addEventListener('click', e => {
      featureUse('loop', 'toggle', e.detail === 0 ? 'key' : 'click')
      this.app.project.loop.on = !this.app.project.loop.on
      this.app.emit('project')
      this.renderRuler()
    })

    this.metroBtn = btn(t('Click'), t('Metronome'))
    this.metroBtn.dataset.track = 'toolbar.metronome'
    this.metroBtn.addEventListener('click', () => {
      this.app.transport.metronome = !this.app.transport.metronome
      this.metroBtn.classList.toggle('seg-on', this.app.transport.metronome)
    })

    this.writeBtn = btn(t('W'), t('Automation write: while the song plays, moving a mixer knob such as volume or pan records the movement so the song repeats it. Click again to turn off.'))
    this.writeBtn.dataset.track = 'toolbar.automation_write'
    tip(this.writeBtn, t('Automation write: while the song plays, moving a mixer knob such as volume or pan records the movement so the song repeats it. Click again to turn off.'))
    this.writeBtn.addEventListener('click', () => this.app.toggleAutomationWrite())

    this.positionChip = document.createElement('output')
    this.positionChip.className = 'pos-chip'
    this.positionChip.textContent = '1.1'

    const bpm = miniDial({
      track: 'toolbar.tempo',
      label: 'BPM',
      get: () => this.app.project.bpm,
      set: v => this.app.setBpm(v),
      min: 40,
      max: 240,
      reset: 120,
      fmt: v => String(Math.round(v)),
      typed: true,
    })

    // song key (drives autotune)
    const key = document.createElement('span')
    key.className = 'mini-dial'
    const keyLabel = document.createElement('span')
    keyLabel.textContent = t('Key')
    const rootSel = document.createElement('select')
    rootSel.dataset.track = 'toolbar.key_root'
    rootSel.className = 'seg-select'
    rootSel.setAttribute('aria-label', t('Key'))
    tip(rootSel, t('Key of the song: the note it is built around'))
    ;['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].forEach((n, i) => {
      const o = document.createElement('option')
      o.value = String(i)
      o.textContent = n
      if (this.app.project.key.root === i) o.selected = true
      rootSel.appendChild(o)
    })
    rootSel.addEventListener('change', () => this.app.setKey({ root: Number(rootSel.value) }))
    const scaleSel = document.createElement('select')
    scaleSel.dataset.track = 'toolbar.scale'
    scaleSel.className = 'seg-select'
    scaleSel.setAttribute('aria-label', t('Scale'))
    tip(scaleSel, t('Scale: Chromatic = all notes allowed. Major or Minor = only the notes of the chosen key (used by autotune).'))
    for (const [v, label] of [['chromatic', t('Chrom')], ['major', t('Major')], ['minor', t('Minor')]] as const) {
      const o = document.createElement('option')
      o.value = v
      o.textContent = label
      if (this.app.project.key.scale === v) o.selected = true
      scaleSel.appendChild(o)
    }
    scaleSel.addEventListener('change', () => this.app.setKey({ scale: scaleSel.value as 'chromatic' | 'major' | 'minor' }))
    key.appendChild(keyLabel)
    key.appendChild(rootSel)
    key.appendChild(scaleSel)

    // time signature (display: bar grouping on the ruler/grid)
    const sig = document.createElement('span')
    sig.className = 'mini-dial'
    sig.title = t('Time signature (sets the bar length shown on the ruler)')
    const sigLabel = document.createElement('span')
    sigLabel.textContent = t('Sig')
    const sigSel = document.createElement('select')
    sigSel.dataset.track = 'toolbar.time_signature'
    sigSel.className = 'seg-select'
    sigSel.setAttribute('aria-label', t('Time signature'))
    sigSel.title = t('Time signature')
    for (const [num, den] of [[4, 4], [3, 4], [2, 4], [5, 4], [6, 8], [7, 8], [12, 8]] as const) {
      const o = document.createElement('option')
      o.value = `${num}/${den}`
      o.textContent = `${num}/${den}`
      if (this.app.project.timeSig.num === num && this.app.project.timeSig.den === den) o.selected = true
      sigSel.appendChild(o)
    }
    sigSel.addEventListener('change', () => {
      const [num, den] = sigSel.value.split('/').map(Number)
      this.app.setTimeSig({ num, den })
    })
    sig.appendChild(sigLabel)
    sig.appendChild(sigSel)

    this.syncSongFields = () => {
      const p = this.app.project
      const chip = bpm.querySelector('output')
      if (chip) chip.textContent = String(Math.round(p.bpm))
      rootSel.value = String(p.key.root)
      scaleSel.value = p.key.scale
      sigSel.value = `${p.timeSig.num}/${p.timeSig.den}`
    }

    const session = btn(t('Session'), t('Session view — launch looping clips in a scenes × tracks grid'))
    session.dataset.track = 'toolbar.session'
    session.addEventListener('click', () => this.sessionGrid.toggle())

    const looper = btn(t('Looper'), t('Looper mode — record loops and perform them live'))
    looper.dataset.track = 'toolbar.looper'
    looper.addEventListener('click', () => this.looperPanel.toggle())

    const zoomOut = btn('-', t('Zoom out'))
    zoomOut.dataset.track = 'toolbar.zoom_out'
    zoomOut.addEventListener('click', e => { this.setZoom(this.ppb / 1.4); featureUse('zoom', 'out', e.detail === 0 ? 'key' : 'click') })
    const zoomIn = btn('+', t('Zoom in'))
    zoomIn.dataset.track = 'toolbar.zoom_in'
    zoomIn.addEventListener('click', e => { this.setZoom(this.ppb * 1.4); featureUse('zoom', 'in', e.detail === 0 ? 'key' : 'click') })

    const spacer = document.createElement('span')
    spacer.className = 'bar-space'
    const topRight = document.createElement('span')
    topRight.className = 'bar-top-right'
    const rowBreak = document.createElement('span')
    rowBreak.className = 'bar-break'
    rowBreak.setAttribute('aria-hidden', 'true')

    bar.appendChild(brand)
    bar.appendChild(rewind)
    bar.appendChild(this.playBtn)
    bar.appendChild(this.recBtn)
    bar.appendChild(this.loopBtn)
    bar.appendChild(this.metroBtn)
    bar.appendChild(this.writeBtn)
    bar.appendChild(this.positionChip)
    bar.appendChild(bpm)
    bar.appendChild(sig)
    bar.appendChild(key)
    bar.appendChild(topRight)
    bar.appendChild(rowBreak)
    bar.appendChild(spacer)
    bar.appendChild(session)
    bar.appendChild(looper)
    bar.appendChild(zoomOut)
    bar.appendChild(zoomIn)
    return bar
  }

  // ---------- body ----------

  private buildBody(): HTMLElement {
    const body = document.createElement('div')
    body.className = 'arrange-body'

    this.headers = document.createElement('div')
    this.headers.className = 'track-headers'

    this.scroller = document.createElement('div')
    this.scroller.className = 'lane-scroll'
    const syncScroll = (source: HTMLElement, target: HTMLElement): void => {
      // an echo of a position set here carries nothing new, and arriving late it would undo the other pane's scroll
      if (this.scrollLayoutPending || source.scrollTop === this.scrollTop) return
      this.scrollTop = source.scrollTop
      if (target.scrollTop !== this.scrollTop) target.scrollTop = this.scrollTop
      const slack = this.scroller.scrollHeight - this.scroller.clientHeight - this.scrollTop
      if (this.tail > 0 && slack > 0) {
        this.tail = Math.max(0, this.tail - slack)
        this.scheduleScrollLayout()
      }
    }
    this.headers.addEventListener('scroll', () => syncScroll(this.headers, this.scroller))
    this.scroller.addEventListener('scroll', () => syncScroll(this.scroller, this.headers))
    const observer = new ResizeObserver(() => this.scheduleScrollLayout())
    observer.observe(this.headers)
    observer.observe(this.scroller)

    const inner = document.createElement('div')
    inner.className = 'lane-inner'
    this.ruler = document.createElement('div')
    this.ruler.className = 'ruler'
    this.lanes = document.createElement('div')
    this.lanes.className = 'lanes'
    this.playhead = document.createElement('div')
    this.playhead.className = 'playhead'
    inner.appendChild(this.ruler)
    inner.appendChild(this.lanes)
    inner.appendChild(this.playhead)
    this.scroller.appendChild(inner)

    this.bindRuler()

    body.appendChild(this.headers)
    body.appendChild(this.scroller)
    this.bindChannelsResize(body)
    return body
  }

  private bindChannelsResize(body: HTMLElement): void {
    const handle = document.createElement('div')
    handle.className = 'channels-resize'
    handle.dataset.track = 'track.pane_resize'
    handle.tabIndex = 0
    handle.setAttribute('role', 'separator')
    handle.setAttribute('aria-orientation', 'vertical')
    handle.setAttribute('aria-label', t('Resize channels'))
    body.appendChild(handle)

    let saved: string | null = null
    try { saved = localStorage.getItem(CHANNELS_STORAGE_KEY) } catch { /* storage unavailable */ }
    let preferred = restoreChannelsWidth(saved, Number.POSITIVE_INFINITY)
    let width = CHANNELS_DEFAULT
    const render = (): void => {
      width = clampChannelsWidth(preferred, window.innerWidth)
      this.el.style.setProperty('--channels-w', `${width}px`)
      handle.setAttribute('aria-valuemin', String(CHANNELS_MIN))
      handle.setAttribute('aria-valuemax', String(channelsMax(window.innerWidth)))
      handle.setAttribute('aria-valuenow', String(width))
    }
    const save = (): void => {
      try { localStorage.setItem(CHANNELS_STORAGE_KEY, String(preferred)) } catch { /* storage unavailable */ }
    }
    const setWidth = (next: number): void => {
      preferred = clampChannelsWidth(next, window.innerWidth)
      render()
      save()
    }
    render()
    window.addEventListener('resize', render)

    let drag: { id: number; x: number; width: number } | null = null
    let pending: number | null = null
    let frame = 0
    const flush = (): void => {
      frame = 0
      if (pending !== null) { setWidth(pending); pending = null }
    }
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return
      e.preventDefault()
      drag = { id: e.pointerId, x: e.clientX, width }
      handle.setPointerCapture(e.pointerId)
      handle.classList.add('dragging')
    })
    handle.addEventListener('pointermove', e => {
      if (!drag || drag.id !== e.pointerId) return
      pending = drag.width + e.clientX - drag.x
      if (!frame) frame = requestAnimationFrame(flush)
    })
    const end = (e: PointerEvent): void => {
      if (!drag || drag.id !== e.pointerId) return
      if (frame) cancelAnimationFrame(frame)
      flush()
      if (e.type === 'pointerup' && width !== drag.width) featureUse('pane', 'resize', 'drag')
      drag = null
      handle.classList.remove('dragging')
    }
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
    handle.addEventListener('lostpointercapture', end)
    handle.addEventListener('dblclick', () => setWidth(CHANNELS_DEFAULT))
    handle.addEventListener('keydown', e => {
      let next: number
      switch (e.key) {
        case 'ArrowLeft': next = width - 16; break
        case 'ArrowRight': next = width + 16; break
        case 'Home': next = CHANNELS_MIN; break
        case 'End': next = channelsMax(window.innerWidth); break
        default: return
      }
      e.preventDefault()
      e.stopPropagation()
      setWidth(next)
      featureUse('pane', 'resize', 'key')
    })
  }

  private scheduleScrollLayout(): void {
    if (this.scrollLayoutPending) return
    this.scrollLayoutPending = true
    requestAnimationFrame(() => {
      const add = this.headers.querySelector<HTMLElement>('.add-track-row')
      const hold = this.holdAdd
      this.holdAdd = null
      if (add && this.laneSpacer) {
        const style = getComputedStyle(add)
        const addHeight = add.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom)
        const size = (): void => {
          this.laneSpacer.style.height = `${addHeight + this.tail}px`
          this.headers.style.paddingBottom = `${Math.max(0, this.headers.clientHeight - this.scroller.clientHeight) + this.tail}px`
        }
        size()
        const held = hold && add.querySelector<HTMLElement>(`[data-track="track.add.${hold.kind}"]`)
        if (hold && held) {
          // scroll so the clicked button is back where it was, making room below the buttons if needed
          const box = this.headers.getBoundingClientRect()
          const inList = held.getBoundingClientRect().top - box.top + this.headers.scrollTop
          const want = Math.max(0, Math.round(inList - (hold.top - box.top)))
          // twice: while the lanes are shorter than the pane, the first pass only fills the pane
          for (let pass = 0; pass < 2; pass++) {
            const room = this.scroller.scrollHeight - this.scroller.clientHeight
            if (want <= room) break
            this.tail += want - room
            size()
          }
          this.scrollTop = want
        }
        this.scroller.scrollTop = this.scrollTop
        this.headers.scrollTop = this.scroller.scrollTop
        this.scrollTop = this.scroller.scrollTop
      }
      this.scrollLayoutPending = false
    })
  }

  private widthBeats(): number {
    return Math.max(projectEndBeat(this.app.project) + 16, 64)
  }

  private setZoom(ppb: number): void {
    this.ppb = Math.min(80, Math.max(8, ppb))
    this.renderLanes()
    this.renderRuler()
  }

  // ---------- ruler (position click + loop drag) ----------

  private bindRuler(): void {
    let dragStart: number | null = null
    let dragged = false
    this.ruler.addEventListener('pointerdown', e => {
      e.preventDefault()
      try {
        this.ruler.setPointerCapture(e.pointerId)
      } catch {
        // synthetic
      }
      dragStart = this.beatAt(e)
      dragged = false
    })
    this.ruler.addEventListener('pointermove', e => {
      if (dragStart === null) return
      const beat = this.beatAt(e)
      if (Math.abs(beat - dragStart) >= SNAP() / 2) {
        if (!dragged) this.app.checkpoint('loop region')
        dragged = true
        const loop = this.app.project.loop
        loop.start = Math.min(dragStart, beat)
        loop.end = Math.max(dragStart, beat)
        loop.on = true
        this.renderRuler()
      }
    })
    const up = (e: PointerEvent): void => {
      if (dragStart === null) return
      if (!dragged) {
        this.app.transport.setPosition(this.beatAt(e))
        this.app.emit('transport')
      } else {
        this.app.emit('project')
        if (e.type === 'pointerup') featureUse('loop', 'set', e.pointerType === 'touch' ? 'touch' : 'drag')
      }
      dragStart = null
    }
    this.ruler.addEventListener('pointerup', up)
    this.ruler.addEventListener('pointercancel', () => (dragStart = null))
    // double-click the ruler to drop a marker; Shift+double-click for a tempo change
    this.ruler.addEventListener('dblclick', e => {
      const tgt = e.target as HTMLElement
      if (tgt.classList.contains('ruler-marker') || tgt.classList.contains('ruler-tempo')) return
      const beat = Math.round(this.beatAt(e) * 4) / 4
      if (e.shiftKey) {
        const next = prompt(t('Tempo (BPM) from this point'), String(Math.round(this.app.project.bpm)))
        const bpm = Number(next)
        if (next && Number.isFinite(bpm) && bpm > 0) this.app.addTempo(beat, bpm)
      } else {
        const name = prompt(t('Marker name'), t('Section {n}', { n: this.app.project.markers.length + 1 }))
        if (name?.trim()) this.app.addMarker(beat, name.trim())
      }
    })
  }

  // tempo at a beat (for clip-display seconds↔beats under a variable tempo map)
  private localBpm(beat: number): number {
    return new TempoMap(this.app.project.bpm, this.app.project.tempoMap).bpmAtBeat(beat)
  }

  private beatAt(e: MouseEvent): number {
    const rect = this.lanes.getBoundingClientRect()
    const beat = (e.clientX - rect.left) / this.ppb
    return Math.max(0, Math.round(beat / SNAP()) * SNAP())
  }

  // ---------- rendering ----------

  renderAll(): void {
    this.renderHeaders()
    this.renderLanes()
    this.renderRuler()
    this.renderTransport()
  }

  private renderTransport(): void {
    this.playBtn.textContent = this.app.transport.playing ? t('Stop') : t('Play')
    this.playBtn.classList.toggle('seg-on', this.app.transport.playing)
    this.recBtn.classList.toggle('rec-live', this.app.recording)
    this.loopBtn.classList.toggle('seg-on', this.app.project.loop.on)
    this.writeBtn.classList.toggle('seg-on', this.app.automationWrite)
  }

  private renderHeaders(): void {
    this.headers.innerHTML = ''
    for (const track of this.app.project.tracks) {
      this.headers.appendChild(this.trackHeader(track))
    }
    const add = document.createElement('div')
    add.className = 'add-track-row'
    const recordVoice = btn(t('Record my voice'), t('Add an audio track if needed, then count in and record your microphone'))
    recordVoice.dataset.track = 'track.record_voice'
    recordVoice.classList.add('record-voice')
    recordVoice.addEventListener('click', () => void this.app.recordVoice())
    add.appendChild(recordVoice)
    for (const [label, kind, title] of [
      [t('+ Synth'), 'synth', t('Add a synthesizer track')],
      [t('+ Drums'), 'drums', t('Add an 808/909 drum machine track')],
      [t('+ Sampler'), 'sampler', t('Add a sampler track (load any audio, play it across the keys)')],
      [t('+ Pads'), 'pads', t('Add a 16-pad sample bank (drop audio on pads, finger-drum them)')],
      [t('+ Audio'), 'audio', t('Add an audio track (record mic / import files)')],
      [t('+ SoundFont'), 'soundfont', t('Add a SoundFont track — load a .sf2 bank of multisampled instruments')],
      [t('+ Singing voice'), 'voice', t('Add a singing voice: each clip sings the lyrics you type, one syllable per note')],
      [t('+ Beatbox'), 'beatbox', t('Add a beatbox: the voice’s mouth plays kicks, hats and snares, in time with the song')],
      [t('+ Creature'), 'creature', t('Add a creature: a songbird, seal, alligator or elephant, played from the keys, with its own calls')],
      [t('+ Group'), 'bus', t('Add a group bus — route other tracks into it for shared EQ/comp/FX and one fader')],
    ] as const) {
      const b = btn(label, title)
      b.dataset.track = 'track.add.' + kind
      b.addEventListener('click', () => {
        this.holdAdd = { kind, top: b.getBoundingClientRect().top }
        this.app.addTrack(kind)
        if (kind === 'voice') document.querySelector<HTMLInputElement>('.voice-lyrics input')?.focus()
      })
      add.appendChild(b)
    }
    this.headers.appendChild(add)
    this.scheduleScrollLayout()
  }

  private trackHeader(track: TrackData): HTMLElement {
    const el = document.createElement('div')
    el.className = 'track-head'
    if (this.app.armedTrackId === track.id) el.classList.add('track-armed')
    if (track.frozen) el.classList.add('track-frozen')
    el.title = t('Click to select this track and open its instrument')
    // clicking anywhere that isn't a control arms the track + shows its instrument
    el.addEventListener('click', e => {
      const t = e.target as HTMLElement
      if (t.closest('button, select, .mini-dial')) return
      this.app.armTrack(track.id)
    })

    const top = document.createElement('div')
    top.className = 'track-head-top'
    const arm = document.createElement('button')
    arm.dataset.track = 'track.arm'
    arm.type = 'button'
    arm.className = 'arm-dot'
    tip(arm, t('Arm for recording: your keyboard plays this track and Rec records into it'))
    arm.addEventListener('click', () => this.app.armTrack(track.id))
    const name = document.createElement('span')
    name.className = 'track-name'
    name.textContent = track.name
    name.title = t('Double-click to rename')
    name.addEventListener('dblclick', () => {
      const next = prompt(t('Track name'), track.name)
      if (next?.trim()) this.app.renameTrack(track.id, next)
    })
    const del = document.createElement('button')
    del.dataset.track = 'track.delete'
    del.type = 'button'
    del.className = 'track-del'
    del.textContent = 'x'
    del.title = t('Delete track')
    del.addEventListener('click', () => {
      if (confirm(t('Delete track "{name}" and its clips?', { name: track.name }))) this.app.removeTrack(track.id)
    })
    top.appendChild(arm)
    top.appendChild(name)
    if (track.kind !== 'bus' && track.kind !== 'voice') {
      const busy = this.app.freezing === track.id
      const frz = document.createElement('button')
      frz.dataset.track = 'track.freeze'
      frz.type = 'button'
      frz.className = 'track-freeze' + (track.frozen ? ' seg-on' : '')
      frz.textContent = busy ? '…' : track.frozen ? t('Frozen') : t('Freeze')
      frz.disabled = busy
      tip(frz, track.frozen
        ? t('Frozen: this track is now audio. Click to unfreeze and edit it again.')
        : t('Freeze: turn this track into audio to save computer power; click again to edit it'))
      frz.addEventListener('click', () => {
        if (track.frozen) this.app.unfreezeTrack(track.id)
        else void this.app.freezeTrack(track.id)
      })
      top.appendChild(frz)
    }
    top.appendChild(del)

    if (this.autoOpen.has(track.id)) el.style.height = `${ROW_H + AUTO_H}px`

    const controls = document.createElement('div')
    controls.className = 'track-head-controls'
    const auto = btn(t('A'), t('Automation: draw how this track\'s volume, pan or effects change over time'))
    auto.dataset.track = 'track.automation'
    tip(auto, t('Automation: draw how this track\'s volume, pan or effects change over time'))
    auto.classList.toggle('seg-on', this.autoOpen.has(track.id))
    auto.addEventListener('click', () => {
      if (this.autoOpen.has(track.id)) this.autoOpen.delete(track.id)
      else this.autoOpen.set(track.id, 'volume')
      this.renderHeaders()
      this.renderLanes()
    })
    controls.appendChild(auto)
    if (this.autoOpen.has(track.id)) {
      const sel = document.createElement('select')
      sel.dataset.track = 'track.automation_target'
      sel.className = 'seg-select'
      for (const meta of AUTO_TARGETS) {
        const o = document.createElement('option')
        o.value = meta.key
        o.textContent = ({ volume: t('Volume'), pan: t('Pan'), sendA: t('Reverb send'), sendB: t('Delay send'), eqLow: t('EQ low'), eqMid: t('EQ mid'), eqHigh: t('EQ high') }[meta.key]) + ((track.auto[meta.key]?.length ?? 0) > 0 ? ' •' : '')
        if (this.autoOpen.get(track.id) === meta.key) o.selected = true
        sel.appendChild(o)
      }
      sel.addEventListener('change', () => {
        this.autoOpen.set(track.id, sel.value as AutoTarget)
        this.renderLanes()
      })
      controls.appendChild(sel)
    }
    const mute = btn(t('M'), t('Mute: silence this track'))
    mute.dataset.track = 'track.mute'
    tip(mute, t('Mute: silence this track'))
    mute.classList.toggle('seg-on', track.mixer.mute)
    mute.addEventListener('click', () => this.app.setMixer(track.id, { mute: !track.mixer.mute }))
    const solo = btn(t('S'), t('Solo: hear only this track (and other soloed tracks)'))
    solo.dataset.track = 'track.solo'
    tip(solo, t('Solo: hear only this track (and other soloed tracks)'))
    solo.classList.toggle('seg-on', track.mixer.solo)
    solo.addEventListener('click', () => this.app.setMixer(track.id, { solo: !track.mixer.solo }))
    const vol = miniDial({
      track: 'track.volume',
      label: t('Vol'),
      get: () => track.mixer.volume,
      set: v => this.app.setMixer(track.id, { volume: v }),
      min: 0,
      max: 1,
      reset: 0.8,
      fmt: v => String(Math.round(v * 100)),
    })
    const pan = miniDial({
      track: 'track.pan',
      label: t('Pan'),
      get: () => track.mixer.pan,
      set: v => this.app.setMixer(track.id, { pan: v }),
      min: -1,
      max: 1,
      reset: 0,
      fmt: v => (Math.abs(v) < 0.05 ? t('C') : v < 0 ? t('L{n}', { n: Math.round(-v * 50) }) : t('R{n}', { n: Math.round(v * 50) })),
    })
    controls.appendChild(mute)
    controls.appendChild(solo)
    controls.appendChild(vol)
    controls.appendChild(pan)

    el.appendChild(top)
    el.appendChild(controls)
    return el
  }

  private renderRuler(): void {
    const beats = this.widthBeats()
    this.ruler.style.width = `${beats * this.ppb}px`
    this.ruler.innerHTML = ''
    const bpb = beatsPerBar(this.app.project.timeSig)
    let bar = 1
    for (let b = 0; b < beats; b += bpb) {
      const tick = document.createElement('span')
      tick.className = 'ruler-bar'
      tick.style.left = `${b * this.ppb}px`
      tick.textContent = String(bar++)
      this.ruler.appendChild(tick)
    }
    // tempo events — click to edit bpm, alt-click to delete
    this.app.project.tempoMap.forEach((ev, i) => {
      const flag = document.createElement('span')
      flag.className = 'ruler-tempo'
      flag.style.left = `${ev.beat * this.ppb}px`
      flag.textContent = `${Math.round(ev.bpm)}`
      flag.title = t('Tempo {bpm} BPM — click to change, {key}-click to delete', { bpm: Math.round(ev.bpm), key: altKey() })
      flag.addEventListener('pointerdown', e => {
        e.stopPropagation()
        if (e.altKey) {
          this.app.removeTempo(i)
        } else {
          const next = prompt(t('Tempo (BPM) at this point'), String(Math.round(ev.bpm)))
          const bpm = Number(next)
          if (next && Number.isFinite(bpm) && bpm > 0) this.app.addTempo(ev.beat, bpm)
        }
      })
      this.ruler.appendChild(flag)
    })
    // section markers — click to jump, alt-click to delete
    this.app.project.markers.forEach((m, i) => {
      const flag = document.createElement('span')
      flag.className = 'ruler-marker'
      flag.style.left = `${m.beat * this.ppb}px`
      flag.textContent = m.name
      flag.title = t('{name} — click to jump, {key}-click to delete', { name: m.name, key: altKey() })
      flag.addEventListener('pointerdown', e => {
        e.stopPropagation()
        if (e.altKey) {
          this.app.removeMarker(i)
        } else {
          this.app.transport.setPosition(m.beat)
          this.app.emit('transport')
        }
      })
      this.ruler.appendChild(flag)
    })
    const loop = this.app.project.loop
    if (loop.end > loop.start) {
      const region = document.createElement('div')
      region.className = 'loop-region'
      region.classList.toggle('loop-off', !loop.on)
      region.style.left = `${loop.start * this.ppb}px`
      region.style.width = `${(loop.end - loop.start) * this.ppb}px`
      this.ruler.appendChild(region)
    }
  }

  private renderLanes(): void {
    const beats = this.widthBeats()
    this.lanes.innerHTML = ''
    this.lanes.style.width = `${beats * this.ppb}px`
    this.lanes.style.backgroundSize = `${this.ppb * beatsPerBar(this.app.project.timeSig)}px 100%, ${this.ppb}px 100%`

    this.app.project.tracks.forEach(track => {
      const lane = document.createElement('div')
      lane.className = 'lane'
      lane.style.height = `${ROW_H}px`
      lane.dataset.trackId = track.id
      lane.addEventListener('dblclick', e => {
        const rect = this.lanes.getBoundingClientRect()
        const beat = Math.floor((e.clientX - rect.left) / this.ppb / SNAP()) * SNAP()
        if (track.kind !== 'audio' && track.kind !== 'bus') { this.app.addClip(track.id, beat); featureUse('clip', 'draw', 'click') }
      })
      if (track.kind === 'voice' && !track.clips.length) {
        const hint = document.createElement('span')
        hint.className = 'lane-voice-hint'
        hint.textContent = t('Double-click to add a clip')
        lane.appendChild(hint)
      }
      if (track.kind === 'audio' || track.kind === 'sampler' || track.kind === 'pads') {
        lane.addEventListener('dragover', e => {
          e.preventDefault()
          lane.classList.add('lane-drop')
        })
        lane.addEventListener('dragleave', () => lane.classList.remove('lane-drop'))
        lane.addEventListener('drop', e => {
          e.preventDefault()
          lane.classList.remove('lane-drop')
          const file = e.dataTransfer?.files?.[0]
          if (!file) return
          const fail = (): void => alert(t('Could not decode that audio file.'))
          if (track.kind === 'audio') {
            const rect = this.lanes.getBoundingClientRect()
            const beat = Math.max(0, Math.floor((e.clientX - rect.left) / this.ppb / SNAP()) * SNAP())
            void this.app.importAudioFile(file, track.id, beat).catch(fail)
          } else if (track.kind === 'sampler') {
            void this.app.loadSamplerFile(track.id, file).catch(fail)
          } else {
            const empty = track.pads.pads.findIndex(p => !p.sampleId)
            void this.app.loadPadFile(track.id, empty === -1 ? 0 : empty, file).catch(fail)
          }
        })
      }
      for (const clip of track.clips) {
        const element = this.clipEl(track, clip)
        lane.appendChild(element)
        if (clip.audio && this.app.lastNewAudioClip?.trackId === track.id && this.app.lastNewAudioClip.clipId === clip.id &&
            shouldShowClipBar({ lastNewAudioClip: this.app.lastNewAudioClip, selectedClip: this.app.selectedClip, dismissed: clipBarDismissed() })) {
          element.dataset.clipBarAnchor = 'true'
          lane.appendChild(buildClipBar(this.app, clip))
        }
      }
      this.lanes.appendChild(lane)
      if (this.autoOpen.has(track.id)) {
        this.lanes.appendChild(this.autoLaneEl(track))
      }
    })
    this.laneSpacer = document.createElement('div')
    this.lanes.appendChild(this.laneSpacer)
    this.renderChordLane()
    this.scheduleScrollLayout()
    requestAnimationFrame(() => { this.positionClipBar(); this.positionChordBar() })
    this.renderRuler()
  }

  /** The chord lane: a strip above the tracks with each chord at its time, the
   *  song's key, and the buttons that act on the chords. Rebuilt from the
   *  shared state whenever that changes; null state takes it away. */
  private buildChordLane(): HTMLElement {
    const state = chords()!
    const lane = document.createElement('div')
    lane.className = 'chord-lane'
    if (state.running) {
      const status = document.createElement('span')
      status.className = 'chord-progress'
      status.textContent = state.running.stage === 'model'
        ? t('Loading…')
        : t('Finding chords {percent}%', { percent: chordsPercent(state.running.stage, state.running.frac) })
      lane.appendChild(status)
    } else {
      for (const seg of state.segments) {
        const block = document.createElement('span')
        block.className = 'chord-block'
        block.style.left = `${seg.start * this.ppb}px`
        block.style.width = `${Math.max(10, (seg.end - seg.start) * this.ppb)}px`
        block.textContent = displayChord(seg.chord)
        block.title = `${displayChord(seg.chord)} (${seg.chord})`
        lane.appendChild(block)
      }
    }
    const bar = document.createElement('div')
    bar.className = 'chord-bar'
    bar.style.visibility = 'hidden' // placed by positionChordBar, one frame later
    if (state.running) {
      const stop = document.createElement('button')
      stop.type = 'button'
      stop.className = 'seg-btn'
      stop.dataset.track = 'clip.chords_stop'
      stop.textContent = t('Stop')
      stop.addEventListener('click', cancelChords)
      bar.appendChild(stop)
    } else {
      const key = document.createElement('span')
      key.className = 'chord-key'
      key.textContent = state.key
        ? t(state.key.mode === 'major' ? '{key} major' : '{key} minor', { key: state.key.rootName })
        : ''
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'seg-btn'
      add.dataset.track = 'clip.chords_add'
      add.textContent = t('Add a chord track')
      add.title = t('Put these chords on a new instrument track')
      add.addEventListener('click', () => {
        void import('../chords/show-chords').then(m => toast(m.addChordTrack(this.app)), () => toast(t('The chord track could not be added. Try again.')))
      })
      const hide = document.createElement('button')
      hide.type = 'button'
      hide.className = 'seg-btn chord-hide'
      hide.dataset.track = 'clip.chords_hide'
      hide.textContent = '×'
      hide.title = t('Hide the chords')
      hide.setAttribute('aria-label', t('Hide the chords'))
      hide.addEventListener('click', () => setChords(null))
      bar.append(key, add, hide)
    }
    lane.appendChild(bar)
    return lane
  }

  /** The chords changed (or the lanes were redrawn): the lane appears above
   *  every track, updates, or goes away. The lane's own DOM is the record —
   *  nothing is cached between calls, so a redraw can never leave a stale,
   *  invisible control bar behind. */
  private renderChordLane(): void {
    this.lanes.querySelector('.chord-lane')?.remove()
    if (!chords()) return
    this.lanes.prepend(this.buildChordLane())
    requestAnimationFrame(() => this.positionChordBar())
  }

  /** The chord lane's buttons float over the lane's right end, inside the
   *  visible part of the timeline, and hide when the lane is scrolled away. */
  private positionChordBar(): void {
    const lane = this.lanes.querySelector<HTMLElement>('.chord-lane')
    const bar = lane?.querySelector<HTMLElement>('.chord-bar')
    if (!bar || !lane) return
    const rect = lane.getBoundingClientRect()
    const viewport = this.scroller.getBoundingClientRect()
    bar.hidden = rect.bottom < viewport.top || rect.top > viewport.bottom
    bar.style.visibility = bar.hidden ? 'hidden' : ''
    if (bar.hidden) return
    const width = bar.offsetWidth
    bar.style.left = `${Math.max(8, Math.min(rect.right - width - 8, viewport.right - width - 8))}px`
    bar.style.top = `${Math.max(8, Math.min(rect.top + (rect.height - bar.offsetHeight) / 2, window.innerHeight - bar.offsetHeight - 8))}px`
  }

  private positionClipBar(): void {
    const bar = this.lanes.querySelector<HTMLElement>('.clip-bar')
    const anchor = this.lanes.querySelector<HTMLElement>('[data-clip-bar-anchor]')
    if (!bar || !anchor) return
    const rect = anchor.getBoundingClientRect()
    const viewport = this.scroller.getBoundingClientRect()
    bar.hidden = rect.right < viewport.left || rect.left > viewport.right || rect.bottom < viewport.top || rect.top > viewport.bottom
    if (bar.hidden) return
    // stay inside the lanes' visible box, so the bar never covers the clip panel or the toolbar
    const top = Math.max(8, viewport.top), bottom = Math.min(window.innerHeight - 8, viewport.bottom)
    const left = Math.max(8, viewport.left), right = Math.min(window.innerWidth - 8, viewport.right)
    bar.style.maxWidth = `${Math.max(0, right - left)}px`
    const width = bar.offsetWidth
    const height = bar.offsetHeight
    bar.style.left = `${Math.max(left, Math.min(rect.left, right - width))}px`
    const below = rect.bottom + 4, above = rect.top - height - 4
    const y = below + height <= bottom ? below : above >= top ? above : bottom - height
    bar.style.top = `${Math.max(top, Math.min(y, bottom - height))}px`
  }

  private clipEl(track: TrackData, clip: Clip): HTMLElement {
    const el = document.createElement('div')
    el.className = 'clip'
    const selected = this.app.selectedClip?.clipId === clip.id
    if (selected) el.classList.add('clip-on')
    el.style.left = `${clip.start * this.ppb}px`
    el.style.width = `${clip.length * this.ppb}px`

    if (clip.audio) {
      el.classList.add('clip-audio')
      const wave = document.createElement('canvas')
      wave.className = 'clip-wave'
      const w = Math.max(2, Math.round(clip.length * this.ppb))
      wave.width = w
      wave.height = ROW_H - 12
      drawWave(wave, clip, this.localBpm(clip.start))
      el.appendChild(wave)
    }
    let preview: HTMLCanvasElement | null = null
    // a voice clip shows the words it sings or says, a beat clip its beat as text, a creature clip its creature
    const words = track.kind === 'voice' ? (clip.creature ? creatureName(clip.creature.id) : clip.beat ? formatBeat(clip.beat.steps) : clip.speech ? clip.speech.text.trim() : clip.lyrics) : undefined
    if (!clip.audio && clip.notes.length) {
      preview = document.createElement('canvas')
      preview.className = 'clip-notes'
      preview.setAttribute('aria-label', t('{n} notes', { n: clip.notes.length }))
      drawNotes(preview, clip, this.ppb)
      el.appendChild(preview)
      el.title = t('{n} notes', { n: clip.notes.length })
      if (words) {
        const label = document.createElement('span')
        label.className = 'clip-label clip-lyrics'
        label.textContent = words
        el.appendChild(label)
        el.title = t('{n} notes: {lyrics}', { n: clip.notes.length, lyrics: words })
      }
    } else {
      const label = document.createElement('span')
      label.className = words && !clip.audio ? 'clip-label clip-lyrics' : 'clip-label'
      label.textContent = clip.audio ? (sampleStore.name(clip.audio.sampleId) ?? t('audio')) : words || t('empty')
      el.appendChild(label)
      if (words && !clip.audio) el.title = words
    }

    const grip = document.createElement('div')
    grip.className = 'clip-grip'
    el.appendChild(grip)

    // audio clips also get a left grip to trim the start (moves the content)
    const lgrip = document.createElement('div')
    lgrip.className = 'clip-grip clip-grip-left'
    if (clip.audio) el.appendChild(lgrip)

    // body drag = move; right grip = resize; left grip = trim start; click = select
    let mode: 'move' | 'size' | 'trim' | null = null
    let startX = 0
    let origStart = 0
    let origLen = 0
    let origOffset = 0
    let moved = false
    el.addEventListener('pointerdown', e => {
      e.stopPropagation()
      e.preventDefault()
      mode = e.target === grip ? 'size' : e.target === lgrip ? 'trim' : 'move'
      startX = e.clientX
      origStart = clip.start
      origLen = clip.length
      origOffset = clip.audio?.offsetSec ?? 0
      moved = false
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        // synthetic
      }
    })
    el.addEventListener('pointermove', e => {
      if (!mode) return
      const dBeats = Math.round((e.clientX - startX) / this.ppb / SNAP()) * SNAP()
      if (dBeats !== 0 && !moved) {
        moved = true
        this.app.checkpoint(`${mode} clip ${clip.id}`)
      }
      if (mode === 'move') {
        clip.start = Math.max(0, origStart + dBeats)
        el.style.left = `${clip.start * this.ppb}px`
      } else if (mode === 'size') {
        clip.length = Math.max(1, origLen + dBeats)
        el.style.width = `${clip.length * this.ppb}px`
        if (preview) drawNotes(preview, clip, this.ppb)
      } else {
        // trim start: move start right, shorten, and advance the source offset
        // so the audio under the cursor stays put
        const d = Math.min(Math.max(dBeats, -origStart), origLen - 1)
        clip.start = origStart + d
        clip.length = origLen - d
        if (clip.audio) {
          const rate = warpRate(clip.audio, this.app.project.bpm)
          clip.audio.offsetSec = Math.max(0, origOffset + d * (60 / this.localBpm(clip.start)) * rate)
        }
        el.style.left = `${clip.start * this.ppb}px`
        el.style.width = `${clip.length * this.ppb}px`
      }
    })
    const up = (e: PointerEvent): void => {
      if (!mode) return
      if (moved && e.type === 'pointerup') featureUse('clip', mode === 'move' ? 'move' : 'resize', e.pointerType === 'touch' ? 'touch' : 'drag')
      mode = null
      this.app.selectClip(track.id, clip.id)
      if (moved) this.app.emit('clips')
    }
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('dblclick', e => e.stopPropagation())
    return el
  }

  // ---------- automation lane ----------

  private autoLaneEl(track: TrackData): HTMLElement {
    const target = this.autoOpen.get(track.id) ?? 'volume'
    const meta = autoTargetMeta(target)
    const points = (track.auto[target] ??= []) // lazily create on first interaction
    const range = meta.max - meta.min
    const toY = (v: number): number => (1 - (v - meta.min) / range) * AUTO_H
    const fromY = (y: number): number => {
      const n = Math.min(1, Math.max(0, y / AUTO_H))
      return meta.min + (1 - n) * range
    }
    const idleV = meta.staticValue(track.mixer)

    const lane = document.createElement('div')
    lane.className = 'auto-lane'
    lane.style.height = `${AUTO_H}px`
    lane.style.width = `${this.widthBeats() * this.ppb}px`

    const draw = (): void => {
      lane.querySelector('svg')?.remove()
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('width', String(this.widthBeats() * this.ppb))
      svg.setAttribute('height', String(AUTO_H))
      if (points.length > 0) {
        const sorted = [...points].sort((a, b) => a.beat - b.beat)
        // step segments (hold) draw flat-then-jump; others are straight
        const coords = [`0,${toY(sorted[0].value)}`]
        for (let i = 0; i < sorted.length; i++) {
          const p = sorted[i]
          coords.push(`${p.beat * this.ppb},${toY(p.value)}`)
          if (p.shape === 'hold' && i + 1 < sorted.length) {
            coords.push(`${sorted[i + 1].beat * this.ppb},${toY(p.value)}`)
          }
        }
        coords.push(`${this.widthBeats() * this.ppb},${toY(sorted[sorted.length - 1].value)}`)
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline')
        line.setAttribute('points', coords.join(' '))
        line.setAttribute('class', 'auto-line')
        svg.appendChild(line)
      } else {
        const mid = document.createElementNS('http://www.w3.org/2000/svg', 'line')
        mid.setAttribute('x1', '0')
        mid.setAttribute('x2', String(this.widthBeats() * this.ppb))
        mid.setAttribute('y1', String(toY(idleV)))
        mid.setAttribute('y2', String(toY(idleV)))
        mid.setAttribute('class', 'auto-line auto-line-idle')
        svg.appendChild(mid)
      }
      lane.prepend(svg)
    }

    const dotEl = (p: { beat: number; value: number; shape?: 'linear' | 'hold' | 'exp' }): HTMLElement => {
      const dot = document.createElement('div')
      dot.className = 'auto-dot'
      const place = (): void => {
        dot.style.left = `${p.beat * this.ppb - 4}px`
        dot.style.top = `${toY(p.value) - 4}px`
        dot.classList.toggle('auto-dot-hold', p.shape === 'hold')
        dot.classList.toggle('auto-dot-exp', p.shape === 'exp')
        dot.title = t('{value} — alt-click cycles curve shape ({shape}), double-click deletes', { value: meta.fmt(p.value), shape: p.shape === 'hold' ? t('hold') : p.shape === 'exp' ? t('exp') : t('linear') })
      }
      place()
      let dragging = false
      let touched = false
      dot.addEventListener('pointerdown', e => {
        e.preventDefault()
        e.stopPropagation()
        if (e.altKey) {
          // cycle the segment shape leaving this point
          this.app.checkpoint(`automation ${track.id}`)
          p.shape = p.shape === undefined ? 'hold' : p.shape === 'hold' ? 'exp' : undefined
          place()
          draw()
          this.app.automationEdited()
          return
        }
        dragging = true
        touched = false
        try {
          dot.setPointerCapture(e.pointerId)
        } catch {
          // synthetic
        }
      })
      dot.addEventListener('pointermove', e => {
        if (!dragging) return
        if (!touched) {
          touched = true
          this.app.checkpoint(`automation ${track.id}`)
        }
        const rect = lane.getBoundingClientRect()
        p.beat = Math.max(0, Math.round((e.clientX - rect.left) / this.ppb / AUTO_SNAP) * AUTO_SNAP)
        p.value = fromY(e.clientY - rect.top)
        place()
        draw()
      })
      const up = (): void => {
        if (dragging && touched) {
          points.sort((a, b) => a.beat - b.beat)
          this.app.automationEdited()
        }
        dragging = false
      }
      dot.addEventListener('pointerup', up)
      dot.addEventListener('pointercancel', up)
      dot.addEventListener('dblclick', e => {
        e.stopPropagation()
        this.app.checkpoint(`automation ${track.id}`)
        const i = points.indexOf(p)
        if (i !== -1) points.splice(i, 1)
        this.app.automationEdited()
      })
      return dot
    }

    lane.addEventListener('pointerdown', e => {
      if (e.target !== lane && (e.target as HTMLElement).tagName !== 'svg') return
      const rect = lane.getBoundingClientRect()
      this.app.checkpoint(`automation ${track.id}`)
      points.push({
        beat: Math.max(0, Math.round((e.clientX - rect.left) / this.ppb / AUTO_SNAP) * AUTO_SNAP),
        value: fromY(e.clientY - rect.top),
      })
      points.sort((a, b) => a.beat - b.beat)
      this.app.automationEdited()
    })

    draw()
    for (const p of points) lane.appendChild(dotEl(p))
    return lane
  }

  // ---------- playhead ----------

  private tickPlayhead(): void {
    let lastDraw = -Infinity
    const step = (): void => {
      const beat = this.app.transport.positionBeat()
      const now = performance.now()
      if (frameDue(now, lastDraw, 66)) {
        lastDraw = now
        this.playhead.style.transform = `translateX(${beat * this.ppb}px)`
        const bar = Math.floor(beat / 4) + 1
        const sub = Math.floor(beat % 4) + 1
        this.positionChip.textContent = `${bar}.${sub}`
      }
      if (this.app.transport.playing) {
        const x = beat * this.ppb
        const view = this.scroller
        if (x < view.scrollLeft || x > view.scrollLeft + view.clientWidth - 80) {
          view.scrollLeft = Math.max(0, x - 80)
        }
      }
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }
}

// small picture of the clip's notes; pitch range is the clip's own
function drawNotes(canvas: HTMLCanvasElement, clip: Clip, ppb: number): void {
  const w = Math.max(2, Math.round(clip.length * ppb))
  const h = ROW_H - 12
  canvas.width = w
  canvas.height = h
  const g = canvas.getContext('2d')
  if (!g) return
  g.clearRect(0, 0, w, h)
  for (const r of previewRects(clip.notes, clip.length, w, h)) {
    g.fillStyle = `rgba(29, 29, 27, ${0.4 + 0.5 * r.vel})`
    g.fillRect(Math.round(r.x), Math.round(r.y), Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h)))
  }
}

// min/max peak columns of the clip's slice of its sample
function drawWave(canvas: HTMLCanvasElement, clip: Clip, bpm: number): void {
  const region = clip.audio
  if (!region) return
  const buffer = sampleStore.get(region.sampleId)
  const g = canvas.getContext('2d')
  if (!buffer || !g) return
  const data = buffer.getChannelData(0)
  const spb = 60 / bpm
  const rate = warpRate(region, bpm)
  const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
  const i1 = Math.min(data.length, i0 + Math.floor(clip.length * spb * rate * buffer.sampleRate))
  const span = Math.max(1, i1 - i0)
  const w = canvas.width
  const h = canvas.height
  const mid = h / 2
  g.clearRect(0, 0, w, h)
  g.fillStyle = 'rgba(29, 29, 27, 0.55)'
  const step = span / w
  for (let x = 0; x < w; x++) {
    let min = 1
    let max = -1
    const from = i0 + Math.floor(x * step)
    const to = Math.min(i1, from + Math.ceil(step))
    for (let i = from; i < to; i += Math.max(1, Math.floor(step / 24))) {
      const v = data[i]
      if (v < min) min = v
      if (v > max) max = v
    }
    if (max < min) continue
    g.fillRect(x, mid + min * mid, 1, Math.max(1, (max - min) * mid))
  }
}

function btn(text: string, title: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.dataset.track = 'toolbar.control'
  b.type = 'button'
  b.className = 'seg-btn'
  b.textContent = text
  b.title = title
  return b
}

function tip(el: HTMLElement, text: string): void {
  el.title = text
  el.setAttribute('aria-label', text)
}

function altKey(): string {
  return typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? 'Option' : 'Alt'
}
