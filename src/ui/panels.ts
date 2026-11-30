import { t } from '../i18n/i18n'
// Full instrument surface: oscillators, filter, envelopes, voice/FM, LFOs, FX rack.

import { CONTINUOUS, type ContinuousParam } from '../params/registry'
import type { Store } from '../state/store'
import { knobRow, panel, panelHeadExtra, power, segmented } from './controls'
import { Knob, type KnobAccent, type KnobSize } from './knob'

const byPath = new Map<string, ContinuousParam>(CONTINUOUS.map(p => [p.path, p]))

function knob(
  store: Store,
  path: string,
  opts: { size?: KnobSize; accent?: KnobAccent; label?: string } = {},
): HTMLElement {
  const param = byPath.get(path)
  if (!param) throw new Error(`unknown param ${path}`)
  return new Knob(param, store, opts).el
}

const WAVE_LABELS = { saw: t('saw'), square: t('sqr'), sine: t('sin'), triangle: t('tri'), noise: t('nse'), sawtooth: t('saw') }

function oscPanel(store: Store, i: number): HTMLElement {
  const uni = segmented(store, `osc.${i}.unison.count`, [1, 3, 5, 7])
  uni.setAttribute('aria-label', t('Oscillator {n} unison voices', { n: i + 1 }))
  const el = panel(
    t('OSC {n}', { n: i + 1 }),
    'coral',
    segmented(store, `osc.${i}.wave`, ['saw', 'square', 'sine', 'triangle', 'noise'], WAVE_LABELS),
    knobRow(
      knob(store, `osc.${i}.level`, { size: 'lg', label: t('Level') }),
      knob(store, `osc.${i}.octave`, { size: 'sm', label: t('Oct') }),
      knob(store, `osc.${i}.semi`, { size: 'sm', label: t('Semi') }),
      knob(store, `osc.${i}.fine`, { size: 'sm', label: t('Fine') }),
    ),
    uni,
    knobRow(
      knob(store, `osc.${i}.unison.detune`, { size: 'sm', label: t('Detune') }),
      knob(store, `osc.${i}.unison.spread`, { size: 'sm', label: t('Spread') }),
    ),
  )
  panelHeadExtra(el, power(store, `osc.${i}.enabled`, t('Oscillator {n} on', { n: i + 1 })))
  return el
}

function filterPanel(store: Store): HTMLElement {
  return panel(
    t('Filter'),
    'coral',
    segmented(store, 'filter.type', ['lowpass', 'highpass', 'bandpass'], {
      lowpass: t('LP'),
      highpass: t('HP'),
      bandpass: t('BP'),
    }),
    knobRow(
      knob(store, 'filter.cutoff', { size: 'lg', label: t('Cutoff') }),
      knob(store, 'filter.resonance', { label: t('Reso') }),
      knob(store, 'filter.envAmount', { label: t('Env') }),
      knob(store, 'filter.keyTrack', { size: 'sm', label: t('Track') }),
    ),
  )
}

function envPanel(store: Store, kind: 'amp' | 'filter'): HTMLElement {
  return panel(
    kind === 'amp' ? t('Amp Env') : t('Filter Env'),
    'coral',
    knobRow(
      knob(store, `env.${kind}.a`, { size: 'sm', label: t('Atk') }),
      knob(store, `env.${kind}.d`, { size: 'sm', label: t('Dec') }),
      knob(store, `env.${kind}.s`, { size: 'sm', label: t('Sus') }),
      knob(store, `env.${kind}.r`, { size: 'sm', label: t('Rel') }),
    ),
  )
}

function voicePanel(store: Store): HTMLElement {
  const el = panel(
    t('Voice + FM'),
    'teal',
    segmented(store, 'voice.mode', ['poly', 'mono', 'legato'], { poly: t('poly'), mono: t('mono'), legato: t('legato') }),
    knobRow(
      knob(store, 'voice.glide', { accent: 'teal', size: 'sm', label: t('Glide') }),
      knob(store, 'fm.ratio', { accent: 'teal', size: 'sm', label: t('FM Rat') }),
      knob(store, 'fm.depth', { accent: 'teal', size: 'sm', label: t('FM Dep') }),
    ),
  )
  panelHeadExtra(el, power(store, 'fm.enabled', t('FM on')))
  return el
}

function lfoPanel(store: Store, i: number): HTMLElement {
  return panel(
    t('LFO {n}', { n: i + 1 }),
    'teal',
    segmented(store, `lfo.${i}.wave`, ['sine', 'triangle', 'square', 'sawtooth'], WAVE_LABELS),
    knobRow(
      knob(store, `lfo.${i}.rate`, { accent: 'teal', label: t('Rate') }),
      knob(store, `lfo.${i}.targets.pitch`, { accent: 'teal', size: 'sm', label: t('Pitch') }),
      knob(store, `lfo.${i}.targets.filter`, { accent: 'teal', size: 'sm', label: t('Filter') }),
      knob(store, `lfo.${i}.targets.amp`, { accent: 'teal', size: 'sm', label: t('Amp') }),
    ),
  )
}

