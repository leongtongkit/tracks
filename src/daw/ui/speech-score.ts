import { t } from '../../i18n/i18n'
import type { Gesture } from '../../vendor/chimera/types'

type ScorePlan = { gestures: Gesture[]; segments: unknown[]; end: number }
type Segment = { ipa: string; t0: number; t1: number }
const ROWS = [
  ['lipAp', 'lipProt', 'lipWidth', 'labiodental'],
  ['ttX', 'ttY', 'ttCurl', 'lateral'],
  ['tbX', 'tbY', 'root'],
  ['velum'],
  ['abduction', 'closure'],
]

function rowOf(g: Gesture): number {
  const keys = Object.keys(g.targets)
  if (keys.includes('tbX') && keys.includes('lipAp') && keys.length > 4) return 2
  if (keys.includes('ttX') || keys.includes('ttCurl')) return 1
  for (let r = 0; r < ROWS.length; r++) if (keys.some(k => ROWS[r].includes(k))) return r
  return -1
}

export function activation(g: Gesture, t: number): number {
  if (t <= g.t0 - g.rampIn || t >= g.t1 + g.rampOut) return 0
  if (t < g.t0) return 0.5 - 0.5 * Math.cos((Math.PI * (t - (g.t0 - g.rampIn))) / Math.max(1e-6, g.rampIn))
  if (t > g.t1) return 0.5 + 0.5 * Math.cos((Math.PI * (t - g.t1)) / Math.max(1e-6, g.rampOut))
  return 1
}

export function scoreLayout(plan: ScorePlan) {
  const gestures: { row: number; rampIn: number; start: number; end: number; rampOut: number; label: string; vowel: boolean }[] = []
  const pitch: { t: number; f: number }[] = []
  for (const g of plan.gestures) {
    if (g.targets.f0 !== undefined) { pitch.push({ t: (g.t0 + g.t1) / 2, f: g.targets.f0 }); continue }
    const row = rowOf(g)
    if (row < 0) continue
    gestures.push({ row, rampIn: g.t0 - g.rampIn, start: g.t0, end: g.t1, rampOut: g.t1 + g.rampOut,
      label: g.label === 'aspiration' || g.label === 'voiceless' ? 'OPEN' : g.label === 'velum' ? 'LOWERED' : g.label ?? '',
      vowel: row === 2 && Object.keys(g.targets).length > 4 })
  }
  return { t0: -0.05, t1: plan.end + 0.15, gestures, pitch: pitch.sort((a, b) => a.t - b.t),
    segments: plan.segments.map(s => { const { ipa, t0, t1 } = s as Segment; return { ipa, t0, t1 } }) }
}

const NS = 'http://www.w3.org/2000/svg'
function node<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, name)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value))
  return el
}

