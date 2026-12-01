import { t } from '../../i18n/i18n'
import { frameDue } from '../light-mode'
// Mixer view: one channel strip per track — clickable name (arms the track),
// a real vertical fader beside its meter, pan, mute/solo, then EQ /
// compressor / send groups — plus a master strip. Meters animate only while
// mounted.

import type { DawApp } from '../daw-app'
import type { EqBand, TrackData } from '../project'
import { buildEqEditor } from './eq-editor'
import { fader } from './fader'
import { miniDial } from './mini-dial'

export class MixerView {
  readonly el: HTMLElement
  private readonly app: DawApp
  private readonly eqEditor: { open(trackId: string): void }
  private meters: { canvas: HTMLCanvasElement; peak: () => number; hold: number }[] = []
  private lufsEl: HTMLElement | null = null
  private raf = 0

  constructor(app: DawApp) {
    this.app = app
    this.eqEditor = buildEqEditor(app)
    this.el = document.createElement('div')
    this.el.className = 'mixer'
  }

  mount(): HTMLElement {
    this.render()
    this.startMeters()
    return this.el
  }

  unmount(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  render(): void {
    this.el.innerHTML = ''
    this.meters = []
    this.lufsEl = null
    for (const track of this.app.project.tracks) {
      this.el.appendChild(this.strip(track))
    }
    this.el.appendChild(this.masterStrip())
  }

  private dial(
    label: string,
    control: string,
    track: TrackData,
    opts: { min: number; max: number; reset: number; fmt?: (v: number) => string },
    get: () => number,
    apply: (v: number) => Partial<TrackData['mixer']>,
  ): HTMLElement {
    return miniDial({
      track: control,
      label,
      get,
      set: v => this.app.setMixer(track.id, apply(v)),
      min: opts.min,
      max: opts.max,
      reset: opts.reset,
      fmt: opts.fmt ?? (v => v.toFixed(1)),
    })
  }

  private meterCanvas(peak: () => number): HTMLCanvasElement {
    const canvas = document.createElement('canvas')
    canvas.className = 'mix-meter'
    canvas.width = 10
    canvas.height = 136
    this.meters.push({ canvas, peak, hold: 0 })
    return canvas
  }

  private strip(track: TrackData): HTMLElement {
    const m = track.mixer
    const strip = document.createElement('div')
    strip.className = 'mix-strip'
    if (this.app.armedTrackId === track.id) strip.classList.add('mix-armed')

    const name = document.createElement('button')
    name.dataset.track = 'mixer.track_select'
    name.type = 'button'
    name.className = 'mix-name'
    name.textContent = track.name
    name.title = t('Click to select this track (your keyboard plays it)')
    name.addEventListener('click', () => this.app.armTrack(track.id))
    strip.appendChild(name)

    const main = document.createElement('div')
    main.className = 'mix-main'

    // fader + meter
    const faderCol = document.createElement('div')
    faderCol.className = 'mix-fader-col'
    faderCol.appendChild(
      fader({
        track: 'mixer.volume',
        get: () => m.volume,
        set: v => this.app.setMixer(track.id, { volume: v }),
        min: 0,
        max: 1,
        reset: 0.8,
        fmt: v => String(Math.round(v * 100)),
      }),
    )
    faderCol.appendChild(this.meterCanvas(() => this.app.song?.channel(track.id)?.meterPeak() ?? 0))
    main.appendChild(faderCol)

    // controls column
    const col = document.createElement('div')
    col.className = 'mix-ctrl-col'

    const out = document.createElement('div')
    out.className = 'mix-section'
    out.appendChild(this.dial(t('Pan'), 'mixer.pan', track, {
      min: -1, max: 1, reset: 0,
      fmt: v => (Math.abs(v) < 0.05 ? t('C') : v < 0 ? t('L{n}', { n: Math.round(-v * 50) }) : t('R{n}', { n: Math.round(v * 50) })),
    }, () => m.pan, v => ({ pan: v })))
    const mute = segBtn(t('M'), t('Mute this track'))
    mute.dataset.track = 'mixer.mute'
    mute.classList.toggle('seg-on', m.mute)
    mute.addEventListener('click', () => this.app.setMixer(track.id, { mute: !m.mute }))
    const solo = segBtn(t('S'), t('Solo: hear only soloed tracks'))
    solo.dataset.track = 'mixer.solo'
    solo.classList.toggle('seg-on', m.solo)
    solo.addEventListener('click', () => this.app.setMixer(track.id, { solo: !m.solo }))
    out.appendChild(mute)
    out.appendChild(solo)
    col.appendChild(out)

    const eq = document.createElement('div')
    eq.className = 'mix-section'
    const eqTag = sectionTag('EQ')
    const eqBtn = document.createElement('button')
    eqBtn.dataset.track = 'mixer.eq_open'
    eqBtn.type = 'button'
    eqBtn.className = 'mix-eq-edit'
    eqBtn.textContent = t('edit')
    eqBtn.title = t('Open the parametric EQ (up to 8 bands, curve + spectrum)')
    eqBtn.addEventListener('click', () => this.eqEditor.open(track.id))
    const eqHead = document.createElement('div')
    eqHead.className = 'mix-eq-head'
    eqHead.appendChild(eqTag)
    eqHead.appendChild(eqBtn)
    eq.appendChild(eqHead)
    // quick gain dials for the first three (low/mid/high) bands
    eq.appendChild(this.dial(t('Hi'), 'mixer.eq_high', track, { min: -18, max: 18, reset: 0, fmt: db }, () => m.eq[2]?.gain ?? 0, v => ({ eq: setBandGain(m.eq, 2, v) })))
    eq.appendChild(this.dial(t('Mid'), 'mixer.eq_mid', track, { min: -18, max: 18, reset: 0, fmt: db }, () => m.eq[1]?.gain ?? 0, v => ({ eq: setBandGain(m.eq, 1, v) })))
    eq.appendChild(this.dial(t('Lo'), 'mixer.eq_low', track, { min: -18, max: 18, reset: 0, fmt: db }, () => m.eq[0]?.gain ?? 0, v => ({ eq: setBandGain(m.eq, 0, v) })))
    col.appendChild(eq)

    const comp = document.createElement('div')
    comp.className = 'mix-section'
    const compBtn = segBtn(t('Comp'), t('Compressor on/off'))
    compBtn.dataset.track = 'mixer.compressor_toggle'
    compBtn.classList.toggle('seg-on', m.comp.on)
    compBtn.addEventListener('click', () => {
      this.app.setMixer(track.id, { comp: { ...m.comp, on: !m.comp.on } })
      compBtn.classList.toggle('seg-on', m.comp.on)
      compDials.classList.toggle('mix-dim', !m.comp.on)
    })
    comp.appendChild(compBtn)
    const compDials = document.createElement('div')
    compDials.className = 'mix-subrow'
    compDials.classList.toggle('mix-dim', !m.comp.on)
    compDials.appendChild(this.dial(t('Thr'), 'mixer.compressor_threshold', track, { min: -60, max: 0, reset: -18, fmt: db }, () => m.comp.threshold, v => ({ comp: { ...m.comp, threshold: v } })))
    compDials.appendChild(this.dial(t('Rat'), 'mixer.compressor_ratio', track, { min: 1, max: 20, reset: 3, fmt: v => `${v.toFixed(1)}:1` }, () => m.comp.ratio, v => ({ comp: { ...m.comp, ratio: v } })))
    compDials.appendChild(this.dial(t('Atk'), 'mixer.compressor_attack', track, { min: 0.001, max: 0.3, reset: 0.01, fmt: ms }, () => m.comp.attack, v => ({ comp: { ...m.comp, attack: v } })))
    compDials.appendChild(this.dial(t('Rel'), 'mixer.compressor_release', track, { min: 0.02, max: 1, reset: 0.18, fmt: ms }, () => m.comp.release, v => ({ comp: { ...m.comp, release: v } })))
    compDials.appendChild(this.dial(t('Mk'), 'mixer.compressor_makeup', track, { min: 0.25, max: 4, reset: 1, fmt: x100 }, () => m.comp.makeup, v => ({ comp: { ...m.comp, makeup: v } })))
    comp.appendChild(compDials)
    col.appendChild(comp)

    const gate = document.createElement('div')
    gate.className = 'mix-section'
    const gateBtn = segBtn(t('Gate'), t('Noise gate: silence the track below a threshold'))
    gateBtn.dataset.track = 'mixer.gate_toggle'
    gateBtn.classList.toggle('seg-on', m.gate.on)
    const gateDials = document.createElement('div')
    gateDials.className = 'mix-subrow'
    gateDials.classList.toggle('mix-dim', !m.gate.on)
    gateBtn.addEventListener('click', () => {
      this.app.setMixer(track.id, { gate: { ...m.gate, on: !m.gate.on } })
      gateBtn.classList.toggle('seg-on', m.gate.on)
      gateDials.classList.toggle('mix-dim', !m.gate.on)
    })
    gate.appendChild(gateBtn)
    gateDials.appendChild(this.dial(t('Thr'), 'mixer.gate_threshold', track, { min: 0, max: 0.3, reset: 0.04, fmt: x100 }, () => m.gate.threshold, v => ({ gate: { ...m.gate, threshold: v } })))
    gateDials.appendChild(this.dial(t('Flr'), 'mixer.gate_floor', track, { min: 0, max: 1, reset: 0, fmt: x100 }, () => m.gate.floor, v => ({ gate: { ...m.gate, floor: v } })))
    gate.appendChild(gateDials)
    col.appendChild(gate)

    const deEss = document.createElement('div')
    deEss.className = 'mix-section'
    const deEssBtn = segBtn(t('De-ess'), t('De-esser: tame harsh sibilance (s/sh sounds)'))
    deEssBtn.dataset.track = 'mixer.deesser_toggle'
    deEssBtn.classList.toggle('seg-on', m.deEss.on)
    const deEssDials = document.createElement('div')
    deEssDials.className = 'mix-subrow'
    deEssDials.classList.toggle('mix-dim', !m.deEss.on)
    deEssBtn.addEventListener('click', () => {
      this.app.setMixer(track.id, { deEss: { ...m.deEss, on: !m.deEss.on } })
      deEssBtn.classList.toggle('seg-on', m.deEss.on)
      deEssDials.classList.toggle('mix-dim', !m.deEss.on)
    })
    deEss.appendChild(deEssBtn)
    deEssDials.appendChild(this.dial(t('Amt'), 'mixer.deesser_amount', track, { min: 0, max: 1, reset: 0.5, fmt: x100 }, () => m.deEss.amount, v => ({ deEss: { ...m.deEss, amount: v } })))
    deEssDials.appendChild(this.dial(t('Frq'), 'mixer.deesser_frequency', track, { min: 2000, max: 12000, reset: 6500, fmt: v => `${(v / 1000).toFixed(1)}k` }, () => m.deEss.freq, v => ({ deEss: { ...m.deEss, freq: v } })))
    deEss.appendChild(deEssDials)
    col.appendChild(deEss)

    const sends = document.createElement('div')
    sends.className = 'mix-section'
    sends.appendChild(sectionTag(t('Send')))
    sends.appendChild(this.dial(t('Rev'), 'mixer.send_reverb', track, { min: 0, max: 1, reset: 0, fmt: x100 }, () => m.sendA, v => ({ sendA: v })))
    sends.appendChild(this.dial(t('Dly'), 'mixer.send_delay', track, { min: 0, max: 1, reset: 0, fmt: x100 }, () => m.sendB, v => ({ sendB: v })))
    col.appendChild(sends)

    // output routing: master or any group bus (a bus can't route to itself)
    const buses = this.app.project.tracks.filter(t => t.kind === 'bus' && t.id !== track.id)
    if (buses.length > 0) {
      const route = document.createElement('div')
      route.className = 'mix-section'
      route.appendChild(sectionTag(t('Out')))
      const sel = document.createElement('select')
      sel.dataset.track = 'mixer.output'
      sel.className = 'seg-select'
      sel.title = t('Route this track to the master bus or into a group bus')
      const masterOpt = document.createElement('option')
      masterOpt.value = 'master'
      masterOpt.textContent = t('Master')
      if (m.output === 'master') masterOpt.selected = true
      sel.appendChild(masterOpt)
      for (const bus of buses) {
        const o = document.createElement('option')
        o.value = bus.id
        o.textContent = bus.name
        if (m.output === bus.id) o.selected = true
        sel.appendChild(o)
      }
      sel.addEventListener('change', () => this.app.setMixer(track.id, { output: sel.value }))
      route.appendChild(sel)
      col.appendChild(route)
    }

    const duck = document.createElement('div')
    duck.className = 'mix-section'
    duck.appendChild(sectionTag(t('Duck')))
    const src = document.createElement('select')
    src.dataset.track = 'mixer.sidechain_source'
    src.className = 'seg-select'
    src.title = t('Sidechain: dip this track whenever the chosen track plays (classic kick-pump)')
    const none = document.createElement('option')
    none.value = ''
    none.textContent = t('Off')
    src.appendChild(none)
    for (const other of this.app.project.tracks) {
      if (other.id === track.id) continue
      const o = document.createElement('option')
      o.value = other.id
      o.textContent = other.name
      if (m.duck.source === other.id) o.selected = true
      src.appendChild(o)
    }
    src.addEventListener('change', () =>
      this.app.setMixer(track.id, { duck: { amount: m.duck.amount || (src.value ? 0.6 : 0), source: src.value || null } }),
    )
    duck.appendChild(src)
    duck.appendChild(this.dial(t('Amt'), 'mixer.sidechain_amount', track, { min: 0, max: 1, reset: 0, fmt: x100 }, () => m.duck.amount, v => ({ duck: { ...m.duck, amount: v } })))
    col.appendChild(duck)

    main.appendChild(col)
    strip.appendChild(main)
    return strip
  }

  private masterStrip(): HTMLElement {
    const strip = document.createElement('div')
    strip.className = 'mix-strip mix-master'
    const name = document.createElement('div')
    name.className = 'mix-name mix-name-static'
    name.textContent = t('MASTER')
    strip.appendChild(name)
    const main = document.createElement('div')
    main.className = 'mix-main'
    const faderCol = document.createElement('div')
    faderCol.className = 'mix-fader-col'
    faderCol.appendChild(this.meterCanvas(() => this.app.song?.masterPeak() ?? 0))
    main.appendChild(faderCol)
    const lufs = document.createElement('div')
    lufs.className = 'mix-lufs'
    const lufsTag = document.createElement('span')
    lufsTag.className = 'mix-lufs-tag'
    lufsTag.textContent = 'LUFS-M' // i18n: none (loudness unit)
    const lufsVal = document.createElement('span')
    lufsVal.className = 'mix-lufs-val'
    lufsVal.textContent = '−∞'
    lufs.appendChild(lufsTag)
    lufs.appendChild(lufsVal)
    main.appendChild(lufs)
    this.lufsEl = lufsVal
    const note = document.createElement('div')
    note.className = 'mix-note'
    note.textContent = t('Send buses: Rev = plate reverb, Dly = dark 1/8 delay. A limiter protects the 2-bus.')
    main.appendChild(note)
    strip.appendChild(main)
    return strip
  }

  private startMeters(): void {
    cancelAnimationFrame(this.raf)
    let lastDraw = -Infinity
    const step = (): void => {
      const now = performance.now()
      if (!frameDue(now, lastDraw, 100)) {
        this.raf = requestAnimationFrame(step)
        return
      }
      lastDraw = now
      if (this.lufsEl) {
        const l = this.app.song?.masterLufs()
        this.lufsEl.textContent = l == null || l <= -70 ? '−∞' : l.toFixed(1)
      }
      for (const m of this.meters) {
        const peak = m.peak()
        m.hold = Math.max(peak, m.hold * 0.94)
        const g = m.canvas.getContext('2d')
        if (!g) continue
        const h = m.canvas.height
        g.clearRect(0, 0, m.canvas.width, h)
        g.fillStyle = '#2a2a2d'
        g.fillRect(0, 0, m.canvas.width, h)
        const lvl = Math.min(1, m.hold)
        g.fillStyle = lvl > 0.92 ? '#ff4d00' : '#ff6a2b'
        g.fillRect(0, h - lvl * h, m.canvas.width, lvl * h)
      }
      this.raf = requestAnimationFrame(step)
    }
    this.raf = requestAnimationFrame(step)
  }
}

function segBtn(text: string, title: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.dataset.track = 'mixer.control'
  b.type = 'button'
  b.className = 'seg-btn'
  b.textContent = text
  b.title = title
  return b
}

// immutably set one band's gain (quick dials only touch the first three bands)
function setBandGain(bands: EqBand[], i: number, gain: number): EqBand[] {
  return bands.map((b, j) => (j === i ? { ...b, gain } : b))
}

function sectionTag(text: string): HTMLElement {
  const s = document.createElement('span')
  s.className = 'mix-tag'
  s.textContent = text
  return s
}

const db = (v: number): string => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`
const ms = (v: number): string => `${(v * 1000).toFixed(0)}ms`
const x100 = (v: number): string => String(Math.round(v * 100))
