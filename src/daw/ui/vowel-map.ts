// The vowel map, as on CHIMERA's site (VowelMap.tsx at 9ce7771), drawn Tracks' way: the body's
// calibrated vowels where it says them (F2 falling to the right, F1 rising downward, log scaled), a
// drag that moves the mouth between them, and a ring where the voice's mouth is now, with the
// nearest vowel and a short trail. Loaded only when its page is opened.

import { t } from '../../i18n/i18n'
import type { DawApp } from '../daw-app'
import type { VoicePatch } from '../project'
import { bodyMix } from '../voice/plan'
import { formantsOf, vowelCatalog } from '../voice/renderer'
import { voiceState } from '../voice/voice-state'
import { articForFormants, fromUV, nearestVowel, toUV, vowelPoints, type VowelCatalog, type VowelKey } from '../voice/vowel-space'

const W = 320, H = 220, PAD = 18
const SVG = 'http://www.w3.org/2000/svg'
const TRAIL_MS = 1500

let catalog: Promise<VowelCatalog> | null = null
// where the voice was lately, kept while the panel is rebuilt (the site's trail)
let trail: { F1: number; F2: number; t: number; body: string }[] = []
// the last formants worked out, so a rebuilt map draws its ring at once
let known: { key: string; formants: number[] } | null = null

const xy = (mix: { female: number; child: number }, F1: number, F2: number): { x: number; y: number } => {
  const { u, v } = toUV(mix, F1, F2)
  return { x: PAD + u * (W - 2 * PAD), y: PAD + v * (H - 2 * PAD) }
}

function mouthOf(voice: VoicePatch): Record<string, number> {
  const s = voiceState({ ...bodyMix(voice), breathiness: voice.breathiness, vibratoRate: voice.vibratoRate, brightness: voice.brightness, epilarynx: voice.epilarynx, play: voice.play })
  return { ...s.artic }
}

/** The voice with its mouth set to a point of the map (the tongue, jaw and lips; the rest kept). */
function withMouth(voice: VoicePatch, artic: Record<VowelKey, number>): Partial<VoicePatch> {
  return { play: { source: { ...voice.play?.source }, artic: { ...voice.play?.artic, ...artic } } }
}

