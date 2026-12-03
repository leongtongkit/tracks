import { engineLoadLine } from './engine-load'
import { t } from '../../i18n/i18n'
// A creature clip's panel: CHIMERA's Bestiary (BestiaryPanel.tsx at 9ce7771) in the studio's own look. The four
// creatures, each one's calls and Breathe, what the keys play, the controls in pages of four, and the three drawings
// (the creature, each airway tube unrolled, the last two seconds of sound). Loaded only when a creature clip is opened.

import type { CreatureTelemetry } from '../../vendor/chimera/types'
import type { DawApp } from '../daw-app'
import { creatureCatalog, creaturePreview } from '../voice/renderer'
import type { CreatureInfo } from '../voice/engine'
import { CREATURE_IDS, type CreatureClip, type CreatureId } from '../voice/creature-format'
import type { LiveSinging } from '../voice/live'
import { creatureName } from './creature-names'
import { mountAirway, mountCreatureView, mountSpectrogram, type CreatureViewOptions } from './creature-views'
import './creature-panel.css'

type Param = CreatureInfo['params'][number]

// kept while the panel is rebuilt (every edit redraws the clip tab)
const viewOpts: CreatureViewOptions = { labels: true, pressure: true }
const pageOf = new Map<string, { id: CreatureId; page: number }>()
const lastCall = new Map<string, string>()

const PAGE_SIZE = 4
const putting = new WeakMap<LiveSinging, { id: string; at: number; done: Promise<void> }>()
/** The site's travel for a control: 0 to 1000 from min to max, linear or logarithmic. */
const toValue = (p: Param, step: number): number => {
  const x = Math.min(1, Math.max(0, step / 1000))
  return p.log ? Math.exp(Math.log(p.min) + x * (Math.log(p.max) - Math.log(p.min))) : p.min + x * (p.max - p.min)
}
const toStep = (p: Param, v: number): number =>
  Math.round(1000 * Math.min(1, Math.max(0, p.log ? (Math.log(v) - Math.log(p.min)) / (Math.log(p.max) - Math.log(p.min)) : (v - p.min) / (p.max - p.min))))
/** The site's readout rule (BestiaryPanel.tsx fmt). */
const shown = (p: Param, v: number): string => {
  const digits = p.digits ?? (p.max - p.min <= 2 ? 2 : v < 100 && p.log ? 1 : 0)
  return `${v.toFixed(digits)} ${p.unit ? t(p.unit) : ''}`.trim()
}

// ---- the drawings, kept across rebuilds so the spectrogram does not start over on every edit

interface Stage {
  key: string
  el: HTMLElement
  live: LiveSinging | null
  tele: CreatureTelemetry | null
  fed: boolean
  listeners: Set<() => void>
  refresh(): void
  destroy(): void
}
let stage: Stage | null = null

function catalogCall(def: CreatureInfo | undefined, id: string | null): string {
  const c = def?.calls.find(x => x.id === id)
  return c ? t(c.name) : ''
}

