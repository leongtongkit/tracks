import { afterEach, expect, it, vi } from 'vitest'
import { DuetHead } from './head-stage'
import { DuetShow } from './duet-show'
import type { DawApp } from '../../daw-app'
import { wavBytes } from '../../../show/testdata'
import { ShowPanel } from './show-panel'

class ElementStub {
  style = { overflow: '' }; className = ''; textContent: string | null = ''; children: ElementStub[] = []; parent: ElementStub | null = null
  dataset: Record<string, string> = {}; type = ''; hidden = false
  classList = { add: (name: string) => { this.className = name } }
  setAttribute() {}
  addEventListener() {}
  appendChild(child: ElementStub) { child.parent = this; this.children.push(child); return child }
  append(...children: ElementStub[]) { children.forEach(child => this.appendChild(child)) }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this) }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('renders the registered head, updates its syllable and cancels animation on destroy', async () => {
  vi.stubGlobal('document', { createElement: () => new ElementStub(), createElementNS: () => new ElementStub() })
  const request = vi.fn(() => 7), cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', request); vi.stubGlobal('cancelAnimationFrame', cancel)
  const tracks: { id: string; name: string; clips: unknown[] }[] = []
  const app = {
    project: { bpm: 120 }, transport: { positionBeat: () => 0.2 }, setBpm: () => {},
    addTrack: (kind: string) => { const track = { id: String(tracks.length), name: '', clips: kind === 'voice' ? [{}] : [] }; tracks.push(track); return track },
    setMixer: () => {}, importAudioFile: async () => ({}), emit: () => {},
  } as unknown as DawApp
  const json = (name: string, value: unknown) => new File([JSON.stringify(value)], name)
  await DuetShow.open(app, [json('show.json', { title: 'T', audio: 'a', voices: [{ name: 'Singer', melody: 'm' }] }),
    json('m', { bpm: 120, t0: 0, lyrics: 'la', notes: [[60, 1]], syllables: [{ text: 'la', wordEnd: true }] }), new File([wavBytes(8000, 1)], 'a')])
  const update = vi.spyOn(DuetHead.prototype, 'update')
  const panel = new ShowPanel(app)
  const el = panel.el as unknown as ElementStub
  expect(el.children[2].children).toHaveLength(1)
  const bar = el.children[1]
  expect(bar.children.map(b => `${b.dataset.track}:${b.hidden}`)).toEqual(['clip.show_record:false', 'undefined:true', 'clip.show_cancel:true', 'clip.show_save:true'])
  panel.start()
  expect(update).toHaveBeenCalledWith(0.1, 'la')
  expect(request).toHaveBeenCalledTimes(1)
  panel.destroy()
  expect(cancel).toHaveBeenCalledWith(7)
})