const FX_DEFS: { id: string; name: string; knobs: [string, string][] }[] = [
  { id: 'distortion', name: t('Drive'), knobs: [['drive', t('Drive')], ['tone', t('Tone')], ['mix', t('Mix')]] },
  { id: 'bitcrusher', name: t('Crush'), knobs: [['bits', t('Bits')], ['downsample', t('Rate')], ['mix', t('Mix')]] },
  { id: 'chorus', name: t('Chorus'), knobs: [['rate', t('Rate')], ['depth', t('Depth')], ['mix', t('Mix')]] },
  { id: 'phaser', name: t('Phaser'), knobs: [['rate', t('Rate')], ['depth', t('Depth')], ['mix', t('Mix')]] },
  { id: 'delay', name: t('Delay'), knobs: [['time', t('Time')], ['feedback', t('Fdbk')], ['mix', t('Mix')]] },
  { id: 'reverb', name: t('Reverb'), knobs: [['size', t('Size')], ['decay', t('Decay')], ['mix', t('Mix')]] },
]

// Store-driven FX rack; the DAW also mounts this standalone on non-synth tracks.
export function fxRack(store: Store): HTMLElement {
  const rack = document.createElement('section')
  rack.className = 'fx-rack'
  for (const def of FX_DEFS) {
    const mod = document.createElement('div')
    mod.className = 'fx-mod'
    const head = document.createElement('div')
    head.className = 'fx-mod-head'
    const name = document.createElement('h3')
    name.textContent = def.name
    head.appendChild(name)
    head.appendChild(power(store, `fx.${def.id}.on`, t('{name} on', { name: def.name })))
    mod.appendChild(head)
    mod.appendChild(
      knobRow(
        ...def.knobs.map(([key, label]) =>
          knob(store, `fx.${def.id}.${key}`, { accent: 'amber', size: 'sm', label }),
        ),
      ),
    )
    rack.appendChild(mod)
  }
  return rack
}

// Embeddable instrument editor: the full synth surface (modules + FX rack)
// bound to any store — used by the DAW per track.
export function buildInstrumentEditor(store: Store): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'instrument-editor'
  const grid = document.createElement('div')
  grid.className = 'module-grid'
  grid.appendChild(oscPanel(store, 0))
  grid.appendChild(oscPanel(store, 1))
  grid.appendChild(oscPanel(store, 2))
  grid.appendChild(filterPanel(store))
  grid.appendChild(envPanel(store, 'amp'))
  grid.appendChild(envPanel(store, 'filter'))
  grid.appendChild(voicePanel(store))
  grid.appendChild(lfoPanel(store, 0))
  grid.appendChild(lfoPanel(store, 1))
  wrap.appendChild(grid)
  wrap.appendChild(fxRack(store))
  return wrap
}

export interface AppCallbacks {
  octaveDown(): void
  octaveUp(): void
}

export interface AppRefs {
  octaveReadout: HTMLElement
  pianoSlot: HTMLElement
  presetSlot: HTMLElement
  seqSlot: HTMLElement
}

export function buildApp(root: HTMLElement, store: Store, cb: AppCallbacks): AppRefs {
  const device = document.createElement('div')
  device.className = 'device'

  // brand strip
  const brandRow = document.createElement('div')
  brandRow.className = 'brand-row'
  const brand = document.createElement('span')
  brand.className = 'brand'
  brand.innerHTML = 'SYN<b>TH</b>' // i18n: none (brand name)
  const presetSlot = document.createElement('div')
  presetSlot.className = 'preset-slot'
  const masterKnob = knob(store, 'master.gain', { size: 'sm', accent: 'ink', label: t('Vol') })
  masterKnob.classList.add('master-knob')
  brandRow.appendChild(brand)
  brandRow.appendChild(presetSlot)
  brandRow.appendChild(masterKnob)
  device.appendChild(brandRow)

  // module grid
  const grid = document.createElement('div')
  grid.className = 'module-grid'
  grid.appendChild(oscPanel(store, 0))
  grid.appendChild(oscPanel(store, 1))
  grid.appendChild(oscPanel(store, 2))
  grid.appendChild(filterPanel(store))
  grid.appendChild(envPanel(store, 'amp'))
  grid.appendChild(envPanel(store, 'filter'))
  grid.appendChild(voicePanel(store))
  grid.appendChild(lfoPanel(store, 0))
  grid.appendChild(lfoPanel(store, 1))
  device.appendChild(grid)

  device.appendChild(fxRack(store))

  const seqSlot = document.createElement('div')
  seqSlot.className = 'seq-slot'
  device.appendChild(seqSlot)

  // piano row with octave controls
  const pianoRow = document.createElement('div')
  pianoRow.className = 'piano-row'
  const octCtl = document.createElement('div')
  octCtl.className = 'oct-ctl'
  const down = document.createElement('button')
  down.dataset.track = 'instrument.octave_down'
  down.type = 'button'
  down.className = 'seg-btn'
  down.textContent = t('Oct -')
  down.title = t('Octave down (Arrow Down)')
  down.addEventListener('click', cb.octaveDown)
  const up = document.createElement('button')
  up.dataset.track = 'instrument.octave_up'
  up.type = 'button'
  up.className = 'seg-btn'
  up.textContent = t('Oct +')
  up.title = t('Octave up (Arrow Up)')
  up.addEventListener('click', cb.octaveUp)
  const octaveReadout = document.createElement('span')
  octaveReadout.className = 'oct-readout'
  octaveReadout.textContent = 'C4'
  octCtl.appendChild(down)
  octCtl.appendChild(octaveReadout)
  octCtl.appendChild(up)
  const pianoSlot = document.createElement('div')
  pianoSlot.className = 'piano-slot'
  pianoRow.appendChild(octCtl)
  pianoRow.appendChild(pianoSlot)
  device.appendChild(pianoRow)

  root.appendChild(device)
  return { octaveReadout, pianoSlot, presetSlot, seqSlot }
}