function makeStage(app: DawApp, trackId: string, clipId: string, def: CreatureInfo): Stage {
  const id = def.id as CreatureId
  const el = document.createElement('div')
  el.className = 'creature-stage'
  const slot = (cls: string, title: string): HTMLElement => {
    const box = document.createElement('section')
    box.className = `creature-box ${cls}`
    const h = document.createElement('h3')
    h.className = 'creature-box-title'
    h.textContent = title
    const body = document.createElement('div')
    body.className = 'creature-box-body'
    box.append(h, body)
    el.append(box)
    return body
  }
  const view = mountCreatureView(slot('creature-box-view', t('Creature')), id, () => viewOpts)
  const airway = mountAirway(slot('creature-box-airway', t('Airway: each tube unrolled')), id)
  const s: Stage = {
    key: `${trackId}/${clipId}/${id}`, el, live: null, tele: null, fed: false, listeners: new Set(),
    refresh: () => {}, destroy: () => {},
  }
  let preview: CreatureTelemetry | null = null
  let asked = 0
  const spectro = mountSpectrogram(slot('creature-box-spectrogram', t('Spectrogram: the last 2 seconds')), () => s.live?.fastAnalyser() ?? null)

  const draw = (): void => {
    const live = s.live
    const fed = !!live && live.creatureInfo?.id === id && live.creatureTelemetry?.id === id
    const tele = fed ? live!.creatureTelemetry : preview
    s.fed = fed
    s.tele = tele
    // the site's status rule: the call sounding, "Sustaining" while the gate is open, "At rest", "Not started"
    const status = !fed ? t('Not started') : tele?.call ? catalogCall(def, tele.call) : tele && tele.gate > 0.05 ? t('Sustaining') : t('At rest')
    view.update(tele, fed, status)
    airway.update(tele, fed)
    for (const l of s.listeners) l()
  }
  // the creature at rest with its saved controls: drawn before audio runs and after a control moves
  s.refresh = (): void => {
    const mine = ++asked
    const params = app.clip({ trackId, clipId })?.creature?.params ?? {}
    void creaturePreview(id, params).then(tele => { if (mine === asked) { preview = tele; draw() } }, () => {})
  }
  let offLive: (() => void) | null = null
  s.refresh()
  void app.liveVoiceFor(trackId).then(live => {
    if (!live || stage !== s) return
    s.live = live
    offLive = live.onCreature(draw)
    draw()
  })

  // leave when the panel does: a rebuild re-attaches this element in the same turn, so two quiet checks mean gone
  let away = 0
  const watch = setInterval(() => {
    away = el.isConnected ? 0 : away + 1
    if (away >= 2) s.destroy()
  }, 400)
  s.destroy = (): void => {
    clearInterval(watch)
    offLive?.()
    view.destroy(); airway.destroy(); spectro.destroy()
    asked++
    el.remove()
    if (stage === s) stage = null
  }
  return s
}

/** The panel's parts, after the clip-kind buttons in the clip bar. */
export function buildCreaturePanel(app: DawApp, trackId: string, clipId: string): HTMLElement[] {
  const clip = app.clip({ trackId, clipId })
  if (!clip?.creature) return []
  const root = document.createElement('div')
  root.className = 'creature-body'
  void creatureCatalog().then(
    catalog => { if (root.isConnected) fill(root, app, trackId, clipId, catalog) },
    () => { root.textContent = t('Could not load the creatures. Please try again.') },
  )
  return [root]
}

function button(label: string, track: string, pressed?: boolean): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'seg-btn'
  b.dataset.track = track
  b.textContent = label
  if (pressed !== undefined) { b.setAttribute('aria-pressed', String(pressed)); b.classList.toggle('seg-on', pressed) }
  return b
}

