// The bestiary's three drawings of a creature, in Tracks' own colours: the cross-section (outline, airways lit by
// sound pressure, sound sources), each airway tube unrolled into a lane, and the two-second spectrogram. The numbers
// are the engine site's; only the look is Tracks'. Loaded by import() from the creature panel only.
import { t } from '../../i18n/i18n'
import { CREATURE_VISUALS, type CreatureVisual } from '../../vendor/chimera/creature-visuals'
import type { CreatureTelemetry } from '../../vendor/chimera/types'
import { frameDue } from '../light-mode'
import type { CreatureId } from '../voice/creature-format'

export interface CreatureViewOptions { labels: boolean; pressure: boolean }
export interface MountedView { update(tele: CreatureTelemetry | null, live: boolean, status: string): void; destroy(): void }

type P = [number, number]
type Tube = CreatureVisual['tubes'][number]

/** Sound pressure RMS (dyn/cm²) to 0..1 on a log scale: 40 is nothing, 4000 is full. */
export function pressureLevel(rms: number): number {
  if (!(rms > 0)) return 0
  const lo = Math.log10(40), hi = Math.log10(4000)
  return Math.max(0, Math.min(1, (Math.log10(rms) - lo) / (hi - lo)))
}
const lit = (rms: number): number => Math.pow(pressureLevel(rms * 0.6), 0.85)

const SPEC_POINTS = 96, F_MIN = 60, F_MAX = 12000, DB_LO = -100, DB_HI = -30
/** 96 log-spaced bands from 60 Hz to 12 kHz, each the loudest of its bins (dB), as a level 0..1. */
export function spectrumBands(db: Float32Array, sampleRate: number, fftSize: number): Float32Array {
  const out = new Float32Array(SPEC_POINTS), n = db.length, binHz = sampleRate / fftSize
  for (let i = 0; i < SPEC_POINTS; i++) {
    const f0 = F_MIN * Math.pow(F_MAX / F_MIN, i / SPEC_POINTS), f1 = F_MIN * Math.pow(F_MAX / F_MIN, (i + 1) / SPEC_POINTS)
    let top = -Infinity
    for (let k = Math.max(1, Math.floor(f0 / binHz)); k <= Math.min(n - 1, Math.ceil(f1 / binHz)); k++) top = Math.max(top, db[k])
    out[i] = Math.max(0, Math.min(1, (top - DB_LO) / (DB_HI - DB_LO)))
  }
  return out
}

/** The lanes of "each tube unrolled": every tube of the creature, in drawing order. */
export function airwayLanes(id: CreatureId): { tube: string; label: string }[] {
  return (CREATURE_VISUALS[id]?.tubes ?? []).map(x => ({ tube: x.tube, label: name(x.label ?? x.tube) }))
}

/** The drawing labels, as literals so they can be found and translated. */
function name(label: string): string {
  switch (label) {
    case 'Beak': return t('Beak')
    case 'Larynx': return t('Larynx')
    case 'Left bronchus': return t('Left bronchus')
    case 'Left voice': return t('Left voice')
    case 'Mouth': return t('Mouth')
    case 'Nostrils': return t('Nostrils')
    case 'Pharynx': return t('Pharynx')
    case 'Right bronchus': return t('Right bronchus')
    case 'Right voice': return t('Right voice')
    case 'Trachea': return t('Trachea')
    case 'Trunk valve': return t('Trunk valve')
    case 'Trunk': return t('Trunk')
    case 'Vocal folds': return t('Vocal folds')
    default: return t(label)
  }
}

/** Catmull-Rom through the points; closed shapes wrap around. */
function smooth(pts: P[], per: number, closed: boolean): P[] {
  const n = pts.length
  if (n < 3) return pts.slice()
  const at = (i: number): P => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))])
  const out: P[] = []
  const segs = closed ? n : n - 1
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2)
    for (let k = 0; k < per; k++) {
      const u = k / per, u2 = u * u, u3 = u2 * u
      const f = (a: number, b: number, c: number, d: number): number => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3)
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])])
    }
  }
  if (!closed) out.push(pts[n - 1])
  return out
}

