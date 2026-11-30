// The form's own check, and every rule for the leaving prompt.
import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_KEY,
  LEAVE_AFTER_MS,
  MAX_MESSAGE,
  PROMPT_GAP_MS,
  checkMessage,
  isDesktop,
  isReturning,
  leftThroughTop,
  mayPromptOnLeave,
  readMemory,
  remember,
  type LeaveState,
} from '../../src/feedback/rules'
import { MAX_MESSAGE as SERVER_MAX } from '../../feedback-api.js'

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data }
}

describe('form validation (in the browser)', () => {
  it('needs a message', () => {
    expect(checkMessage('', '')).toBe('Please write a message.')
    expect(checkMessage('   \n ', '')).toBe('Please write a message.')
  })
  it('takes up to 2000 characters, the same limit as the server', () => {
    expect(SERVER_MAX).toBe(MAX_MESSAGE)
    expect(checkMessage('x'.repeat(MAX_MESSAGE), '')).toBeNull()
    expect(checkMessage('x'.repeat(MAX_MESSAGE + 1), '')).toBe('Please keep your message under 2000 characters.')
  })
  it('the email is optional, but must look like one', () => {
    expect(checkMessage('hi', '')).toBeNull()
    expect(checkMessage('hi', 'me@example.com')).toBeNull()
    expect(checkMessage('hi', 'me at example')).toBe("That email address doesn't look right.")
  })
})

const NOW = Date.UTC(2026, 10, 29, 12)
const ready: LeaveState = { now: NOW, startedAt: NOW - LEAVE_AFTER_MS, used: true, desktop: true, memory: {} }

describe('leaving prompt rules', () => {
  it('shows after 3 minutes and an edit or play, on a desktop, to someone not asked before', () => {
    expect(mayPromptOnLeave(ready)).toBe(true)
  })
  it('not before 3 minutes on the page', () => {
    expect(mayPromptOnLeave({ ...ready, startedAt: NOW - LEAVE_AFTER_MS + 1000 })).toBe(false)
  })
  it('not before an edit or a play', () => {
    expect(mayPromptOnLeave({ ...ready, used: false })).toBe(false)
    expect(mayPromptOnLeave({ ...ready, used: false, startedAt: NOW - 60 * 60_000 })).toBe(false)
  })
  it('not on phones or tablets', () => {
    expect(mayPromptOnLeave({ ...ready, desktop: false })).toBe(false)
  })
  it('not twice inside 90 days', () => {
    expect(mayPromptOnLeave({ ...ready, memory: { prompted: NOW - 1000 } })).toBe(false)
    expect(mayPromptOnLeave({ ...ready, memory: { prompted: NOW - PROMPT_GAP_MS + 60_000 } })).toBe(false)
    expect(mayPromptOnLeave({ ...ready, memory: { prompted: NOW - PROMPT_GAP_MS } })).toBe(true)
  })
  it('never after feedback was sent with the button', () => {
    expect(mayPromptOnLeave({ ...ready, memory: { sent: NOW - 400 * 24 * 3600_000 } })).toBe(false)
  })
})

describe('what the browser remembers', () => {
  it('keeps when the prompt showed and when feedback was sent, under one key', () => {
    const store = memoryStore()
    remember(store, { prompted: 5 })
    remember(store, { sent: 9 })
    expect(JSON.parse(store.data.get(FEEDBACK_KEY)!)).toEqual({ prompted: 5, sent: 9 })
    expect(readMemory(store)).toEqual({ prompted: 5, sent: 9 })
  })
  it('treats damaged or missing data as nothing remembered', () => {
    expect(readMemory(memoryStore())).toEqual({})
    expect(readMemory(memoryStore({ [FEEDBACK_KEY]: '{oops' }))).toEqual({})
    expect(readMemory(memoryStore({ [FEEDBACK_KEY]: '{"sent":"yes"}' }))).toEqual({})
  })
  it('a browser that refuses storage does not break the page', () => {
    const blocked = { getItem: () => null, setItem: () => { throw new Error('blocked') } }
    expect(() => remember(blocked, { prompted: 1 })).not.toThrow()
  })
})

describe('which devices count as desktop', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36'
  const mouse = (q: string) => q === '(hover: hover) and (pointer: fine)'
  it('a computer with a mouse', () => {
    expect(isDesktop({ matches: mouse, userAgent: mac, maxTouchPoints: 0, width: 1280 })).toBe(true)
  })
  it('not a phone', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
    expect(isDesktop({ matches: q => q === '(any-pointer: coarse)', userAgent: iphone, maxTouchPoints: 5, width: 390 })).toBe(false)
    const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36'
    expect(isDesktop({ matches: mouse, userAgent: android, maxTouchPoints: 5, width: 1280 })).toBe(false)
  })
  it('not a tablet, even one asking for the desktop site or with a trackpad', () => {
    expect(isDesktop({ matches: mouse, userAgent: mac, maxTouchPoints: 5, width: 1180 })).toBe(false)
    expect(isDesktop({ matches: q => mouse(q) || q === '(any-pointer: coarse)', userAgent: mac, maxTouchPoints: 0, width: 1180 })).toBe(false)
  })
  it('not a narrow window', () => {
    expect(isDesktop({ matches: mouse, userAgent: mac, maxTouchPoints: 0, width: 700 })).toBe(false)
  })
})

describe('leaving through the top of the window', () => {
  it('counts only the mouse leaving the page upward', () => {
    expect(leftThroughTop({ relatedTarget: null, clientY: -3 })).toBe(true)
    expect(leftThroughTop({ relatedTarget: null, clientY: 400 })).toBe(false)
    expect(leftThroughTop({ relatedTarget: {} as EventTarget, clientY: 0 })).toBe(false)
  })
})

describe('welcome card rules', () => {
  it('recognizes returning visitors by their first visit or legacy tip', () => {
    const state = { seenAt: null, tipSeen: false, now: NOW }
    expect(isReturning(state)).toBe(false)
    expect(isReturning({ ...state, seenAt: NOW - 5 * 60_000 })).toBe(false)
    expect(isReturning({ ...state, seenAt: NOW - 2 * 24 * 3600_000 })).toBe(true)
    expect(isReturning({ ...state, tipSeen: true })).toBe(true)
    expect(isReturning({ ...state, seenAt: NOW - 5 * 60_000, tipSeen: true })).toBe(false)
    expect(isReturning({ ...state, seenAt: Number('garbage') })).toBe(false)
  })
  it('only shows to returning studio and sheet visitors for a new version', async () => {
    const { mayShowWelcome } = await import('../../src/feedback/rules')
    const state = { where: 'studio', returning: true, shownVersion: 0, version: 1, now: NOW, memory: {}, leaveShown: false }
    expect(mayShowWelcome(state)).toBe(true)
    expect(mayShowWelcome({ ...state, where: 'sheet' })).toBe(true)
    expect(mayShowWelcome({ ...state, where: 'site' })).toBe(false)
    expect(mayShowWelcome({ ...state, returning: false })).toBe(false)
    expect(mayShowWelcome({ ...state, shownVersion: 1 })).toBe(false)
    expect(mayShowWelcome({ ...state, shownVersion: 1, version: 2 })).toBe(true)
    expect(mayShowWelcome({ ...state, memory: { sent: NOW - 1000 } })).toBe(false)
    expect(mayShowWelcome({ ...state, memory: { sent: NOW - 31 * 24 * 3600_000 } })).toBe(true)
    expect(mayShowWelcome({ ...state, leaveShown: true })).toBe(false)
    expect(mayPromptOnLeave({ ...ready, welcomeShown: true })).toBe(false)
  })
})
