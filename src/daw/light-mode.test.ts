import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../ui/toast', () => ({ toast: vi.fn() }))
vi.mock('./midi-control', () => ({ midiInputs: () => [], setMidiInput: vi.fn() }))
vi.mock('./ui/mini-dial', () => ({ miniDial: () => document.createElement('div') }))

let stored: string | null
beforeEach(() => {
  vi.resetModules()
  stored = null
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => { stored = value },
  })
})
afterEach(() => vi.unstubAllGlobals())

async function setup() {
  const settingsModule = await import('./settings')
  const light = await import('./light-mode')
  const { toast } = await import('../ui/toast')
  vi.mocked(toast).mockClear()
  return { ...settingsModule, ...light, toast: vi.mocked(toast) }
}

describe('light mode', () => {
  it.each(['{}', '{"lightMode":"invalid"}'])('migrates %s to auto', async raw => {
    stored = raw
    expect((await setup()).settings.lightMode).toBe('auto')
  })

  it('uses the playback duration and threshold edges', async () => {
    const { shouldGoLight } = await setup()
    expect(shouldGoLight({ playSeconds: 9.9, dropouts: 3, slowFrames: 3 })).toBe(false)
    expect(shouldGoLight({ playSeconds: 10, dropouts: 2, slowFrames: 2 })).toBe(false)
    expect(shouldGoLight({ playSeconds: 10, dropouts: 3, slowFrames: 0 })).toBe(true)
    expect(shouldGoLight({ playSeconds: 10, dropouts: 0, slowFrames: 3 })).toBe(true)
  })

  it('switches automatically once and notifies listeners with one toast', async () => {
    const x = await setup()
    const listener = vi.fn()
    x.onLightChange(listener)
    const snapshot = { playSeconds: 10, dropouts: 3, slowFrames: 0 }
    x.consider(snapshot); x.consider(snapshot)
    expect(x.isLight()).toBe(true)
    expect(x.toast).toHaveBeenCalledOnce()
    expect(x.toast).toHaveBeenCalledWith('Light mode is on to keep playback smooth. You can turn it off in Settings.')
    expect(listener).toHaveBeenCalledOnce()
    expect(stored).toBeNull()
  })

  it.each(['off', 'on'] as const)('does not auto-switch when set to %s', async mode => {
    const x = await setup()
    x.settings.lightMode = mode
    const listener = vi.fn()
    x.onLightChange(listener)
    x.consider({ playSeconds: 10, dropouts: 3, slowFrames: 0 })
    expect(x.isLight()).toBe(mode === 'on')
    expect(x.toast).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  })

  it('limits frames only in light mode', async () => {
    const x = await setup()
    expect(x.frameDue(101, 100, 100)).toBe(true)
    x.settings.lightMode = 'on'
    expect(x.frameDue(199, 100, 100)).toBe(false)
    expect(x.frameDue(200, 100, 100)).toBe(true)
    x.settings.lightMode = 'off'
    expect(x.frameDue(101, 100, 100)).toBe(true)
  })

  it('saves the checkbox choice and reflects automatic activation', async () => {
    class Element {
      dataset: Record<string, string> = {}
      className = ''
      classList = { contains: () => true, toggle: () => {}, add: () => {} }
      children: Element[] = []
      checked = false
      listeners: Record<string, () => void> = {}
      appendChild(child: Element) { this.children.push(child); return child }
      append(...children: (Element | string)[]) { this.children.push(...children.filter((child): child is Element => child instanceof Element)) }
      addEventListener(name: string, fn: () => void) { this.listeners[name] = fn }
    }
    const body = new Element()
    vi.stubGlobal('document', { createElement: () => new Element(), body })
    const x = await setup()
    const { buildSettingsPanel } = await import('./ui/settings-panel')
    buildSettingsPanel({ applyAudioSettings: () => {} } as never)
    const find = (el: Element): Element | undefined => el.dataset.track === 'settings.light_mode' ? el : el.children.map(find).find(Boolean)
    const checkbox = find(body)!
    expect(checkbox.checked).toBe(false)
    x.consider({ playSeconds: 10, dropouts: 3, slowFrames: 0 })
    expect(checkbox.checked).toBe(true)
    checkbox.checked = false; checkbox.listeners.change()
    expect(JSON.parse(stored!).lightMode).toBe('off')
    checkbox.checked = true; checkbox.listeners.change()
    expect(JSON.parse(stored!).lightMode).toBe('on')
  })
})