export function buildSpeechScore(): { el: SVGSVGElement; draw(plan: ScorePlan | null): void; play(startMs: number | null): void } {
  const el = node('svg', { viewBox: '0 0 640 230', class: 'speech-score', role: 'img', 'aria-label': t('Gestural score: which part of the mouth moves, when, and how the moves overlap') })
  const left = 110, right = 625, top = 12, rowH = 31, bottom = top + 6 * rowH
  let plan: ScorePlan | null = null
  let frame: number | null = null
  let head: SVGLineElement | null = null
  let gestureEls: { el: SVGPathElement; g: Gesture }[] = []
  let segmentEls: { el: SVGTextElement; s: Segment }[] = []
  const x = (time: number): number => left + (time + 0.05) / ((plan?.end ?? 0) + 0.2) * (right - left)
  const names = [t('Lips'), t('Tongue tip'), t('Tongue body'), t('Soft palate'), t('Glottis'), t('Pitch')]
  function stop(): void {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    head?.remove(); head = null
    gestureEls.forEach(item => item.el.classList.remove('speech-score-active'))
    segmentEls.forEach(item => item.el.classList.remove('speech-score-active'))
  }
  function draw(next: ScorePlan | null): void {
    stop(); plan = next; gestureEls = []; segmentEls = []
    el.replaceChildren()
    const groups = names.map((name, i) => {
      const group = node('g', { 'data-row': i })
      const label = node('text', { x: 4, y: top + rowH * i + 19, class: 'speech-score-name' })
      label.textContent = name
      group.append(label, node('line', { x1: left, x2: right, y1: top + rowH * (i + 1), y2: top + rowH * (i + 1), class: 'speech-score-rule' }))
      el.append(group); return group
    })
    if (!next) {
      const message = node('text', { x: left + 8, y: 95, class: 'speech-score-empty' })
      const parts = t('Say something to see its gestures: which part of the mouth moves, when, and how the moves overlap.').split(' ')
      let line = '', y = 95
      for (const word of parts) {
        if ((line + ' ' + word).length > 65 && line) { const span = node('tspan', { x: left + 8, y }); span.textContent = line; message.append(span); y += 15; line = '' }
        line += (line ? ' ' : '') + word
      }
      const span = node('tspan', { x: left + 8, y }); span.textContent = line; message.append(span); el.append(message)
      return
    }
    const layout = scoreLayout(next)
    const originals = next.gestures.filter(g => g.targets.f0 === undefined && rowOf(g) >= 0)
    layout.gestures.forEach((g, i) => {
      const yb = top + rowH * (g.row + 1) - 3, yt = top + rowH * g.row + 7
      const x0 = x(g.rampIn), xa = x(g.start), xb = x(g.end), x1 = x(g.rampOut)
      const path = node('path', { d: `M ${x0} ${yb} L ${xa} ${yt} L ${xb} ${yt} L ${x1} ${yb} Z`, 'data-label': g.label, class: `speech-score-gesture${g.vowel ? ' speech-score-vowel' : ''}` })
      groups[g.row].append(path); gestureEls.push({ el: path, g: originals[i] })
      // as the site: only inside its own trapezoid
      if (g.label && g.label.length * 6 <= x1 - x0 - 6) {
        const label = node('text', { x: (xa + xb) / 2, y: yb - 4, 'text-anchor': 'middle', class: 'speech-score-gesture-label' })
        label.textContent = g.label; groups[g.row].append(label)
      }
    })
    if (layout.pitch.length) {
      const min = Math.min(...layout.pitch.map(p => p.f)) * 0.92, max = Math.max(...layout.pitch.map(p => p.f)) * 1.08
      const yb = bottom - 4, ya = top + 5 * rowH + 6
      const points = layout.pitch.map(p => [x(p.t), yb - (p.f - min) / Math.max(1, max - min) * (yb - ya)])
      groups[5].append(node('polyline', { points: points.map(p => p.join(',')).join(' '), class: 'speech-score-pitch' }))
      const last = points[points.length - 1], label = node('text', { x: Math.min(last[0] + 6, right - 38), y: last[1] + 3, class: 'speech-score-gesture-label' })
      label.textContent = `${Math.round(layout.pitch[layout.pitch.length - 1].f)} Hz`; groups[5].append(label)
    }
    let lastRight = -Infinity
    for (const s of layout.segments) {
      const mid = x((s.t0 + s.t1) / 2)
      if (mid - 6 < lastRight) continue
      lastRight = mid + 6
      const label = node('text', { x: mid, y: 218, 'text-anchor': 'middle', class: 'speech-score-segment' })
      label.textContent = s.ipa
      el.append(node('line', { x1: x(s.t0), x2: x(s.t0), y1: bottom + 2, y2: bottom + 6, class: 'speech-score-rule' }), label)
      segmentEls.push({ el: label, s })
    }
  }
  function play(startMs: number | null): void {
    stop()
    if (startMs === null || !plan) return
    head = node('line', { y1: top, y2: bottom, class: 'speech-score-playhead' }); el.append(head)
    const tick = (): void => {
      if (!el.isConnected || !plan) { stop(); return }
      const now = (performance.now() - startMs) / 1000
      if (now > plan.end) { stop(); return }
      head?.setAttribute('x1', String(x(now))); head?.setAttribute('x2', String(x(now)))
      gestureEls.forEach(({ el: path, g }) => path.classList.toggle('speech-score-active', activation(g, now) > 0.05))
      segmentEls.forEach(({ el: label, s }) => label.classList.toggle('speech-score-active', now >= s.t0 && now < s.t1))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }
  draw(null)
  return { el, draw, play }
}