interface TubeGeom { tube: string; label?: string; inView: boolean; pts: P[]; cum: number[]; length: number }
interface Geom { silhouette: P[]; parts: { shade: number; pts: P[] }[]; tubes: TubeGeom[] }
const geoms = new Map<string, Geom>()
function geometry(id: string, v: CreatureVisual): Geom {
  let g = geoms.get(id)
  if (g) return g
  g = {
    silhouette: smooth(v.silhouette, 8, true),
    parts: (v.parts ?? []).map(p => ({ shade: p.shade, pts: smooth(p.pts, 6, true) })),
    tubes: v.tubes.map((x: Tube) => {
      const pts = smooth(x.path, 6, false), cum = [0]
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
      return { tube: x.tube, label: x.label, inView: x.inView !== false, pts, cum, length: cum[cum.length - 1] }
    }),
  }
  geoms.set(id, g)
  return g
}
function pointAt(g: TubeGeom, s: number): P {
  let i = 1
  while (i < g.cum.length - 1 && g.cum[i] < s) i++
  const u = Math.max(0, Math.min(1, (s - g.cum[i - 1]) / Math.max(1e-9, g.cum[i] - g.cum[i - 1])))
  return [g.pts[i - 1][0] + (g.pts[i][0] - g.pts[i - 1][0]) * u, g.pts[i - 1][1] + (g.pts[i][1] - g.pts[i - 1][1]) * u]
}

interface Palette { edge: string; ink: string; soft: string; accent: string; bg: string; font: string }
function palette(el: HTMLElement): Palette {
  const s = getComputedStyle(el), v = (n: string, d: string): string => s.getPropertyValue(n).trim() || d
  return { edge: v('--edge', '#c4c3ba'), ink: v('--ink', '#1d1d1b'), soft: v('--ink-soft', '#6e6d66'), accent: v('--accent', '#ff4d00'), bg: v('--panel-grey', '#eae9e4'), font: s.fontFamily || 'sans-serif' }
}
/** Size the canvas for the screen's pixel density and return a context in CSS pixels, or null while it has no size. */
function surface(canvas: HTMLCanvasElement): { c: CanvasRenderingContext2D; w: number; h: number } | null {
  const r = canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1
  if (!r.width || !r.height) return null
  const pw = Math.round(r.width * d), ph = Math.round(r.height * d)
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph }
  const c = canvas.getContext('2d')
  if (!c) return null
  c.setTransform(d, 0, 0, d, 0, 0)
  c.clearRect(0, 0, r.width, r.height)
  c.lineJoin = 'round'; c.lineCap = 'round'
  return { c, w: r.width, h: r.height }
}
function path(c: CanvasRenderingContext2D, pts: [number, number][], close = false): void {
  c.beginPath()
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
  if (close) c.closePath()
}
function seg(c: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke()
}
/** One lit stroke: the edge colour, then the accent over it as the level rises (Tracks' pressure ramp). */
function heatStroke(c: CanvasRenderingContext2D, pal: Palette, live: boolean, lvl: number, stroke: () => void): void {
  c.lineWidth = 1.2
  if (!live) { c.strokeStyle = pal.soft; c.globalAlpha = 0.6; stroke(); c.globalAlpha = 1; return }
  c.strokeStyle = pal.edge; c.globalAlpha = 0.35 + 0.65 * lvl; stroke()
  c.strokeStyle = pal.accent; c.globalAlpha = (0.35 + 0.65 * lvl) * lvl; stroke()
  c.globalAlpha = 1
}

/** Run `draw` about every frame while the canvas is in the page. A panel rebuild takes it out for a frame or two and puts
 *  it back, so being away pauses the drawing rather than ending it; the owner's destroy() ends it, and a canvas that never
 *  arrives or stays away for about five seconds of frames stops by itself. */
