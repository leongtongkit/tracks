import type { TeleFrame } from '../../../show/tele'

/** Where a head reads its voice: an imported show's telemetry, or a song's voice track (no frame between its clips). */
export interface HeadSource { frameAt(t: number): Pick<TeleFrame, 'artic' | 'rms' | 'f0'> | null }
const QUIET = { artic: new Float32Array(0), rms: 0, f0: 0 }

// The studio's own 2D singing head for duet playback: CHIMERA's per-voice telemetry
// (src/show/tele.ts at 9ce7771) drives the jaw and the pitch trace, one head per voice.
const NS = 'http://www.w3.org/2000/svg'
const clamp = (n: number) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0))

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
  return el
}

export class DuetHead {
  private readonly root: HTMLElement
  private readonly jaw: SVGElement
  private readonly trace: SVGElement
  private readonly syllable: HTMLElement
  private track: HeadSource | null = null
  private openness = 0
  private lastTime: number | null = null
  private pitch: { t: number; f0: number }[] = []

  constructor(host: HTMLElement, opts: { name: string }) {
    this.root = document.createElement('section'); this.root.className = 'duet-head'
    const name = document.createElement('div'); name.className = 'duet-head-name'; name.textContent = opts.name
    const art = svg('svg', { viewBox: '0 0 200 180', class: 'duet-head-art', 'aria-hidden': 'true' })
    const skull = svg('path', { class: 'duet-head-skull', d: 'M 112 130 C 76 135 49 110 51 72 C 53 32 84 13 116 23 C 140 30 151 48 148 66 L 160 83 L 147 87 L 146 100 L 133 103' })
    const eye = svg('circle', { class: 'duet-head-eye', cx: '132', cy: '67', r: '3' })
    this.jaw = svg('path', { class: 'duet-head-jaw', d: 'M 146 103 Q 137 125 112 130', 'data-openness': '0', transform: 'rotate(0 108 106)' })
    this.trace = svg('polyline', { class: 'duet-head-pitch', points: '' })
    art.append(skull, eye, this.jaw, svg('path', { class: 'duet-head-baseline', d: 'M 28 158 H 172' }), this.trace)
    this.syllable = document.createElement('div'); this.syllable.className = 'duet-head-syllable'
    this.root.append(name, art, this.syllable); host.appendChild(this.root)
    this.root.setAttribute('data-state', 'idle')
  }

  setTrack(track: HeadSource | null): void {
    this.track = track; this.reset()
    this.root.setAttribute('data-state', track ? 'active' : 'idle')
    if (!track) this.syllable.textContent = ''
  }

  // A jump in either direction is a seek: drop the animation history, like upstream's epoch bump.
  private reset(): void {
    this.lastTime = null; this.pitch = []; this.openness = 0
    this.jaw.setAttribute('transform', 'rotate(0 108 106)'); this.jaw.setAttribute('data-openness', '0')
    this.trace.setAttribute('points', '')
  }

  update(tSeconds: number, activeSyllable: string | null): void {
    // The syllable line is the words, not the telemetry: a voice without a .tele file still shows it.
    this.syllable.textContent = activeSyllable ?? ''
    if (!this.track) return
    const t = Number.isFinite(tSeconds) ? tSeconds : 0
    const frame = this.track.frameAt(t) ?? QUIET
    if (this.lastTime !== null && Math.abs(t - this.lastTime) > 0.5) this.reset()
    const dt = this.lastTime === null ? 0 : Math.max(0, t - this.lastTime)
    const channels = frame.artic.slice(0, 3)
    const mean = channels.length ? channels.reduce((sum, v) => sum + clamp(v), 0) / channels.length : 0
    const target = clamp(clamp(frame.rms * 8) * 0.7 + mean * 0.3)
    this.openness += (target - this.openness) * (1 - Math.exp(-dt / 0.09))
    this.jaw.setAttribute('transform', `rotate(${this.openness * 24} 108 106)`)
    this.jaw.setAttribute('data-openness', String(this.openness))
    if (this.lastTime === null || t > this.lastTime) this.pitch.push({ t, f0: frame.f0 })
    this.pitch = this.pitch.filter(p => p.t >= t - 1.5)
    this.trace.setAttribute('points', this.pitch.filter(p => p.f0 > 0 && Number.isFinite(p.f0)).map(p => `${28 + (p.t - (t - 1.5)) / 1.5 * 144},${155 - clamp(p.f0 / 800) * 22}`).join(' '))
    this.syllable.textContent = activeSyllable ?? ''
    this.lastTime = t
  }

  destroy(): void { this.root.remove() }

  // The recorded 9:16 video draws the same head on a canvas: same paths, colors and
  // state as the SVG above, so the file shows what the panel showed.
  drawPanel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, theme: Record<string, string>): void {
    ctx.fillStyle = theme.panel; ctx.fillRect(x, y, w, h)
    ctx.strokeStyle = theme.edge; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    ctx.fillStyle = theme.ink; ctx.font = '600 26px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
    ctx.fillText(this.root.querySelector('.duet-head-name')?.textContent ?? '', x + 24, y + 44)
    // 7 or more heads make (h - 190) negative: clamp so a crowded show draws tiny
    // heads instead of mirrored garbage (a negative scale flips both axes)
    const s = Math.max(0.2, Math.min(w * 0.7 / 200, (h - 190) / 180))
    const ax = x + (w - 200 * s) / 2, ay = y + 64
    ctx.save(); ctx.translate(ax, ay); ctx.scale(s, s)
    const skull = new Path2D('M 112 130 C 76 135 49 110 51 72 C 53 32 84 13 116 23 C 140 30 151 48 148 66 L 160 83 L 147 87 L 146 100 L 133 103')
    ctx.strokeStyle = theme.ink; ctx.lineWidth = 2.5; ctx.stroke(skull)
    ctx.beginPath(); ctx.arc(132, 67, 3, 0, Math.PI * 2); ctx.fillStyle = theme.ink; ctx.fill()
    ctx.save()
    ctx.translate(108, 106); ctx.rotate(this.openness * 24 * Math.PI / 180); ctx.translate(-108, -106)
    ctx.stroke(new Path2D('M 146 103 Q 137 125 112 130'))
    ctx.restore()
    ctx.strokeStyle = theme.edge; ctx.lineWidth = 1
    ctx.beginPath(); ctx.moveTo(28, 158); ctx.lineTo(172, 158); ctx.stroke()
    ctx.strokeStyle = theme.accent; ctx.lineWidth = 2
    ctx.beginPath()
    let drew = false
    for (const p of this.pitch) {
      if (!(p.f0 > 0) || !Number.isFinite(p.f0)) continue
      const px = 28 + (p.t - ((this.lastTime ?? p.t) - 1.5)) / 1.5 * 144
      const py = 155 - clamp(p.f0 / 800) * 22
      if (!drew) { ctx.moveTo(px, py); drew = true } else ctx.lineTo(px, py)
    }
    ctx.stroke()
    ctx.restore()
    ctx.fillStyle = theme.accent; ctx.font = '600 52px system-ui, sans-serif'; ctx.textAlign = 'center'
    ctx.fillText(this.syllable.textContent ?? '', x + w / 2, y + h - 40)
  }
}

export class DuetStage {
  readonly heads: DuetHead[] = []
  constructor(private readonly host: HTMLElement) { this.layout() }
  addHead(opts: { name: string }): DuetHead { const head = new DuetHead(this.host, opts); this.heads.push(head); return head }
  layout(): void { this.host.classList.add('duet-stage') }
}
