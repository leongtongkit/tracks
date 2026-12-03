import type { TeleTrack } from '../../../show/tele'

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
  private track: TeleTrack | null = null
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

  setTrack(track: TeleTrack | null): void {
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
    const frame = this.track.frameAt(t)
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
}

export class DuetStage {
  readonly heads: DuetHead[] = []
  constructor(private readonly host: HTMLElement) { this.layout() }
  addHead(opts: { name: string }): DuetHead { const head = new DuetHead(this.host, opts); this.heads.push(head); return head }
  layout(): void { this.host.classList.add('duet-stage') }
}
