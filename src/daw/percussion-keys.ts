// Computer-key layouts for percussion tracks. Drums and the 16-pad bank are not
// chromatic, so a piano mapping makes no sense — instead each key triggers a
// specific drum / pad (finger-drumming layout), and the editors label each pad
// with its key. Live keyboard input resolves codes through these.

import { DRUM_ORDER } from './instruments/drums'
import { PAD_BASE_PITCH, PAD_COUNT } from './project'

const stripCode = (code: string): string => code.replace('Key', '').replace('Digit', '')

// home row = the main drums, Q-row = the extras; aligned to DRUM_ORDER index
const DRUM_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU']

// Keys play by position (KeyboardEvent.code), so each pad is labelled with the letter printed on that key
// in the visitor's own layout: on AZERTY the Kick pad shows Q, the key in QWERTY's A spot. The browser's
// keyboard layout map gives the letters where it exists (Chrome, Edge); elsewhere the labels stay QWERTY.
// Digit keys keep their digit, which is printed on that key in every layout.
let layout: ReadonlyMap<string, string> | null = null
let loading: Promise<boolean> | null = null

function keyLabel(code: string): string {
  const printed = code.startsWith('Key') ? layout?.get(code) : undefined
  return printed && /^\p{L}$/u.test(printed) ? printed.toUpperCase() : stripCode(code)
}

type LayoutKeyboard = { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> }

// Reads the layout map once; true when it changed any pad's label (pads drawn before then relabel).
export function loadKeyLayout(): Promise<boolean> {
  loading ??= (async () => {
    const keyboard = (navigator as Navigator & { keyboard?: LayoutKeyboard }).keyboard
    if (!keyboard?.getLayoutMap) return false
    const codes = [...DRUM_CODES, ...PAD_CODES]
    const before = codes.map(keyLabel).join()
    try {
      layout = await keyboard.getLayoutMap()
    } catch {
      return false
    }
    return codes.map(keyLabel).join() !== before
  })()
  return loading
}

// label shown on DRUM_ORDER[i]'s pad
export const drumKeyLabel = (i: number): string => (i < DRUM_CODES.length ? keyLabel(DRUM_CODES[i]) : '')

export function drumKeyNote(code: string): number | undefined {
  const i = DRUM_CODES.indexOf(code)
  return i >= 0 && i < DRUM_ORDER.length ? DRUM_ORDER[i].pitch : undefined
}

// 4×4 MPC grid: bottom-left (Z) = pad 0 = MIDI 36, rows go up Z→A→Q→number row
const PAD_CODES = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'Digit1', 'Digit2', 'Digit3', 'Digit4']

// label shown on pad index i (0-based)
export const padKeyLabel = (i: number): string => (i < PAD_CODES.length ? keyLabel(PAD_CODES[i]) : '')

export function padKeyNote(code: string): number | undefined {
  const i = PAD_CODES.indexOf(code)
  return i >= 0 && i < PAD_COUNT ? PAD_BASE_PITCH + i : undefined
}
