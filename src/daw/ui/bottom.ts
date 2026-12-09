import { t } from '../../i18n/i18n'
// Bottom editor panel: Clip (piano roll) / Instrument / Sounds / Mixer tabs for the
// current selection. Sounds loads its code on first use.

import type { DawApp } from '../daw-app'
import { buildAudioClipEditor } from './audio-editor'
import { MixerView } from './mixer'
import { PianoRoll } from './piano-roll'
import { StepGrid } from './step-grid'
import { watchLink, type VideoName } from './help-video'
import { buildVoiceClipBar } from './voice-editor'

type Tab = 'clip' | 'instrument' | 'sounds' | 'mixer'

export class BottomPanel {
  readonly el: HTMLElement
  private readonly app: DawApp
  readonly roll: PianoRoll
  private readonly steps: StepGrid
  private drumView: 'grid' | 'roll' = 'grid'
  private readonly mixer: MixerView
  private tab: Tab = 'instrument'
  private readonly tabs: HTMLElement
  private readonly body: HTMLElement
  private mountInstrument: ((host: HTMLElement, trackId: string) => void) | null = null
  private renders = 0

  constructor(app: DawApp) {
    this.app = app
    this.roll = new PianoRoll(app)
    this.steps = new StepGrid(app)
    this.mixer = new MixerView(app)
    this.el = document.createElement('div')
    this.el.className = 'bottom-panel'

    // drag handle: resize the whole bottom panel
    const grip = document.createElement('div')
    grip.className = 'bottom-resize'
    grip.title = t('Drag to resize')
    grip.addEventListener('pointerdown', e => {
      e.preventDefault()
      try {
        grip.setPointerCapture(e.pointerId)
      } catch {
        // synthetic
      }
      const move = (ev: PointerEvent): void => {
        const h = Math.min(Math.round(window.innerHeight * 0.7), Math.max(140, window.innerHeight - ev.clientY))
        const daw = this.el.parentElement
        if (daw) daw.style.gridTemplateRows = `1fr ${h}px`
      }
      const up = (): void => {
        grip.removeEventListener('pointermove', move)
        grip.removeEventListener('pointerup', up)
        grip.removeEventListener('pointercancel', up)
      }
      grip.addEventListener('pointermove', move)
      grip.addEventListener('pointerup', up)
      grip.addEventListener('pointercancel', up)
    })
    this.el.appendChild(grip)

    this.tabs = document.createElement('div')
    this.tabs.className = 'bottom-tabs'
    this.body = document.createElement('div')
    this.body.className = 'bottom-body'
    this.el.appendChild(this.tabs)
    this.el.appendChild(this.body)

    app.on('selection', () => {
      // picking a clip is an editing intent: show it
      if (app.selectedClip && (this.tab === 'instrument' || app.track(app.selectedClip.trackId)?.kind === 'voice')) this.tab = 'clip'
      this.render()
    })
    app.on('clips', () => {
      if (this.tab === 'clip') this.render(true)
    })
    app.on('tracks', () => this.render())
    // arming a track (header click / arm dot) surfaces its instrument —
    // unless the user is working the mixer, which also arms via strip names
    app.on('arm', () => {
      if (this.tab !== 'mixer' && this.tab !== 'sounds') this.tab = 'instrument'
      this.render()
    })
    this.render()
  }

  // main.ts plugs the per-kind instrument editors in through this hook.
  setInstrumentMount(fn: (host: HTMLElement, trackId: string) => void): void {
    this.mountInstrument = fn
    this.render()
  }

  private setTab(tab: Tab): void {
    this.tab = tab
    this.render()
  }

