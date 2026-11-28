// The /feedback page that site footers link to: the same form as the Feedback button, about the
// page the visitor came from.

import { track } from '../daw/analytics'
import { buildFeedbackForm } from './form'

function cameFrom(): string | null {
  try {
    const r = new URL(document.referrer)
    return r.origin === location.origin && r.pathname !== location.pathname ? r.pathname : null
  } catch {
    return null
  }
}

const from = cameFrom()
const form = buildFeedbackForm({
  source: 'page',
  where: 'page',
  path: from ?? location.pathname,
  onClose: () => (from ? history.back() : location.assign('/')),
})
document.querySelector('.fb-page')!.appendChild(form)
track('feedback_opened', { where: 'page' })
