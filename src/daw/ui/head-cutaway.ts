import { t } from '../../i18n/i18n'
import type { DawApp } from '../daw-app'
import { TempoMap, type VoicePatch } from '../project'
import { tipPlaced, type PlayControls } from '../voice/controls'
import { bodyMix } from '../voice/plan'
import { formantsOf, headOf, voiceFrameAt, vowelCatalog } from '../voice/renderer'
import { voiceState } from '../voice/voice-state'
import { nearestVowel, vowelPoints } from '../voice/vowel-space'
import { createDiagnostics, telemetryArtic, type ClipReplay } from './head-diagnostics'
import type { LiveTelemetry } from '../voice/live'
import { HEAD, buildProfile, dragArtic, faceHandles, headModel, type Artic, type Handle, type HandleId, type Vec } from './head-geometry'

const NS = 'http://www.w3.org/2000/svg'
const area = (value: number, digits: number): string => `${value.toFixed(digits)} cm²`
const width = HEAD.x1 - HEAD.x0, height = HEAD.y1 - HEAD.y0
let selectedHandle: HandleId | null = null
export function screenToBody(x: number, y: number, r: { left: number; top: number; width: number; height: number }): Vec {
  return { x: HEAD.x0 + (x - r.left) / r.width * width, y: HEAD.y1 - (y - r.top) / r.height * height }
}
export function pickHandle(handles: Handle[], p: Vec, pxPerCm: number): HandleId | null {
  let best: HandleId | null = null, distance = 22 / pxPerCm
  for (const h of handles) { const d = Math.hypot(h.pos.x - p.x, h.pos.y - p.y); if (d < distance) { distance = d; best = h.id } }
  return best
}
export function mergeArtic(play: PlayControls | undefined, patch: Partial<Artic>): PlayControls {
  return { ...play, artic: { ...play?.artic, ...patch } }
}
export function freeTip(play: PlayControls | undefined): PlayControls {
  const artic = { ...play?.artic }; delete artic.ttX; delete artic.ttY
  return { ...play, artic }
}

