import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as store from '../voice/voice-clips'
import { engineLoadLine } from './engine-load'

// The UI tests use a small document stub in the Node environment.
class ElementStub {
  children: ElementStub[] = []
  className = ''
  title = ''
  hidden = false
  isConnected = false
  attributes: Record<string, string> = {}
  writes = 0
  private text = ''
  get textContent(): string { return this.text }
  set textContent(value: string) { this.writes++; this.text = value }
  append(...children: ElementStub[]): void { this.children.push(...children) }
  setAttribute(name: string, value: string): void { this.attributes[name] = value }
}
let listeners = 0
let line: ElementStub
let meter: ElementStub
let message: ElementStub

beforeEach(() => {
  vi.useFakeTimers()
  store.setLiveEngine({ running: false, load: 0, rate: 48000, light: false, overloaded: false })
  const subscribe = store.onLiveEngine
  vi.spyOn(store, 'onLiveEngine').mockImplementation(fn => {
    listeners++
    const stop = subscribe(fn)
    return () => { listeners--; stop() }
  })
  vi.stubGlobal('document', { createElement: () => new ElementStub() })
  line = engineLoadLine() as unknown as ElementStub
  line.isConnected = true
  ;[meter, message] = line.children
})
afterEach(() => {
  line.isConnected = false
  store.setLiveEngine({ running: !store.liveEngine().running })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('engine load line', () => {
  it('starts hidden when there is nothing to show', () => {
    expect(line.hidden).toBe(true)
    expect(meter.hidden).toBe(true)
  })
  it('polls the load while running', () => {
    store.setLiveEngine({ running: true })
    store.setLiveEngine({ load: 0.34 })
    vi.advanceTimersByTime(500)
    expect(meter.textContent).toBe('Engine load 34 %')
    expect(line.hidden).toBe(false)
  })
  it('shows the rate and persistent light message, with overload taking precedence', () => {
    store.setLiveEngine({ running: true, load: 0.52, light: true, rate: 32000 })
    expect(meter.textContent).toBe('Engine load 52 % · 32 kHz')
    const lightMessage = "This computer couldn't keep up, so live singing now runs at a lighter 32 kHz: a little duller. Reload the page to try full quality again."
    expect(message.textContent).toBe(lightMessage)
    store.setLiveEngine({ overloaded: true })
    expect(message.textContent).toBe("This computer can't keep up, so live singing breaks up or goes silent. Plugging in, or closing other tabs, may help.")
    store.setLiveEngine({ overloaded: false })
    expect(message.textContent).toBe(lightMessage)
    store.setLiveEngine({ running: false })
    expect(meter.hidden).toBe(true)
    expect(line.hidden).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('stops polling when running stops', () => {
    store.setLiveEngine({ running: true })
    expect(vi.getTimerCount()).toBe(1)
    store.setLiveEngine({ running: false })
    expect(meter.hidden).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('unsubscribes on removal without further writes', () => {
    store.setLiveEngine({ running: true })
    expect(listeners).toBe(1)
    line.isConnected = false
    const writes = meter.writes + message.writes
    vi.advanceTimersByTime(500)
    expect(listeners).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    store.setLiveEngine({ overloaded: true })
    expect(meter.writes + message.writes).toBe(writes)
  })
})