  private render(keepRollFocus = false): void {
    const sel = this.app.selectedClip
    const clip = this.app.clip(sel)
    const trackId = this.tab === 'clip' ? sel?.trackId : this.app.armedTrackId

    this.tabs.innerHTML = ''
    const render = ++this.renders
    for (const [tab, label] of [['clip', t('Clip')], ['instrument', t('Instrument')], ['sounds', t('Sounds')], ['mixer', t('Mixer')]] as const) {
      const b = document.createElement('button')
      b.dataset.track = 'clip.panel.' + tab
      b.type = 'button'
      b.className = 'seg-btn'
      b.textContent = label
      b.classList.toggle('seg-on', this.tab === tab)
      b.addEventListener('click', () => this.setTab(tab))
      this.tabs.appendChild(b)
    }
    const trackName = this.app.track(trackId ?? '')?.name
    if (trackName && this.tab !== 'mixer') {
      const label = document.createElement('span')
      label.className = 'bottom-track-label'
      label.textContent = trackName
      this.tabs.appendChild(label)
    }

    const drumClip = this.tab === 'clip' && !clip?.audio && clip && sel && this.app.track(sel.trackId)?.kind === 'drums'
    if (drumClip) {
      const sw = document.createElement('span')
      sw.className = 'bottom-view-switch'
      for (const [v, text, title] of [
        ['grid', t('Grid'), t('Step grid: click squares to build a beat')],
        ['roll', t('Piano roll'), t('Piano roll: draw drum hits at any time, not only on steps')],
      ] as const) {
        const b = document.createElement('button')
        b.dataset.track = 'clip.drum_view.' + v
        b.type = 'button'
        b.className = 'seg-btn'
        b.textContent = text
        b.title = title
        b.classList.toggle('seg-on', this.drumView === v)
        b.addEventListener('click', () => {
          this.drumView = v
          this.render()
        })
        sw.appendChild(b)
      }
      this.tabs.appendChild(sw)
    }

    // a small "Watch how" link at the right end of the tab bar, for what this panel is showing
    const kind = this.app.track(trackId ?? '')?.kind
    let video: VideoName | null = null
    if (this.tab === 'mixer') video = 'mixing'
    else if (this.tab === 'clip') video = !clip ? null : clip.audio ? 'recording' : drumClip ? 'drums' : kind === 'voice' ? null : 'clips'
    else if (this.tab === 'instrument') video = kind === 'voice' ? 'singing' : kind === 'audio' ? 'recording' : kind === 'drums' ? 'drums' : kind === 'synth' ? 'sound_design' : null
    if (video) this.tabs.appendChild(watchLink(video))

    this.mixer.unmount()
    // the roll is rebuilt after every edit: if it had the keys, it keeps them (Delete, Cmd+C/V/D act on its notes);
    // picking a clip or a tab moves them away
    const rollHadFocus = keepRollFocus && this.roll.el.contains(document.activeElement)
    this.body.innerHTML = ''
    this.body.classList.toggle('bottom-body-scroll', this.tab === 'instrument')
    this.body.classList.remove('bottom-body-voice')
    if (this.tab === 'clip') {
      if (clip?.audio && sel) {
        this.body.appendChild(buildAudioClipEditor(this.app, sel.trackId, clip))
      } else if (clip && sel && drumClip && this.drumView === 'grid') {
        this.steps.show(sel.trackId, clip)
        this.body.appendChild(this.steps.el)
      } else if (clip?.beat && sel && this.app.track(sel.trackId)?.kind === 'voice') {
        // a beat clip has no notes: its panel is the pads, the step grid and the text
        this.body.classList.add('bottom-body-voice')
        this.body.appendChild(buildVoiceClipBar(this.app, sel.trackId, clip.id))
      } else if (clip && sel) {
        this.roll.show(sel.trackId, clip)
        if (this.app.track(sel.trackId)?.kind === 'voice') {
          this.body.classList.add('bottom-body-voice')
          this.body.appendChild(buildVoiceClipBar(this.app, sel.trackId, clip.id))
        }
        this.body.appendChild(this.roll.el)
        if (rollHadFocus) this.roll.el.focus({ preventScroll: true })
      } else {
        this.hint(t('Select a clip to edit notes. Double-click an empty lane to create one. Draw notes by dragging; double-click a note to delete it.'))
      }
    } else if (this.tab === 'sounds' && trackId) {
      const app = this.app
      import('./sounds-panel')
        .then(m => { if (render === this.renders) m.mountSounds(this.body, app, trackId) })
        .catch(() => { if (render === this.renders) this.hint(t('Could not load the sounds. Check your connection and try again.')) })
    } else if (this.tab === 'mixer') {
      this.app.ensureAudio()
      this.body.appendChild(this.mixer.mount())
    } else if (trackId && this.mountInstrument) {
      this.mountInstrument(this.body, trackId)
    } else {
      this.hint(t('Arm or select a track to edit its instrument.'))
    }
  }

  private hint(text: string): void {
    const p = document.createElement('p')
    p.className = 'bottom-hint'
    p.textContent = text
    this.body.appendChild(p)
  }
}
