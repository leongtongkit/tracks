import { t } from '../i18n/i18n'
import type { Rating, Topic } from './rules'

export interface Submission {
  source: 'button' | 'page' | 'leave'
  topic?: Topic
  response: string
  rating: Rating | null
  message: string
  email?: string
  path: string
  website: string // the hidden field; people leave it empty
}

/** Send to the site's own feedback store. Returns null when it arrived, or what to tell the person. */
export async function sendFeedback(s: Submission): Promise<string | null> {
  const body = { ...s, screen: `${screen.width}x${screen.height}` }
  if (!body.email) delete body.email
  try {
    const res = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (res.ok) return null
    const text = (await res.text()).trim()
    return /^text\/plain/.test(res.headers.get('content-type') || '') && text && text.length < 200 ? text : t('That could not be sent. Please try again.')
  } catch {
    return t("Couldn't reach Tracks. Check your connection and try again.")
  }
}