export function buildVowelMap(app: DawApp, trackId: string): HTMLElement {
  const root = document.createElement('div')
  root.className = 'vowel-map'
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  svg.setAttribute('class', 'vowel-map-pad')
  svg.setAttribute('role', 'slider'); svg.setAttribute('tabindex', '0')
  svg.setAttribute('aria-label', t('Vowel map: drag to move the voice between vowels'))
  svg.dataset.track = 'voice.vowel_map'
  svg.style.touchAction = 'none'
  const guide = document.createElementNS(SVG, 'polygon')
  guide.setAttribute('class', 'vowel-map-guide')
  const glyphs = document.createElementNS(SVG, 'g')
  const path = document.createElementNS(SVG, 'g')
  const ring = document.createElementNS(SVG, 'circle')
  ring.setAttribute('r', '8'); ring.setAttribute('class', 'vowel-map-ring')
  const near = document.createElementNS(SVG, 'text')
  near.setAttribute('class', 'vowel-map-near')
  for (const [x, anchor, text] of [[W - 6, 'end', 'F2'], [4, 'start', 'F1']] as const) {
    const axis = document.createElementNS(SVG, 'text')
    axis.setAttribute('x', String(x)); axis.setAttribute('y', String(H - 5)); axis.setAttribute('text-anchor', anchor)
    axis.setAttribute('class', 'vowel-map-axis'); axis.textContent = text
    svg.append(axis)
  }
  svg.append(guide, glyphs, path, ring, near)
  const hint = document.createElement('p')
  hint.className = 'sampler-info'
  hint.textContent = t('Drag between the vowels. Hold a Play key or press Breathe to hear it.')
  root.append(svg, hint)

  const voice0 = app.track(trackId)?.voice
  if (!voice0) return root
  const mix = bodyMix(voice0)
  const bodyKey = `${mix.female},${mix.child}`
  let vowels: ReturnType<typeof vowelPoints> = []
  let neutral: Record<string, number> = {}
  let mouth = mouthOf(voice0)
  let point: { u: number; v: number } | null = null // where a drag or the keys put the mouth
  let asked = 0

  const drawRing = (fm: number[]): void => {
    if (fm.length < 2) { ring.style.display = near.style.display = 'none'; return }
    const p = xy(mix, fm[0], fm[1])
    ring.style.display = near.style.display = ''
    ring.setAttribute('cx', p.x.toFixed(1)); ring.setAttribute('cy', p.y.toFixed(1))
    const ipa = nearestVowel(vowels, fm[0], fm[1])
    near.textContent = ipa
    near.setAttribute('x', (p.x + 20).toFixed(1)); near.setAttribute('y', (p.y - 8).toFixed(1))
    for (const g of glyphs.children) (g as SVGElement).style.display = g.textContent === ipa ? 'none' : ''
    svg.setAttribute('aria-valuetext', t('Nearest vowel {ipa}', { ipa }))
    const now = performance.now()
    trail = trail.filter(p => p.body === bodyKey && now - p.t < TRAIL_MS)
    const last = trail.at(-1)
    if (!last || Math.abs(Math.log(last.F1 / fm[0])) + Math.abs(Math.log(last.F2 / fm[1])) > 0.004) trail.push({ F1: fm[0], F2: fm[1], t: now, body: bodyKey })
    fade()
  }
  // the trail fades over 1.5 s, drawn each frame while any of it is left
  let frame = 0
  const fade = (): void => {
    cancelAnimationFrame(frame)
    const now = performance.now()
    trail = trail.filter(p => now - p.t < TRAIL_MS)
    const segs: SVGLineElement[] = []
    for (let i = 1; i < trail.length; i++) {
      const a = xy(mix, trail[i - 1].F1, trail[i - 1].F2), b = xy(mix, trail[i].F1, trail[i].F2)
      const line = document.createElementNS(SVG, 'line')
      line.setAttribute('x1', a.x.toFixed(1)); line.setAttribute('y1', a.y.toFixed(1)); line.setAttribute('x2', b.x.toFixed(1)); line.setAttribute('y2', b.y.toFixed(1))
      line.setAttribute('opacity', (0.7 * (1 - (now - trail[i].t) / TRAIL_MS)).toFixed(2))
      segs.push(line)
    }
    path.replaceChildren(...segs)
    if (trail.length > 1 && svg.isConnected) frame = requestAnimationFrame(fade)
  }
  // the ring is where the engine says this mouth sounds; one question at a time, the newest wins
  const show = (): void => {
    const key = `${bodyKey}|${JSON.stringify(mouth)}`
    if (known?.key === key) return drawRing(known.formants)
    const n = ++asked
    void formantsOf(mix.female, mix.child, mouth).then(fm => {
      known = { key, formants: fm }
      if (n === asked && svg.isConnected) drawRing(fm)
    }).catch(() => { /* the map still works without the ring */ })
  }

  const aim = (u: number, v: number): Partial<VoicePatch> | null => {
    const voice = app.track(trackId)?.voice
    if (!voice || !vowels.length) return null
    point = { u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)) }
    const { F1, F2 } = fromUV(mix, point.u, point.v)
    const artic = articForFormants(vowels, neutral, F1, F2)
    mouth = { ...mouth, ...artic }
    show()
    return withMouth(voice, artic)
  }
  const fromPointer = (e: PointerEvent): Partial<VoicePatch> | null => {
    const r = svg.getBoundingClientRect()
    return aim(((e.clientX - r.left) / r.width * W - PAD) / (W - 2 * PAD), ((e.clientY - r.top) / r.height * H - PAD) / (H - 2 * PAD))
  }
  let held: Partial<VoicePatch> | null = null
  // while it moves, a held key or Breathe follows; letting go keeps the mouth in the song
  const preview = (patch: Partial<VoicePatch> | null): void => {
    const voice = app.track(trackId)?.voice
    if (patch && voice) { held = patch; app.previewVoice(trackId, { ...voice, ...patch }) }
  }
  svg.addEventListener('pointerdown', e => { svg.setPointerCapture(e.pointerId); preview(fromPointer(e)) })
  svg.addEventListener('pointermove', e => { if (svg.hasPointerCapture(e.pointerId)) preview(fromPointer(e)) })
  const finish = (e: PointerEvent): void => {
    if (!svg.hasPointerCapture(e.pointerId)) return
    svg.releasePointerCapture(e.pointerId)
    if (held) app.setVoice(trackId, held)
    held = null
  }
  svg.addEventListener('pointerup', finish); svg.addEventListener('pointercancel', finish)
  svg.addEventListener('keydown', e => {
    const step = 0.05
    const at = point ?? (known && known.formants.length >= 2 ? toUV(mix, known.formants[0], known.formants[1]) : { u: 0.5, v: 0.5 })
    const to = e.key === 'ArrowLeft' ? { u: at.u - step, v: at.v } : e.key === 'ArrowRight' ? { u: at.u + step, v: at.v }
      : e.key === 'ArrowUp' ? { u: at.u, v: at.v - step } : e.key === 'ArrowDown' ? { u: at.u, v: at.v + step } : null
    if (!to) return
    e.preventDefault()
    const patch = aim(to.u, to.v)
    if (!patch) return
    app.setVoice(trackId, patch)
    requestAnimationFrame(() => document.querySelector<SVGElement>('[data-track="voice.vowel_map"]')?.focus({ preventScroll: true }))
  })

  void (catalog ??= vowelCatalog()).then(c => {
    vowels = vowelPoints(c, mix)
    neutral = c.neutral
    const corners = [[300, 2500], [320, 850], [720, 1050], [780, 1650]].map(([f1, f2]) => xy(mix, f1, f2))
    guide.setAttribute('points', corners.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '))
    glyphs.replaceChildren(...vowels.map(v => {
      const p = xy(mix, v.F1, v.F2)
      const g = document.createElementNS(SVG, 'text')
      g.setAttribute('x', p.x.toFixed(1)); g.setAttribute('y', (p.y + 5).toFixed(1)); g.setAttribute('text-anchor', 'middle')
      g.setAttribute('class', 'vowel-map-vowel')
      g.textContent = v.ipa
      return g
    }))
    show()
  }, () => {
    catalog = null
    hint.textContent = t('The vowel map could not load. Please try again.')
  })
  return root
}
