// Feedback: what the form checks before sending, and when the "how was it?" prompt may appear as
// someone leaves the studio. Kept free of the page so the rules can be tested on their own.

export const MAX_MESSAGE = 2000 // the server refuses longer (feedback-api.js)
export const LEAVE_AFTER_MS = 3 * 60_000 // at least 3 minutes on the page
export const PROMPT_GAP_MS = 90 * 24 * 3600_000 // shown at most once in 90 days
export const FEEDBACK_KEY = 'tracks.feedback.v1'

export type Topic = 'broken' | 'feature' | 'easier' | 'other'
export const WELCOME_VERSION = 1
export const WELCOME_KEY = 'tracks.welcome.v1'
export const SEEN_KEY = 'tracks.seen.v1'
export const RETURN_AFTER_MS = 30 * 60_000

export function isReturning({ seenAt, tipSeen, now }: { seenAt: number | null; tipSeen: boolean; now: number }): boolean {
  return seenAt === null ? tipSeen : Number.isFinite(seenAt) && now - seenAt >= RETURN_AFTER_MS
}

export interface WelcomeState { where: string; returning: boolean; shownVersion: number; version: number; now: number; memory: FeedbackMemory; leaveShown: boolean }
export function mayShowWelcome(s: WelcomeState): boolean {
  return (s.where === 'studio' || s.where === 'sheet') && s.returning && s.shownVersion < s.version && !s.leaveShown && (s.memory.sent === undefined || s.now - s.memory.sent >= 30 * 24 * 3600_000)
}

export type Rating = 'bad' | 'ok' | 'good'
export const FACES: readonly [Rating, string, string][] = [
  ['bad', '🙁', 'Bad'],
  ['ok', '😐', 'OK'],
  ['good', '🙂', 'Good'],
]

/** What this browser remembers: when feedback was last sent and when the prompt was last shown. */
export interface FeedbackMemory {
  sent?: number
  prompted?: number
}

type Store = Pick<Storage, 'getItem' | 'setItem'>

export function readMemory(storage: Pick<Storage, 'getItem'>): FeedbackMemory {
  try {
    const m = JSON.parse(storage.getItem(FEEDBACK_KEY) || '{}')
    return {
      sent: typeof m?.sent === 'number' ? m.sent : undefined,
      prompted: typeof m?.prompted === 'number' ? m.prompted : undefined,
    }
  } catch {
    return {}
  }
}

export function remember(storage: Store, patch: FeedbackMemory): void {
  try {
    storage.setItem(FEEDBACK_KEY, JSON.stringify({ ...readMemory(storage), ...patch }))
  } catch {
    /* storage blocked: the prompt still shows only once in this visit */
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The form's own check, before anything is sent. Returns what to tell the person, or null. */
export function checkMessage(message: string, email: string): string | null {
  const m = message.trim()
  if (!m) return 'Please write a message.'
  if (m.length > MAX_MESSAGE) return `Please keep your message under ${MAX_MESSAGE} characters.`
  const e = email.trim()
  if (e && (e.length > 254 || !EMAIL.test(e))) return "That email address doesn't look right."
  return null
}

export interface LeaveState {
  now: number
  startedAt: number // when this visit to the page began
  used: boolean // an edit or a play in this visit
  desktop: boolean
  welcomeShown?: boolean
  memory: FeedbackMemory
}

/** The prompt shows only to a desktop visitor who has really used the page, once in 90 days, and
 * never to someone who already sent feedback. */
export function mayPromptOnLeave(s: LeaveState): boolean {
  if (s.welcomeShown || !s.desktop || !s.used) return false
  if (s.now - s.startedAt < LEAVE_AFTER_MS) return false
  if (s.memory.sent !== undefined) return false
  if (s.memory.prompted !== undefined && s.now - s.memory.prompted < PROMPT_GAP_MS) return false
  return true
}

export interface DeviceInfo {
  matches: (query: string) => boolean
  userAgent: string
  maxTouchPoints: number
  width: number
}

/** A mouse-driven computer: never a phone or a tablet, even one asking for the desktop site. */
export function isDesktop(d: DeviceInfo): boolean {
  if (!d.matches('(hover: hover) and (pointer: fine)') || d.matches('(any-pointer: coarse)')) return false
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(d.userAgent)) return false
  if (/Macintosh/.test(d.userAgent) && d.maxTouchPoints > 1) return false // an iPad
  return d.width >= 900
}

/** The mouse left through the top of the window, toward the tabs and the close button. */
export function leftThroughTop(e: Pick<MouseEvent, 'relatedTarget' | 'clientY'>): boolean {
  return !e.relatedTarget && e.clientY <= 10
}
