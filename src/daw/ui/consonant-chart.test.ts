import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildConsonantChart, CHART, MANNER_NAMES, MANNERS } from './consonant-chart'

const CHART_EXPECTED: [string, (string | null)[][]][] = [
  ["Plosive", [["p", "b"], [null, null], [null, null], ["t", "d"], [null, null], ["ʈ", "ɖ"], ["c", "ɟ"], ["k", "g"], ["q", "ɢ"], [null, null], ["ʔ", null]]],
  ["Nasal", [[null, "m"], [null, "ɱ"], [null, null], [null, "n"], [null, null], [null, "ɳ"], [null, "ɲ"], [null, "ŋ"], [null, "ɴ"], [null, null], [null, null]]],
  ["Trill", [[null, "ʙ"], [null, null], [null, null], [null, "r"], [null, null], [null, null], [null, null], [null, null], [null, "ʀ"], [null, null], [null, null]]],
  ["Tap", [[null, null], [null, null], [null, null], [null, "ɾ"], [null, null], [null, "ɽ"], [null, null], [null, null], [null, null], [null, null], [null, null]]],
  ["Fricative", [["ɸ", "β"], ["f", "v"], ["θ", "ð"], ["s", "z"], ["ʃ", "ʒ"], ["ʂ", "ʐ"], ["ç", "ʝ"], ["x", "ɣ"], ["χ", "ʁ"], ["ħ", "ʕ"], ["h", "ɦ"]]],
  ["Lateral fricative", [[null, null], [null, null], [null, null], ["ɬ", "ɮ"], [null, null], [null, null], [null, null], [null, null], [null, null], [null, null], [null, null]]],
  ["Approximant", [[null, null], [null, "ʋ"], [null, null], [null, "ɹ"], [null, null], [null, "ɻ"], [null, "j"], [null, "ɰ"], [null, null], [null, null], [null, null]]],
  ["Lateral", [[null, null], [null, null], [null, null], [null, "l"], [null, null], [null, "ɭ"], [null, "ʎ"], [null, null], [null, null], [null, null], [null, null]]],
];

class ElementStub {
  children: ElementStub[] = []
  dataset: Record<string, string> = {}
  attributes: Record<string, string> = {}
  className = ''
  textContent: string | null = ''
  title = ''
  scope = ''
  type = ''
  isConnected = true
  listeners: Record<string, () => void> = {}
  classList = { add: (..._names: string[]) => {}, toggle: (_name: string, _on: boolean) => {} }
  constructor(public tag: string) {}
  append(...children: ElementStub[]): void { this.children.push(...children) }
  setAttribute(name: string, value: string): void { this.attributes[name] = value }
  addEventListener(name: string, fn: () => void): void { this.listeners[name] = fn }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('consonant chart', () => {
  it('keeps the upstream cells and button order, and starts with ɑ', () => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { createElement: (tag: string) => new ElementStub(tag) })
    const onPad = vi.fn()
    const chart = buildConsonantChart({ onPad, sounding: () => null }) as unknown as ElementStub
    const [label, chooser, wrap] = chart.children
    expect(label.textContent).toBe('Between two vowels')
    expect(chooser.children.map(b => b.textContent)).toEqual(['ɑ', 'i', 'u', 'ə'])
    expect(chooser.children.map(b => b.attributes['aria-pressed'])).toEqual(['true', 'false', 'false', 'false'])
    const rows = wrap.children[0].children[1].children
    const cells = rows.map(row => row.children.slice(1).map(cell => cell.children.map(child => child.textContent || null)))
    expect(CHART).toEqual(CHART_EXPECTED)
    expect(cells).toEqual(CHART_EXPECTED.map(([, pairs]) => pairs))
    const symbols = cells.flat(2).filter(Boolean)
    expect(symbols).toHaveLength(57)
    expect(symbols).toEqual(CHART_EXPECTED.flatMap(([, pairs]) => pairs.flat().filter(Boolean)))
    rows[0].children[1].children[0].listeners.click()
    expect(onPad).toHaveBeenCalledWith('p', 'ɑ')
  })

  it('marks every row name for translation', () => {
    expect(MANNER_NAMES).toEqual(CHART.map(([manner]) => manner))
    expect(Object.keys(MANNERS).every(m => MANNER_NAMES.includes(m))).toBe(true)
  })
})