function fill(root: HTMLElement, app: DawApp, trackId: string, clipId: string, catalog: CreatureInfo[]): void {
  const now = (): CreatureClip | undefined => app.clip({ trackId, clipId })?.creature
  const first = now()
  const def = catalog.find(c => c.id === first?.id)
  if (!first || !def) return
  const id = def.id as CreatureId
  const set = (patch: Partial<CreatureClip>, what: string, coalesce = false): void => app.setClipCreature(trackId, clipId, patch, what, coalesce)

  if (stage && stage.key !== `${trackId}/${clipId}/${id}`) stage.destroy()
  const st = stage ??= makeStage(app, trackId, clipId, def)
  const livePromise = app.liveVoiceFor(trackId)
  /** The creature on the live voice (the first action, or another creature clip, puts it there with this clip's controls). */
  const ensure = async (): Promise<LiveSinging | null> => {
    const live = await livePromise
    const c = now()
    if (live && c && live.creatureInfo?.id !== c.id) {
      // the worklet answers a moment later: a drag sends its controls meanwhile, and must not put the creature on again
      let sent = putting.get(live)
      if (!sent || sent.id !== c.id || Date.now() - sent.at > 2000) putting.set(live, sent = { id: c.id, at: Date.now(), done: live.setCreature(c) })
      await sent.done
    }
    return live
  }

  // ---- who: the gallery and the description
  const gallery = document.createElement('div')
  gallery.className = 'creature-gallery'
  gallery.setAttribute('role', 'group')
  gallery.setAttribute('aria-label', t('Creatures'))
  for (const c of catalog.filter(x => (CREATURE_IDS as readonly string[]).includes(x.id))) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'creature-pick'
    b.dataset.track = 'voice.creature_pick'
    b.dataset.creature = c.id
    b.title = t(c.blurb)
    const nm = document.createElement('span')
    nm.className = 'creature-pick-name'
    nm.textContent = creatureName(c.id as CreatureId)
    const latin = document.createElement('span')
    latin.className = 'creature-pick-latin'
    latin.textContent = t(c.latin)
    b.append(nm, latin)
    const on = c.id === id
    b.setAttribute('aria-pressed', String(on))
    b.classList.toggle('creature-pick-on', on)
    b.addEventListener('click', () => {
      if (c.id === id) return
      pageOf.delete(clipId)
      lastCall.delete(clipId)
      set({ id: c.id as CreatureId }, 'creature')
      const next = now()
      // the keys' call and the controls start over with the new creature; the live voice follows
      if (next) void livePromise.then(live => live?.setCreature(next))
    })
    gallery.append(b)
  }
  const about = document.createElement('div')
  about.className = 'creature-about'
  const title = document.createElement('p')
  title.className = 'creature-title'
  const nameEl = document.createElement('strong')
  nameEl.textContent = creatureName(id)
  const latinEl = document.createElement('em')
  latinEl.textContent = ` ${t(def.latin)}`
  title.append(nameEl, latinEl)
  const blurb = document.createElement('p')
  blurb.className = 'creature-blurb'
  blurb.textContent = t(def.blurb)
  about.append(title, blurb)
  if (def.role) {
    const role = document.createElement('p')
    role.className = 'creature-role'
    role.textContent = t(def.role)
    about.append(role)
  }

  // ---- calls and Breathe
  const calls = document.createElement('div')
  calls.className = 'creature-calls'
  calls.setAttribute('role', 'group')
  calls.setAttribute('aria-label', t('Calls'))
  const callButtons = new Map<string, HTMLButtonElement>()
  const sounding = (): string | null => (st.fed ? st.tele?.call ?? null : null)
  for (const c of def.calls) {
    const b = button(t(c.name), 'voice.creature_call')
    b.classList.add('creature-call')
    b.dataset.call = c.id
    b.title = t(c.hint)
    b.setAttribute('aria-label', t(c.name))
    callButtons.set(c.id, b)
    b.addEventListener('click', () => {
      // the one sounding reads Stop: pressing it stops it, as on the site
      if (sounding() === c.id) { void livePromise.then(live => live?.stopCall()); return }
      lastCall.set(clipId, c.id)
      void ensure().then(live => live?.playCall(c.id))
    })
    calls.append(b)
  }
  const breathe = button(t('Breathe'), 'voice.creature_breathe', false)
  breathe.title = t('Keep the breath on and shape the sound with the controls')
  const showBreath = (live: LiveSinging | null): void => {
    const on = !!live?.breathing
    breathe.setAttribute('aria-pressed', String(on)); breathe.classList.toggle('seg-on', on)
  }
  void livePromise.then(showBreath)
  breathe.addEventListener('click', () => {
    void ensure().then(live => live?.breatheCreature(!live.breathing).then(() => showBreath(live)))
  })
  calls.append(breathe)

  // ---- what the keys play
  const keys = document.createElement('label')
  keys.className = 'creature-keys'
  keys.append(`${t('What the keys play')} `)
  const keySelect = document.createElement('select')
  keySelect.dataset.track = 'voice.creature_keys'
  keySelect.setAttribute('aria-label', t('What the keys play'))
  const held = document.createElement('option')
  held.value = ''
  held.textContent = t('Held voice')
  keySelect.append(held)
  for (const c of def.calls) {
    const o = document.createElement('option')
    o.value = c.id
    o.textContent = t(c.name)
    keySelect.append(o)
  }
  const saved = first.call ?? ''
  const unknown = saved !== '' && !def.calls.some(c => c.id === saved)
  if (unknown) {
    const o = document.createElement('option')
    o.value = saved
    o.textContent = `“${saved}”`
    keySelect.append(o)
  }
  keySelect.value = saved
  keySelect.addEventListener('change', () => set({ call: keySelect.value || undefined }, 'keys'))
  keys.append(keySelect)

  // ---- the controls, in pages of four
  const nPages = Math.ceil(def.params.length / PAGE_SIZE)
  const kept = pageOf.get(clipId)
  let page = kept?.id === id ? Math.min(kept.page, nPages - 1) : 0
  const controls = document.createElement('div')
  controls.className = 'creature-controls'
  const tabs = document.createElement('div')
  tabs.className = 'creature-pages'
  tabs.setAttribute('role', 'group')
  tabs.setAttribute('aria-label', t('{name} controls', { name: creatureName(id) }))
  const rows = document.createElement('div')
  rows.className = 'creature-control-row'
  const inputs = new Map<string, { p: Param; input: HTMLInputElement; out: HTMLOutputElement }>()
  const value = (p: Param): number => now()?.params[p.key] ?? p.default

  const commit = (p: Param, v: number): void => {
    const cur = now()
    if (!cur) return
    const params = { ...cur.params }
    if (Math.abs(v - p.default) <= (p.max - p.min) * 1e-6) delete params[p.key]; else params[p.key] = v
    set({ params }, 'control', true)
    st.refresh()
    // the panel redraws on a save: the control keeps its focus
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`.creature-panel [data-control="${p.key}"]`)?.focus({ preventScroll: true }))
  }
  const move = (p: Param, v: number): void => {
    void ensure().then(live => live?.creatureParams({ [p.key]: v }))
    st.refresh()
  }
  const control = (p: Param): HTMLElement => {
    const label = document.createElement('label')
    label.className = 'creature-control'
    const name = document.createElement('span')
    name.textContent = t(p.label)
    const input = document.createElement('input')
    input.type = 'range'; input.min = '0'; input.max = '1000'; input.step = '1'
    input.dataset.track = 'voice.creature_control'
    input.dataset.control = p.key
    input.title = t('{label}: double-click or press Home to reset', { label: t(p.label) })
    const out = document.createElement('output')
    const v0 = value(p)
    input.value = String(toStep(p, v0))
    out.textContent = shown(p, v0)
    input.setAttribute('aria-valuetext', out.textContent)
    input.addEventListener('input', () => {
      const v = toValue(p, Number(input.value))
      out.textContent = shown(p, v)
      input.setAttribute('aria-valuetext', out.textContent)
      move(p, v)
    })
    input.addEventListener('change', () => commit(p, toValue(p, Number(input.value))))
    const reset = (): void => {
      input.value = String(toStep(p, p.default))
      out.textContent = shown(p, p.default)
      move(p, p.default)
      commit(p, p.default)
    }
    input.addEventListener('dblclick', reset)
    input.addEventListener('keydown', e => {
      if (e.key !== 'Home' || e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault(); e.stopPropagation()
      reset()
    })
    inputs.set(p.key, { p, input, out })
    label.append(name, input, out)
    return label
  }
  const showPage = (): void => {
    inputs.clear()
    tabs.querySelectorAll<HTMLButtonElement>('button').forEach((b, i) => { b.setAttribute('aria-pressed', String(i === page)); b.classList.toggle('seg-on', i === page) })
    rows.setAttribute('aria-label', t('Page {n}', { n: page + 1 }))
    rows.replaceChildren(...def.params.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE).map(control))
  }
  for (let i = 0; i < nPages; i++) {
    const b = button(String(i + 1), 'voice.creature_page')
    b.dataset.page = String(i + 1)
    b.setAttribute('aria-label', t('Page {n}', { n: i + 1 }))
    b.addEventListener('click', () => { page = i; pageOf.set(clipId, { id, page }); showPage() })
    tabs.append(b)
  }
  showPage()
  controls.append(tabs, rows)

  // ---- view settings
  const view = document.createElement('div')
  view.className = 'creature-view-toggles'
  const toggle = (label: string, track: string, key: keyof CreatureViewOptions, title: string): HTMLButtonElement => {
    const b = button(label, track, viewOpts[key])
    b.title = title
    b.addEventListener('click', () => {
      viewOpts[key] = !viewOpts[key]
      b.setAttribute('aria-pressed', String(viewOpts[key])); b.classList.toggle('seg-on', viewOpts[key])
    })
    return b
  }
  view.append(
    toggle(t('Labels'), 'voice.creature_labels', 'labels', t('Name the airway tubes and the sound sources in the drawing')),
    toggle(t('Sound pressure'), 'voice.creature_pressure', 'pressure', t('Light the airways by how loud the sound is inside them')),
  )

  // ---- the readouts, the status, and what to say when something is wrong
  const readouts = document.createElement('p')
  readouts.className = 'creature-readouts'
  readouts.setAttribute('aria-hidden', 'true')
  const note = document.createElement('p')
  note.className = 'creature-note'
  note.setAttribute('role', 'status')

  const onTick = (): void => {
    const live = st.live
    const tele = st.fed ? st.tele : null
    const calling = !!tele?.call
    // the first four controls, as the drawing's readouts
    readouts.textContent = def.params.slice(0, PAGE_SIZE).map(p => `${t(p.label)} ${shown(p, tele?.params[p.key] ?? value(p))}`).join('   ')
    // while a call plays, the controls follow what it does; afterwards they return to yours
    for (const [key, c] of inputs) {
      if (c.input === document.activeElement && !calling) continue
      const v = calling ? tele!.params[key] ?? value(c.p) : value(c.p)
      c.input.value = String(toStep(c.p, v))
      c.out.textContent = shown(c.p, v)
    }
    const sound = sounding()
    for (const [cid, b] of callButtons) {
      const playing = sound === cid
      b.textContent = playing ? t('Stop') : t(def.calls.find(c => c.id === cid)!.name)
      b.setAttribute('aria-label', playing ? t('Stop {name}', { name: t(def.calls.find(c => c.id === cid)!.name) }) : t(def.calls.find(c => c.id === cid)!.name))
      b.setAttribute('aria-pressed', String(playing)); b.classList.toggle('seg-on', playing)
      b.classList.toggle('creature-call-last', !playing && lastCall.get(clipId) === cid)
    }
    showBreath(live)
    // never silence without a message
    const callSaved = now()?.call
    note.textContent = live?.creatureError
      ? t('The creature could not play: {message}', { message: live.creatureError })
      : callSaved && !def.calls.some(c => c.id === callSaved)
        ? t('“{call}” is not one of the {name}’s calls. Its notes play the held voice.', { call: callSaved, name: creatureName(id) })
        : ''
    note.classList.toggle('creature-note-bad', note.textContent !== '')
  }
  st.listeners.add(onTick)
  const guard = setInterval(() => { if (!root.isConnected) { clearInterval(guard); st.listeners.delete(onTick) } }, 500)
  onTick()

  const left = document.createElement('div')
  left.className = 'creature-left'
  left.append(gallery, about, calls, keys, controls, view)
  const main = document.createElement('div')
  main.className = 'creature-main'
  const right = document.createElement('div')
  right.className = 'creature-right'
  right.append(st.el, readouts)
  main.append(left, right)
  root.replaceChildren(main, note, engineLoadLine())
}
