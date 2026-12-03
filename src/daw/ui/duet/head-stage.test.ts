import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TeleFrame, TeleTrack } from '../../../show/tele'
import { DuetStage } from './head-stage'

// DOM stub in the shape of src/daw/light-mode.test.ts.
class ElementStub {
  className = ''
  textContent: string | null = ''
  children: ElementStub[] = []
  parent: ElementStub | null = null
  attributes: Record<string, string> = {}
  classList = { add: (name: string) => { this.className = name } }
  setAttribute(key: string, value: string) { this.attributes[key] = value }
  appendChild(child: ElementStub) { child.parent = this; this.children.push(child); return child }
  append(...children: ElementStub[]) { children.forEach(child => this.appendChild(child)) }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this) }
  find(className: string): ElementStub | undefined {
    return this.className === className || this.attributes.class === className ? this : this.children.map(child => child.find(className)).find(Boolean)
  }
}
function frame(rms: number, f0: number): TeleFrame {
  return { phLen: 0, orLen: 0, velumPort: 0, f0, voicing: 1, pLung: 0, outRms: rms, rms,
    noiseLevel: 0, noiseNode: 0, gate: 1, clock: 0, artic: new Float32Array(3), phAreas: new Float32Array(0), orAreas: new Float32Array(0),
    pressureRms: new Float32Array(0), flow: new Float32Array(0), glottalArea: new Float32Array(0), glottalFlow: new Float32Array(0) }
}

afterEach(() => vi.unstubAllGlobals())
describe('duet heads', () => {
  it('animates the jaw with loudness, swaps syllables, resets on a seek and idles without a track', () => {
    vi.stubGlobal('document', { createElement: () => new ElementStub(), createElementNS: () => new ElementStub() })
    const host = new ElementStub()
    const stage = new DuetStage(host as unknown as HTMLElement)
    const first = stage.addHead({ name: 'Lower' }), second = stage.addHead({ name: 'Upper' })
    expect(stage.heads).toHaveLength(2)
    expect(host.className).toBe('duet-stage')
    const frames = [frame(0, 100), frame(0.25, 200), frame(0.5, 300)]
    let call = 0
    const track = { frameAt: () => frames[Math.min(2, call++)] } as unknown as TeleTrack
    first.setTrack(track)
    second.setTrack(track)
    const jaw = host.children[0].find('duet-head-jaw')!
    first.update(0, 'la'); const a = Number(jaw.attributes['data-openness'])
    first.update(0.4, 'do'); const b = Number(jaw.attributes['data-openness'])
    first.update(0.8, 're'); const c = Number(jaw.attributes['data-openness'])
    expect(a).toBeLessThan(b); expect(b).toBeLessThan(c)
    expect(host.children[0].find('duet-head-syllable')!.textContent).toBe('re')
    expect(host.children[0].find('duet-head-pitch')!.attributes.points.split(' ')).toHaveLength(3)
    // a jump in either direction is a seek: the trace empties and the jaw re-opens from closed
    first.update(0.1, 'la')
    expect(Number(jaw.attributes['data-openness'])).toBeLessThan(b)
    expect(host.children[0].find('duet-head-pitch')!.attributes.points.split(' ')).toHaveLength(1)
    second.setTrack(null)
    second.update(1, 'mi')
    expect(host.children[1].attributes['data-state']).toBe('idle')
    expect(host.children[1].find('duet-head-syllable')!.textContent).toBe('mi') // words show without telemetry
    expect(host.children[1].find('duet-head-jaw')!.attributes['data-openness']).toBe('0')
    first.destroy(); second.destroy()
    expect(host.children).toHaveLength(0)
  })
})
