// Watches for a desktop visitor heading for the tab bar or the close button, and then (only after
// real use, at most once in 90 days, never after they sent feedback) shows the small "how was it?"
// card. Only the studio and the sheet music editor start this. The card itself loads on demand.

import { track } from '../daw/analytics'
import { startWelcome, visit } from './welcome'
import { isDesktop, leftThroughTop, mayPromptOnLeave, readMemory, remember } from './rules'

export interface LeaveWatch {
  /** an edit or a play: the visit counts as real use from now on */
  markUsed(): void
}

export function watchLeave(where: 'studio' | 'sheet'): LeaveWatch {
  const startedAt = Date.now()
  startWelcome(where)
  let used = false
  const onOut = (e: MouseEvent): void => {
    if (!leftThroughTop(e) || document.querySelector('dialog[open]')) return
    const desktop = isDesktop({ matches: q => matchMedia(q).matches, userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, width: innerWidth })
    let memory
    try {
      memory = readMemory(localStorage)
    } catch {
      memory = {}
    }
    if (!mayPromptOnLeave({ now: Date.now(), startedAt, used, desktop, memory, welcomeShown: visit.welcomeShown })) return
    document.removeEventListener('mouseout', onOut)
    try {
      remember(localStorage, { prompted: Date.now() })
    } catch {
      /* storage blocked */
    }
    visit.leaveShown = true
    track('leave_prompt_shown', { where })
    void import('./prompt').then(m => m.showLeavePrompt(where)).catch(() => {})
  }
  document.addEventListener('mouseout', onOut)
  return { markUsed: () => (used = true) }
}
