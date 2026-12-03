import { t } from '../../i18n/i18n'
import type { GridSample, HumanFrame } from '../../vendor/chimera/types'
import type { LiveSinging, LiveTelemetry } from '../voice/live'
import { areasOf, transferOf, type HeadFrame } from '../voice/renderer'
import { branchS, nodeS, pressureLevel } from '../voice/telemetry'
import { ARTIC_SLOTS } from '../voice/voice-state'
import { HEAD } from './head-geometry'
import './head-diagnostics.css'

export const pressureAt = (rms: number): number => Math.pow(pressureLevel(rms), 0.85)
export function nearestNode(values: ArrayLike<number>, positions: ArrayLike<number>, s: number): number {
  let best = 0, d = Infinity
  for (let i = 0; i < positions.length; i++) if (Math.abs(positions[i] - s) < d) { d = Math.abs(positions[i] - s); best = i }
  return values[best] ?? 0
}
export type Particle = { s: number; u: number; life: number }
export function advanceParticle(p: Particle, flow: number, area: number, length: number, dt: number, random = Math.random): boolean {
  const speed = flow / Math.max(0.05, area)
  p.s += Math.sign(speed) * 2.2 * Math.log1p(Math.abs(speed) / 30) * dt
  p.life -= dt * 0.25
  if ((p.s > length || p.s < 0 || p.life <= 0 || Math.abs(speed) < 3) && !(Math.abs(speed) < 3 && p.life > 0)) {
    p.s = random() * 0.8; p.u = random() * 2 - 1; p.life = 0.6 + random() * 0.8
    return false
  }
  return true
}
export function caliper(grid: GridSample[]): GridSample | null {
  let best: GridSample | null = null
  for (let i = 2; i < grid.length - 1; i++) if (!best || grid[i].area < best.area) best = grid[i]
  return best && best.area < 1.2 ? best : null
}
export const caliperText = (area: number): string => area <= 0.0005 ? t('Closed') : `${area.toFixed(2)} cm²`
export const tubeRadius = (area: number, height: number): number => Math.sqrt(Math.max(0, area) / Math.PI) * height * 0.3 / 4
export function strobeValues(area: ArrayLike<number>, phase: number): { open: number; mm2: number } {
  if (!area.length) return { open: 0, mm2: 0 }
  let min = Infinity, count = 0
  for (let i = 0; i < area.length; i++) min = Math.min(min, area[i])
  for (let i = 0; i < area.length; i++) if (area[i] > min + 0.002) count++
  return { open: Math.round(count / area.length * 100), mm2: area[Math.floor(phase * area.length) % area.length] * 100 }
}
export const spectrumX = (f: number, left: number, right: number): number => left + Math.log(f / 60) / Math.log(8000 / 60) * (right - left)
export const spectrumY = (db: number, top: number, bottom: number): number => top + Math.min(62, Math.max(0, -db)) / 62 * (bottom - top)
export const harmonicFrequencies = (f0: number, voicing: number): number[] => {
  const out: number[] = []
  if (voicing > 0.3 && f0 > 0) for (let f = f0; f < 8000; f += f0) if (f >= 60) out.push(f)
  return out
}
export function telemetryArtic(m: LiveTelemetry): Record<(typeof ARTIC_SLOTS)[number], number> {
  return Object.fromEntries(ARTIC_SLOTS.map((slot, i) => [slot, m.t.artic[i]])) as Record<(typeof ARTIC_SLOTS)[number], number>
}
let flags = { pressure: true, airflow: true, measurements: true, grid: false }
function gridPoint(f: HumanFrame, s: number, u: number) {
  const g = f.grid
  if (g.length < 2) return null
  if (s <= g[0].s) { const k = Math.max(0, s / Math.max(0.01, g[0].s)); return { x: f.glottis.x + ((g[0].inner.x + g[0].outer.x) / 2 - f.glottis.x) * k + u * 0.175, y: f.glottis.y + ((g[0].inner.y + g[0].outer.y) / 2 - f.glottis.y) * k } }
  let i = 1; while (i < g.length && g[i].s <= s) i++
  if (i === g.length) return null
  const a = g[i - 1], b = g[i], k = (s - a.s) / Math.max(1e-6, b.s - a.s), w = 0.5 + 0.41 * u
  return { x: (a.inner.x + (b.inner.x - a.inner.x) * k) * (1 - w) + (a.outer.x + (b.outer.x - a.outer.x) * k) * w, y: (a.inner.y + (b.inner.y - a.inner.y) * k) * (1 - w) + (a.outer.y + (b.outer.y - a.outer.y) * k) * w }
}
function context(canvas: HTMLCanvasElement): { c: CanvasRenderingContext2D; w: number; h: number } | null {
  const r = canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1
  if (!r.width || !r.height) return null
  const w = r.width, h = r.height, pw = Math.round(w * d), ph = Math.round(h * d)
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph }
  const c = canvas.getContext('2d'); if (!c) return null
  c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, w, h); c.font = '11px sans-serif'; c.lineWidth = 1
  return { c, w, h }
}
function line(c: CanvasRenderingContext2D, x: number, y: number, xx: number, yy: number) { c.beginPath(); c.moveTo(x, y); c.lineTo(xx, yy); c.stroke() }
function colors(el: HTMLElement) { const s = getComputedStyle(el); return { edge: s.getPropertyValue('--edge').trim(), ink: s.getPropertyValue('--ink').trim(), soft: s.getPropertyValue('--ink-soft').trim(), accent: s.getPropertyValue('--accent').trim() } }
function ramp(c: CanvasRenderingContext2D, edge: string, accent: string, level: number) {
  c.strokeStyle = edge; c.globalAlpha = 0.35 + 0.65 * level
  c.stroke(); c.strokeStyle = accent; c.globalAlpha = (0.35 + 0.65 * level) * level; c.stroke(); c.globalAlpha = 1
}
/** Readings from the clip playing on the track: the transport's, so a stopped song gives none. */
export interface ClipReplay { read(): { m: LiveTelemetry; analyser: AnalyserNode | null } | null; close(): void }