export function buildHeadCutaway(app: DawApp, trackId: string): HTMLElement {
  const root = document.createElement('div'); root.className = 'head-cutaway'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `${HEAD.x0} ${-HEAD.y1} ${width} ${height}`)
  svg.setAttribute('class', 'head-cutaway-pad'); svg.setAttribute('role', 'application'); svg.setAttribute('tabindex', '0')
  svg.setAttribute('aria-label', t('Head cutaway: drag the tongue, tongue tip, jaw, lips, soft palate or larynx'))
  svg.dataset.track = 'voice.head'; svg.style.aspectRatio = `${width} / ${height}`; svg.style.touchAction = 'none'
  const paths = document.createElementNS(NS, 'g'), dots = document.createElementNS(NS, 'g'); svg.append(paths, dots)
  const readouts = document.createElement('div'); readouts.className = 'head-readouts'
  const labels = [t('Tongue'), t('Jaw'), t('Lips'), t('Soft palate'), t('Tract'), t('Mouth'), 'F0', t('Lungs')]
  const ids = ['tongue', 'jaw', 'lips', 'velum', 'tract', 'mouth', 'f0', 'lungs'] as const
  const values = ids.map((id, i) => { const item = document.createElement('div'), label = document.createElement('span'), value = document.createElement('strong'); label.textContent = labels[i]; value.dataset.readout = id; value.textContent = '–'; item.append(label, value); readouts.append(item); return value })
  const hint = document.createElement('p'); hint.className = 'head-hint'
  hint.textContent = t('Drag a handle: the tongue, its tip, the jaw, the lips, the soft palate or the larynx. Hold a Play key or press Breathe to hear it. Shift-drag the lips to widen them; double-click the tip to let it follow the tongue.')
  const main = document.createElement('div'); main.className = 'head-main'
  const pad = document.createElement('div'); pad.className = 'head-pad-wrap'; pad.append(svg)
  main.append(pad, readouts); root.append(main, hint)
  const initial = app.track(trackId)?.voice
  if (!initial) return root
  const mix = bodyMix(initial)
  let voice: VoicePatch = initial, artic = voiceState({ ...mix, ...voice }).artic
  let handles: Handle[] = [], model: ReturnType<typeof headModel> | null = null
  let selected: HandleId | null = selectedHandle, hover: HandleId | null = null, asked = 0
  let drawnArtic = { ...artic }
  let drag: { id: HandleId; start: Vec; a0: Artic } | null = null, held: PlayControls | null = null
  let vowels: ReturnType<typeof vowelPoints> = []
  const names: Record<HandleId, string> = { tongue: t('Tongue body'), tip: t('Tongue tip'), jaw: t('Jaw'), lips: t('Lips'), velum: t('Soft palate'), larynx: t('Larynx') }
  const sizes: Record<HandleId, number> = { tongue: 8, tip: 5, jaw: 7, lips: 7, velum: 6, larynx: 5 }
  const circles = new Map<HandleId, SVGCircleElement>()
  const order = ['tongue', 'tip', 'jaw', 'lips', 'velum', 'larynx'] as const
  for (const id of order) {
    const c = document.createElementNS(NS, 'circle'); c.dataset.handle = id; c.setAttribute('class', `head-handle head-handle-${id}`)
    const title = document.createElementNS(NS, 'title'); title.textContent = names[id]; c.append(title); dots.append(c); circles.set(id, c)
  }
  const highlight = (): void => { for (const [id, c] of circles) c.classList.toggle('head-active', id === (drag?.id ?? hover ?? selected)) }
  const updateHandles = (): void => {
    const scale = svg.getBoundingClientRect().width / width
    for (const h of handles) { const c = circles.get(h.id)!; c.setAttribute('cx', String(h.pos.x)); c.setAttribute('cy', String(-h.pos.y)); c.setAttribute('r', String(sizes[h.id] / (scale || 1))) }
    highlight()
  }
  let latest: LiveTelemetry | null = null, pending = false, wanted = '', drawn = ''
  // while the song plays, the clip under the playhead gives the readings its render saved, as a live key gives its own
  let tap: { channel: object; analyser: AnalyserNode; close(): void } | null = null, shown: { frame: object; m: LiveTelemetry } | null = null
  const replay: ClipReplay = {
    read() {
      const channel = app.transport.playing ? app.song?.channel(trackId) : undefined
      if (!channel) { replay.close(); return null }
      const map = new TempoMap(app.project.bpm, app.project.tempoMap), at = voiceFrameAt(trackId, map.secAtBeat(app.transport.positionBeat()), map)
      if (!at) return null
      if (tap?.channel !== channel) { tap?.close(); tap = { channel, ...channel.tap() } }
      if (shown?.frame !== at.frame) shown = { frame: at.frame, m: { t: { ...at.frame, active: [] }, nPh: at.track.nPh, nOr: at.track.nOr, female: at.track.body.female, child: at.track.body.child } }
      return { m: shown.m, analyser: tap.analyser }
    },
    close() { tap?.close(); tap = null; shown = null },
  }
  const diagnostics = createDiagnostics(root, pad, mix, m => {
    latest = m; values[6].textContent = m ? `${m.t.f0.toFixed(1)} Hz` : '–'; values[7].textContent = m ? `${m.t.pLung.toFixed(1)} cmH₂O` : '–'; render() // i18n: none (physical units)
  }, replay)
  main.append(diagnostics.panels, diagnostics.toggles)
  void app.liveVoiceFor(trackId).then(diagnostics.setLive).catch(() => {})
  const render = (): void => {
    const current = latest ? telemetryArtic(latest) : { ...artic }, placed = latest ? true : tipPlaced(voice.play)
    const key = JSON.stringify([current, placed]); wanted = key
    if (pending || key === drawn) return
    pending = true
    const n = ++asked
    void Promise.all([headOf(mix.female, mix.child, current, placed), formantsOf(mix.female, mix.child, current)]).then(([result, fm]) => {
      if (n !== asked || key !== wanted || !svg.isConnected) return
      drawn = key; diagnostics.setHead(result)
      model = headModel(result.body)
      const a = result.artic, f = result.frame, p = buildProfile(model, f, a)
      drawnArtic = { ...a }
      const lines: { points: Vec[]; kind: string }[] = []
      const add = (kind: string, ...groups: Vec[][]): void => { for (const points of groups) lines.push({ kind, points }) }
      add('skin', p.skinLower, p.skinUpper); add('deep', p.skull, p.brain, p.sulcus, p.eye, ...p.vertebrae, p.nasal, ...p.turbinates, p.palOral, p.palNasal)
      add('bone', p.jawLower, p.jawUpper, p.hyoid, p.thyroid, ...p.trachea, ...p.rings, p.outerWall, p.glottisWall)
      add('moving', f.tongue, f.velum, f.upperLip, f.lowerLip, f.upperTeeth, p.lowerTeeth, f.epiglottis, ...p.folds)
      while (paths.children.length < lines.length) paths.append(document.createElementNS(NS, 'path'))
      while (paths.children.length > lines.length) paths.lastElementChild?.remove()
      lines.forEach((line, i) => { const el = paths.children[i]; el.setAttribute('class', `head-${line.kind}`); el.setAttribute('d', line.points.map((pt, j) => `${j ? 'L' : 'M'}${pt.x},${-pt.y}`).join(' ')) })
      handles = faceHandles(model, f, a); updateHandles()
      values[0].textContent = fm.length >= 2 && vowels.length ? nearestVowel(vowels, fm[0], fm[1]) : '–'
      values[1].textContent = `${a.jaw.toFixed(1)} cm`; values[2].textContent = `${a.lipAp.toFixed(1)} cm`
      values[3].textContent = f.velumPort > 0.02 ? area(f.velumPort, 2) : t('Shut')
      values[4].textContent = `${f.length.toFixed(1)} cm`; values[5].textContent = area(f.lipArea, 1)
    }).catch(() => {}).finally(() => { pending = false })
  }
  void vowelCatalog().then(c => { vowels = vowelPoints(c, mix); drawn = '' }).catch(() => {})
  const point = (e: MouseEvent): Vec => screenToBody(e.clientX, e.clientY, svg.getBoundingClientRect())
  const pick = (e: MouseEvent): HandleId | null => pickHandle(handles, point(e), svg.getBoundingClientRect().width / width)
  const apply = (id: HandleId, start: Vec, end: Vec, a0: Artic, shift: boolean): PlayControls | null => {
    if (!model) return null
    const patch = dragArtic(id, start, end, a0, shift, model.tract)
    const play = mergeArtic(voice.play, patch); voice = { ...voice, play }; artic = { ...artic, ...patch }; return play
  }
  svg.addEventListener('pointerdown', e => { const id = pick(e); if (!id) return; drag = { id, start: point(e), a0: { ...drawnArtic } }; selected = selectedHandle = id; svg.setPointerCapture(e.pointerId); highlight(); e.preventDefault() })
  svg.addEventListener('pointermove', e => {
    if (!drag) { hover = pick(e); highlight(); return }
    held = apply(drag.id, drag.start, point(e), drag.a0, e.shiftKey)
    if (held) app.previewVoice(trackId, { ...voice, play: held })
  })
  const finish = (e: PointerEvent): void => { if (!drag) return; if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId); drag = null; if (held) app.setVoice(trackId, { play: held }); held = null; highlight() }
  svg.addEventListener('pointerup', finish); svg.addEventListener('pointercancel', finish)
  svg.addEventListener('pointerleave', () => { hover = null; highlight() })
  svg.addEventListener('dblclick', e => { if (pick(e) !== 'tip') return; const play = freeTip(voice.play); voice = { ...voice, play }; artic = voiceState({ ...mix, ...voice }).artic; app.setVoice(trackId, { play }) })
  svg.addEventListener('keydown', e => {
    if (/^[1-6]$/.test(e.key)) { selected = selectedHandle = order[Number(e.key) - 1]; hover = null; highlight(); e.preventDefault(); return }
    const delta = e.key === 'ArrowLeft' ? { x: -0.1, y: 0 } : e.key === 'ArrowRight' ? { x: 0.1, y: 0 } : e.key === 'ArrowUp' ? { x: 0, y: 0.1 } : e.key === 'ArrowDown' ? { x: 0, y: -0.1 } : null
    const h = handles.find(h => h.id === selected); if (!delta || !h) return
    e.preventDefault(); const play = apply(h.id, h.pos, { x: h.pos.x + delta.x, y: h.pos.y + delta.y }, drawnArtic, e.shiftKey)
    if (play) { app.setVoice(trackId, { play }); requestAnimationFrame(() => document.querySelector<SVGElement>('[data-track="voice.head"]')?.focus({ preventScroll: true })) }
  })
  if (typeof ResizeObserver !== 'undefined') { const observer = new ResizeObserver(() => { if (!svg.isConnected) observer.disconnect(); else updateHandles() }); observer.observe(svg) }
  return root
}