function loop(canvas: HTMLElement, interval: number, draw: (now: number, dt: number) => void): () => void {
  let raf = 0, stopped = false, away = 0, last = -Infinity
  const tick = (now: number): void => {
    if (stopped) return
    if (!canvas.isConnected) { if (++away > 300) return }
    else {
      away = 0
      if (frameDue(now, last, interval)) {
        const dt = last === -Infinity ? 0 : Math.min(0.25, (now - last) / 1000)
        last = now
        draw(now, dt)
      }
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return () => { stopped = true; cancelAnimationFrame(raf) }
}

function canvasIn(host: HTMLElement, cls: string, label: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.className = cls
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', label)
  canvas.style.display = 'block'; canvas.style.width = '100%'
  host.append(canvas)
  return canvas
}

export function mountCreatureView(host: HTMLElement, id: CreatureId, opts: () => CreatureViewOptions): MountedView {
  const vis = CREATURE_VISUALS[id]
  const canvas = canvasIn(host, 'creature-view', t('Creature cross-section: its outline, its airways lit by sound pressure, and its sound sources'))
  const vw = vis.view.x1 - vis.view.x0, vh = vis.view.y1 - vis.view.y0
  canvas.style.aspectRatio = `${vw} / ${vh}`
  const geo = geometry(id, vis)
  let tele: CreatureTelemetry | null = null, live = false, status = ''
  const glyph = { peak: {} as Record<string, number>, phase: {} as Record<string, number> }
  const stop = loop(canvas, 33, (_now, dt) => {
    const s = surface(canvas)
    if (!s) return
    const { c, w, h } = s, pal = palette(canvas), o = opts()
    const pad = 28
    const sc = Math.min((w * 0.94) / vw, ((h - pad) * 0.94) / vh)
    const ox = w / 2 - ((vis.view.x0 + vis.view.x1) / 2) * sc
    const oy = (h - pad) / 2 + ((vis.view.y0 + vis.view.y1) / 2) * sc + 6
    const S = ([x, y]: P): P => [ox + x * sc, oy - y * sc]
    c.font = `11px ${pal.font}`
    // outline and tissue
    for (const part of geo.parts) {
      path(c, part.pts.map(S), true)
      c.fillStyle = pal.ink; c.globalAlpha = part.shade > 0.5 ? 0.18 : 0.08; c.fill(); c.globalAlpha = 1
      c.strokeStyle = part.shade > 0.5 ? pal.soft : pal.edge; c.lineWidth = 1; c.stroke()
    }
    path(c, geo.silhouette.map(S), true)
    c.strokeStyle = pal.ink; c.lineWidth = 1.7; c.stroke()
    // airways at the simulated width, drawn wider than life (tubeScale) so narrow tubes stay legible
    const labels: { text: string; x: number; y: number; color: string }[] = []
    const exaggerate = vis.tubeScale ?? 1.6
    for (const tg of geo.tubes) {
      const data = tele?.tubes[tg.tube]
      if (!data || !data.areas.length) continue
      const n = data.areas.length
      const half = (k: number): number => Math.sqrt(Math.max(0, data.areas[Math.min(n - 1, k)]) / Math.PI) * exaggerate
      const frame = (u: number): { p: P; nx: number; ny: number } => {
        const a = pointAt(tg, Math.max(0, u - 0.02 * tg.length)), b = pointAt(tg, Math.min(tg.length, u + 0.02 * tg.length))
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1
        return { p: pointAt(tg, u), nx: -dy / l, ny: dx / l }
      }
      const wallA: P[] = [], wallB: P[] = []
      for (let k = 0; k <= n; k++) {
        const { p, nx, ny } = frame((k / n) * tg.length), r = half(k)
        wallA.push(S([p[0] + nx * r, p[1] + ny * r])); wallB.push(S([p[0] - nx * r, p[1] - ny * r]))
      }
      c.strokeStyle = pal.ink; c.lineWidth = 1.2
      path(c, wallA); c.stroke(); path(c, wallB); c.stroke()
      for (let k = 0; k < n; k++) {
        const { p, nx, ny } = frame(((k + 0.5) / n) * tg.length), r = half(k)
        const lvl = live && o.pressure ? lit(Number(data.rms[k])) : 0
        const [x0, y0] = S([p[0] + nx * r, p[1] + ny * r]), [x1, y1] = S([p[0] - nx * r, p[1] - ny * r])
        heatStroke(c, pal, live, lvl, () => seg(c, x0, y0, x1, y1))
      }
      if (tg.label && tg.inView) {
        const m = S(pointAt(tg, tg.length * 0.5))
        labels.push({ text: name(tg.label), x: m[0] + 12, y: m[1] - 12, color: pal.soft })
      }
    }
    // sound sources: a ring sized by the vibration envelope, ripples paced by the pitch
    const pitch = tele?.params.pitch ?? 200
    const rate = 1.2 + 4.8 * Math.max(0, Math.min(1, Math.log(pitch / 10) / Math.log(900)))
    ;(vis.sources ?? []).forEach(src => {
      const raw = Math.max(0, Math.min(1, live ? (tele?.source[src.key] ?? 0) : 0))
      const pk = Math.max(raw, (glyph.peak[src.key] ?? 0) * Math.exp(-dt / 0.18))
      glyph.peak[src.key] = pk
      const ph = ((glyph.phase[src.key] ?? 0) + dt * rate) % 1
      glyph.phase[src.key] = ph
      const [x, y] = S(src.at), r0 = 3.5 + 6 * pk
      c.strokeStyle = pal.accent
      if (pk > 0.04) for (let j = 0; j < 3; j++) {
        const u = (ph + j / 3) % 1
        c.beginPath(); c.arc(x, y, r0 + u * 24, 0, Math.PI * 2)
        c.globalAlpha = (1 - u) * Math.min(1, pk * 1.3) * 0.8; c.lineWidth = 1; c.stroke()
      }
      c.globalAlpha = 1; c.lineWidth = 1.5
      c.beginPath(); c.arc(x, y, r0, 0, Math.PI * 2); c.stroke()
      c.fillStyle = pal.accent; c.beginPath(); c.arc(x, y, 1.8, 0, Math.PI * 2); c.fill()
      labels.push({ text: name(src.label), x: x + 14, y: y + 18, color: pal.accent })
    })
    if (o.labels) {
      // each label nudged down past any earlier one it would overlap
      const placed: { x0: number; x1: number; y0: number; y1: number }[] = []
      for (const l of labels) {
        const tw = c.measureText(l.text).width
        const x = Math.min(w - tw - 6, l.x)
        let y = l.y
        for (let guard = 0; guard < 8; guard++) {
          const hit = placed.find(r => x < r.x1 + 4 && x + tw > r.x0 - 4 && y - 11 < r.y1 && y + 2 > r.y0)
          if (!hit) break
          y = hit.y1 + 12
        }
        placed.push({ x0: x, x1: x + tw, y0: y - 11, y1: y + 2 })
        c.fillStyle = l.color; c.fillText(l.text, x, y)
      }
    }
    // the scale bar (10 cm on the big views, 1 cm on the small ones) and the status line
    const unit = vw > 60 ? 10 : 1, by = h - 12
    c.strokeStyle = pal.soft; c.lineWidth = 1.2
    seg(c, 10, by, 10 + unit * sc, by); seg(c, 10, by - 4, 10, by + 4); seg(c, 10 + unit * sc, by - 4, 10 + unit * sc, by + 4)
    c.fillStyle = pal.soft; c.textAlign = 'left'; c.fillText(unit === 10 ? t('10 cm') : t('1 cm'), 18 + unit * sc, by + 4)
    c.textAlign = 'right'; c.fillStyle = pal.ink; c.fillText(status, w - 10, by + 4); c.textAlign = 'left'
  })
  return { update(next, isLive, line) { tele = next; live = isLive; status = line }, destroy() { stop(); canvas.remove() } }
}

const a2d = (area: number): number => 2 * Math.sqrt(Math.max(0, area) / Math.PI)
const LANE_H = 36

export function mountAirway(host: HTMLElement, id: CreatureId): Omit<MountedView, 'update'> & { update(tele: CreatureTelemetry | null, live: boolean): void } {
  const lanes = (CREATURE_VISUALS[id]?.tubes ?? []).map(x => x.tube)
  const canvas = canvasIn(host, 'creature-airway', t('Airway tubes unrolled, lit by sound pressure'))
  canvas.style.height = `${lanes.length * LANE_H + 6}px`
  let tele: CreatureTelemetry | null = null, live = false
  const stop = loop(canvas, 33, () => {
    const s = surface(canvas)
    if (!s) return
    const { c, w, h } = s, pal = palette(canvas)
    c.font = `11px ${pal.font}`
    let dMax = 0.01
    for (const tube of lanes) for (const a of tele?.tubes[tube]?.areas ?? []) dMax = Math.max(dMax, a2d(a))
    const laneH = (h - 6) / Math.max(1, lanes.length), labelW = 120
    const names = airwayLanes(id)
    lanes.forEach((tube, li) => {
      const y = 3 + laneH * (li + 0.5)
      c.fillStyle = pal.soft; c.textAlign = 'left'; c.fillText(names[li].label, 8, y + 4)
      const data = tele?.tubes[tube]
      if (!data || !data.areas.length) return
      const n = data.areas.length, x0 = labelW, dx = (w - 14 - x0) / n
      const r = (k: number): number => Math.max(0.8, (a2d(data.areas[k]) / dMax) * (laneH - 6) * 0.5)
      const top: P[] = [], bottom: P[] = []
      for (let k = 0; k < n; k++) {
        const x = x0 + (k + 0.5) * dx
        top.push([x, y - r(k)]); bottom.push([x, y + r(k)])
        const lvl = live ? lit(Number(data.rms[k])) : 0
        heatStroke(c, pal, live, lvl, () => { c.beginPath(); c.ellipse(x, y, Math.max(1, r(k) * 0.28), r(k), 0, 0, Math.PI * 2); c.stroke() })
      }
      c.strokeStyle = pal.ink; c.lineWidth = 1.1
      path(c, top); c.stroke(); path(c, bottom); c.stroke()
    })
  })
  return { update(next, isLive) { tele = next; live = isLive }, destroy() { stop(); canvas.remove() } }
}

const SLICES = 28, EVERY = 0.07

export function mountSpectrogram(host: HTMLElement, analyser: () => AnalyserNode | null): { destroy(): void } {
  const canvas = canvasIn(host, 'creature-spectrogram', t('Waterfall spectrogram of the last two seconds of output'))
  canvas.style.height = '150px'
  const state = { slices: [] as { t: number; v: Float32Array }[], bins: null as Float32Array<ArrayBuffer> | null, last: -Infinity }
  const stop = loop(canvas, 33, now => {
    const s = surface(canvas)
    if (!s) return
    const { c, w, h } = s, pal = palette(canvas)
    c.font = `11px ${pal.font}`
    const an = analyser(), clock = now / 1000, span = SLICES * EVERY
    // slices are timestamped, so a slow or hidden tab does not stretch "the last two seconds"
    if (clock - state.last > span) { state.slices = []; state.last = clock - EVERY }
    if (clock - state.last >= EVERY) {
      state.last = clock
      let v: Float32Array = new Float32Array(SPEC_POINTS)
      if (an) {
        if (!state.bins || state.bins.length !== an.frequencyBinCount) state.bins = new Float32Array(an.frequencyBinCount)
        an.getFloatFrequencyData(state.bins)
        v = spectrumBands(state.bins, an.context.sampleRate, an.fftSize)
      }
      state.slices.push({ t: clock, v })
    }
    while (state.slices.length && clock - state.slices[0].t > span) state.slices.shift()
    const left = 26, right = w - 70, base = h - 22
    const depthX = Math.min(90, (right - left) * 0.18), depthY = Math.min(h * 0.42, 70)
    const frontW = right - left - depthX, amp = Math.max(20, h - 22 - depthY - 12), n = state.slices.length
    // back to front: fill under each slice with the panel colour, then stroke it, so nearer slices hide farther ones
    for (let k = 0; k < n; k++) {
      const u = Math.min(1, (clock - state.slices[k].t) / span)
      const age = k === n - 1 ? 0 : u * SLICES
      const ox = left + u * depthX, oy = base - u * depthY, sl = state.slices[k].v
      const line = (): void => {
        c.beginPath(); c.moveTo(ox, oy)
        for (let i = 0; i < SPEC_POINTS; i++) c.lineTo(ox + (i / (SPEC_POINTS - 1)) * frontW, oy - Math.pow(sl[i], 1.4) * amp)
      }
      line(); c.lineTo(ox + frontW, oy); c.closePath(); c.fillStyle = pal.bg; c.fill()
      const fade = 1 - age / SLICES
      line()
      c.strokeStyle = age === 0 ? pal.accent : pal.soft
      c.lineWidth = age === 0 ? 1.6 : 1
      c.globalAlpha = age === 0 ? 1 : 0.25 + 0.6 * fade
      c.stroke(); c.globalAlpha = 1
    }
    c.strokeStyle = pal.edge; c.lineWidth = 1
    seg(c, left, base, left + frontW, base)
    c.save(); c.setLineDash([2, 4]); seg(c, left + frontW, base, right, base - depthY); c.restore()
    c.fillStyle = pal.soft; c.textAlign = 'center'
    for (const [f, text] of [[100, '100'], [1000, '1K'], [10000, '10K']] as const) {
      const x = left + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * frontW
      seg(c, x, base, x, base + 4); c.fillText(text, x, base + 15)
    }
    c.textAlign = 'left'
    c.fillText(t('now'), left + frontW + 6, base + 3)
    c.fillText(t('2 s ago'), right + 4, base - depthY + 3)
    if (!an) c.fillText(t('Start audio to see the sound'), left, 18)
  })
  return { destroy() { stop(); canvas.remove() } }
}