export function createDiagnostics(root: HTMLElement, pad: HTMLElement, mix: { female: number; child: number }, requestHead: (m: LiveTelemetry | null) => void, replay?: ClipReplay) {
  const overlay = document.createElement('canvas'); overlay.className = 'head-overlay'; pad.append(overlay)
  const toggles = document.createElement('div'); toggles.className = 'head-toggles'
  for (const [id, track, label] of [['pressure', 'voice.head_view.pressure', t('Sound pressure')], ['airflow', 'voice.head_view.airflow', t('Airflow')], ['measurements', 'voice.head_view.measurements', t('Measurements')], ['grid', 'voice.head_view.grid', t('Grid')]] as const) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'seg-btn'; b.dataset.track = track; b.textContent = label
    const update = () => { b.setAttribute('aria-pressed', String(flags[id])); b.classList.toggle('seg-on', flags[id]) }; update()
    b.onclick = () => { flags[id] = !flags[id]; update() }; toggles.append(b)
  }
  const panels = document.createElement('div'); panels.className = 'head-panels'
  const makePanel = (title: string, sub: string) => { const p = document.createElement('section'), heading = document.createElement('strong'), subtitle = document.createElement('span'), canvas = document.createElement('canvas'); p.className = 'head-panel'; heading.textContent = title; subtitle.textContent = sub; p.append(heading, subtitle, canvas); panels.append(p); return canvas }
  const tube = makePanel(t('Tube'), t('Glottis to lips')), folds = makePanel(t('Vocal folds'), t('Slowed 100×')), spectrum = makePanel(t('Spectrum'), '')
  const empty = document.createElement('p'); empty.className = 'head-folds-empty'; empty.textContent = t('Hold a Play key, press Breathe or play the song to see the folds move.'); folds.parentElement!.append(empty)
  const particles: Particle[] = Array.from({ length: 170 }, () => ({ s: Math.random() * 17, u: Math.random() * 2 - 1, life: Math.random() }))
  let head: HeadFrame | null = null, live: LiveSinging | null = null, tele: LiveTelemetry | null = null, received = 0, unsubscribe = () => {}, raf = 0, last = 0, phase = 0, tick = 0
  let areas: Awaited<ReturnType<typeof areasOf>> | null = null, transfer: Awaited<ReturnType<typeof transferOf>> | null = null, busy = false, areaBusy = false, generation = 0, areaGeneration = -1, subscribed = false
  function overlayDraw(m: LiveTelemetry | null, dt: number) {
    const v = context(overlay); if (!v || !head) return
    const { c, w, h } = v, f = head.frame, col = colors(root), x = (n: number) => (n - HEAD.x0) / (HEAD.x1 - HEAD.x0) * w, y = (n: number) => (HEAD.y1 - n) / (HEAD.y1 - HEAD.y0) * h
    const ns = m ? nodeS(m.nPh, m.nOr, m.t.phLen, m.t.orLen) : null
    if ((m && flags.pressure) || flags.grid) for (const g of f.grid) { c.beginPath(); c.moveTo(x(g.inner.x), y(g.inner.y)); c.lineTo(x(g.outer.x), y(g.outer.y)); if (m && flags.pressure && ns) ramp(c, col.edge, col.accent, pressureAt(nearestNode(m.t.pressureRms, ns, g.s))); else { c.strokeStyle = col.edge; c.stroke() } }
    if (m && ns && flags.airflow) { const a = [...m.t.phAreas, ...m.t.orAreas]; c.fillStyle = col.accent; for (const p of particles) { if (!advanceParticle(p, nearestNode(m.t.flow, ns, p.s), nearestNode(a, ns, p.s), f.lipS, dt)) continue; const pt = gridPoint(f, p.s, p.u); if (pt) { c.beginPath(); c.arc(x(pt.x), y(pt.y), 1.2, 0, Math.PI * 2); c.fill() } } }
    if (m && m.t.noiseLevel > 1 && m.t.noiseNode >= 0) { const s = branchS(head.branches, m.t.noiseNode, m.t.phLen, m.t.orLen), intensity = Math.min(1, Math.log10(m.t.noiseLevel) / 3.2); if (s >= 0 && intensity > 0.05) { c.fillStyle = col.ink; for (let i = 0; i < 30; i++) { const p = gridPoint(f, s + 0.2 + Math.random() * 1.2, Math.random() * 2 - 1); if (p) { c.globalAlpha = 0.15 + 0.7 * intensity * Math.random(); c.beginPath(); c.arc(x(p.x), y(p.y), 0.6 + Math.random() * 1.4, 0, Math.PI * 2); c.fill() } } c.globalAlpha = 1 } }
    const g = flags.measurements && caliper(f.grid); if (g) { const x0 = x(g.inner.x), x1 = x(g.outer.x), y0 = y(g.inner.y), y1 = y(g.outer.y), end = f.grid[f.grid.length - 1], near = Math.max(x(end.inner.x), x(end.outer.x)) - Math.max(x0, x1) < 1.5 * w / (HEAD.x1 - HEAD.x0); c.strokeStyle = col.ink; c.fillStyle = col.ink; line(c, x0, y0, x1, y1); const dx = -(y1 - y0), dy = x1 - x0, norm = Math.hypot(dx, dy) || 1; for (const [px, py] of [[x0, y0], [x1, y1]]) line(c, px - dx / norm * 4, py - dy / norm * 4, px + dx / norm * 4, py + dy / norm * 4); c.textAlign = near ? 'right' : 'left'; c.fillText(caliperText(g.area), near ? Math.min(x0, x1) - 10 : Math.max(x0, x1) + 10, Math.min(y0, y1) - 4) }
  }
  function tubeDraw(m: LiveTelemetry | null) {
    const v = context(tube); if (!v || !head) return
    const { c, w, h } = v, data = m?.t ?? areas; if (!data) return
    const col = colors(root), ph = data.phAreas, oral = data.orAreas, total = data.phLen + data.orLen, x0 = 16, x1 = w - 16, sx = (x1 - x0) / total, cy = h * 0.6, jx = x0 + data.phLen * sx, ny = cy - h * 0.36
    c.strokeStyle = col.edge; c.fillStyle = col.soft
    c.setLineDash((m?.t.velumPort ?? head.frame.velumPort) > 0.02 ? [] : [3, 4]); for (const off of [-5, 5]) { c.beginPath(); c.moveTo(jx + off, cy - 26); c.lineTo(jx + off, ny + off); c.lineTo(Math.min(x1 - 20, jx + 11.4 * head.body.scale * sx * 0.62), ny + off); c.stroke() } c.setLineDash([])
    const sections = [...Array.from(ph, (a, i) => ({ x: x0 + (i + 0.5) / ph.length * data.phLen * sx, r: tubeRadius(a, h), i })), ...Array.from(oral, (a, i) => ({ x: x0 + (data.phLen + (i + 0.5) / oral.length * data.orLen) * sx, r: tubeRadius(a, h), i: i + ph.length }))]
    for (const sg of [-1, 1]) { c.strokeStyle = col.ink; c.beginPath(); c.moveTo(x0, cy + sg * 3); sections.forEach(q => c.lineTo(q.x, cy + sg * q.r)); if (sections.length) c.lineTo(x1, cy + sg * sections[sections.length - 1].r); c.stroke() }
    for (const q of sections) { c.beginPath(); c.ellipse(q.x, cy, Math.max(1.2, q.r * 0.28), Math.max(0.6, q.r), 0, 0, Math.PI * 2); if (m) ramp(c, col.edge, col.accent, pressureAt(m.t.pressureRms[q.i] ?? 0)); else { c.strokeStyle = col.edge; c.stroke() } }
    c.fillStyle = col.soft; c.textAlign = 'center'; const marks: [number, string][] = [[0, t('Glottis')], [data.phLen, t('Soft palate')], [head.frame.teethS, t('Teeth')], [total, t('Lips')]]; let lastRight = -Infinity
    for (const [s, label] of marks) { const xx = x0 + s * sx, tw = c.measureText(label).width, lx = Math.max(tw / 2 + 2, Math.min(w - tw / 2 - 2, xx)); if (lx - tw / 2 < lastRight + 8) continue; lastRight = lx + tw / 2; c.fillText(label, lx, h - 7) }
  }
  function foldsDraw(m: LiveTelemetry | null, dt: number) {
    const v = context(folds); empty.hidden = !!m; if (!v || !m) return
    const { c, w, h } = v, col = colors(root), a = m.t.glottalArea, flow = m.t.glottalFlow; phase = (phase + dt / 1.8) % 1
    const stats = strobeValues(a, phase), max = Math.max(0.12, ...a), min = Math.min(...a), R = Math.max(20, Math.min(h * 0.4, w * 0.2)), cx = R + 14, cy = h / 2 + 4, idx = Math.floor(phase * a.length), open = Math.min(1, (a[idx] ?? 0) / max) * R * 0.42, chink = Math.min(R * 0.06, min / 0.05 * R * 0.08)
    c.strokeStyle = col.edge; c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.stroke(); c.strokeStyle = col.ink
    for (const sg of [-1, 1]) { c.beginPath(); c.moveTo(cx, cy - R * 0.61); c.quadraticCurveTo(cx + sg * (open + chink), cy + R * 0.061, cx + sg * chink * 0.8, cy + R * 0.61); c.stroke() }
    c.strokeStyle = col.edge
    for (const sg of [-1, 1]) { c.beginPath(); c.moveTo(cx + sg * 3, cy - R * 0.61 - 2); c.quadraticCurveTo(cx + sg * R * 0.62, cy, cx + sg * R * 0.22, cy + R * 0.61 + 4); c.stroke(); c.beginPath(); c.moveTo(cx + sg * 8, cy - R * 0.61 - 8); c.quadraticCurveTo(cx + sg * R * 0.92, cy - 2, cx + sg * R * 0.42, cy + R * 0.61 + 6); c.stroke(); c.beginPath(); c.ellipse(cx + sg * R * 0.2, cy + R * 0.75, R * 0.13, R * 0.09, 0, 0, Math.PI * 2); c.stroke() }
    c.beginPath(); c.moveTo(cx - R * 0.42, cy - R * 0.62); c.quadraticCurveTo(cx, cy - R * 0.98, cx + R * 0.42, cy - R * 0.62); c.stroke()
    const x0 = cx + R + 22, x1 = w - 12, bh = Math.max(12, (h - 52) / 2)
    if (x1 - x0 < 40 || a.length < 2) return
    c.fillStyle = col.soft; c.textAlign = 'right'; c.fillText(t('Area'), x1, 12); c.fillText(t('Flow'), x1, 30 + bh)
    for (const [arr, y0] of [[a, 16], [flow, 34 + bh]] as const) { const lo = Math.min(...arr), hi = Math.max(...arr); c.strokeStyle = col.accent; c.beginPath(); for (let i = 0; i < arr.length; i++) { const x = x0 + (x1 - x0) * i / (arr.length - 1), y = y0 + bh - (arr[i] - lo) / Math.max(1e-9, hi - lo) * (bh - 4); if (i) c.lineTo(x, y); else c.moveTo(x, y) } c.stroke() }
    c.strokeStyle = col.edge; c.setLineDash([2, 3]); const cursor = x0 + (x1 - x0) * idx / (a.length - 1); line(c, cursor, 16, cursor, 34 + 2 * bh); c.setLineDash([])
    c.fillStyle = col.soft; c.textAlign = 'left'; c.fillText(`${t('Open')} ${stats.open}%`, x0, h - 4); c.textAlign = 'right'; c.fillText(`${stats.mm2.toFixed(1)} mm²`, x1, h - 4)
  }
  function spectrumDraw(m: LiveTelemetry | null, an: AnalyserNode | null) {
    const v = context(spectrum); if (!v) return
    const { c, w, h } = v, col = colors(root), left = 36, right = w - 14, top = 22, bottom = h - 36, fx = (f: number) => spectrumX(f, left, right), fy = (db: number) => spectrumY(db, top, bottom)
    c.strokeStyle = col.edge; c.fillStyle = col.soft; c.textAlign = 'center'; for (const f of [100, 200, 500, 1000, 2000, 5000]) { line(c, fx(f), top, fx(f), bottom); c.fillText(f >= 1000 ? `${f / 1000}k` : String(f), fx(f), h - 6) }
    for (const db of [-20, -40]) { line(c, left, fy(db), right, fy(db)); c.textAlign = 'right'; c.fillText(String(db), left - 6, fy(db) + 3) }
    if (an) { const bins = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(bins); const bin = (f: number) => Math.max(0, Math.min(bins.length - 1, Math.round(f / an.context.sampleRate * 2 * bins.length))); const stems = m ? harmonicFrequencies(m.t.f0, m.t.voicing) : [], points: [number, number][] = []
      if (stems.length) for (const f of stems) { let peak = -Infinity; for (let k = bin(f - m!.t.f0 * 0.3); k <= bin(f + m!.t.f0 * 0.3); k++) peak = Math.max(peak, bins[k]); points.push([f, peak]) }
      else for (let px = left; px <= right; px += 2) { const f = 60 * Math.exp((px - left) / (right - left) * Math.log(8000 / 60)); points.push([f, bins[bin(f)]]) }
      const mx = Math.max(...points.map(p => p[1])); if (Number.isFinite(mx)) { c.strokeStyle = col.soft; c.beginPath(); points.forEach(([f, db], i) => { const x = fx(f), y = fy(db - mx); if (stems.length) { c.moveTo(x, bottom); c.lineTo(x, y) } else if (i) c.lineTo(x, y); else c.moveTo(x, y) }); c.stroke() }
    }
    if (transfer?.db.length) { const mx = Math.max(...transfer.db); c.strokeStyle = col.accent; c.beginPath(); transfer.freqs.forEach((f, i) => { if (f >= 60 && f <= 8000) { if (i) c.lineTo(fx(f), fy(transfer!.db[i] - mx)); else c.moveTo(fx(f), fy(transfer!.db[i] - mx)) } }); c.stroke(); c.fillStyle = col.accent; c.textAlign = 'center'; transfer.formants.slice(0, 3).forEach((f, i) => { let near = 0; transfer!.freqs.forEach((q, j) => { if (Math.abs(q - f) < Math.abs(transfer!.freqs[near] - f)) near = j }); const x = fx(f), y = Math.max(top + 12, fy(transfer!.db[near] - mx) - 8); c.beginPath(); c.moveTo(x - 4, y - 7); c.lineTo(x + 4, y - 7); c.lineTo(x, y); c.closePath(); c.stroke(); c.fillText(`F${i + 1}`, x, y - 10) }) }
    if (m && m.t.voicing > 0.3 && m.t.f0 >= 60 && m.t.f0 <= 8000) { c.fillStyle = col.ink; c.textAlign = 'right'; const x = fx(m.t.f0); c.beginPath(); c.moveTo(x - 4, bottom + 9); c.lineTo(x + 4, bottom + 9); c.lineTo(x, bottom + 1); c.closePath(); c.strokeStyle = col.ink; c.stroke(); c.fillText(`F0 ${Math.round(m.t.f0)}`, x - 9, bottom + 13) }
  }
  function loop(now: number) {
    if (!root.isConnected) { unsubscribe(); replay?.close(); document.removeEventListener('visibilitychange', visibility); return }
    if (document.hidden) { raf = 0; return }
    if (live && !subscribed) { subscribed = true; unsubscribe = live.onTelemetry(m => { tele = m; received = performance.now() }) }
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0; last = now
    const same = (x: LiveTelemetry) => Math.abs(x.female - mix.female) <= 1e-6 && Math.abs(x.child - mix.child) <= 1e-6
    // the song's clip under the playhead first (a live voice that has sounded keeps reporting while it rests), then a live key
    const read = replay?.read() ?? null, clip = read && same(read.m) ? read : null
    const m = clip?.m ?? (tele && now - received < 250 && same(tele) ? tele : null)
    requestHead(m); overlayDraw(m, dt); tubeDraw(m); foldsDraw(m, dt); spectrumDraw(m, clip ? clip.analyser : live?.analyser() ?? null)
    if (head && ++tick % 4 === 0 && !busy) { const n = generation, a = { ...head.artic }; busy = true; void transferOf(mix.female, mix.child, a).then(v => { if (n === generation) transfer = v }).catch(() => {}).finally(() => { busy = false }) }
    if (head && !m && !areaBusy && areaGeneration !== generation) { const n = generation, a = { ...head.artic }; areaBusy = true; void areasOf(mix.female, mix.child, a).then(v => { if (n === generation) { areas = v; areaGeneration = n } }).catch(() => {}).finally(() => { areaBusy = false }) }
    raf = requestAnimationFrame(loop)
  }
  function visibility() { if (document.hidden) { unsubscribe(); subscribed = false; tele = null; replay?.close(); if (raf) cancelAnimationFrame(raf); raf = 0; last = 0 } if (!root.isConnected) { unsubscribe(); replay?.close(); document.removeEventListener('visibilitychange', visibility); return } if (!document.hidden && !raf) { last = 0; raf = requestAnimationFrame(loop) } }
  document.addEventListener('visibilitychange', visibility); raf = requestAnimationFrame(loop)
  return { toggles, panels, setHead(value: HeadFrame) { head = value; generation++ }, setLive(value: LiveSinging | null) { live = value } }
}
