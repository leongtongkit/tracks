import { t, translateDom } from '../i18n/i18n'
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

translateDom()
const intro = document.querySelector<HTMLElement>('.fb-page > p')!
intro.innerHTML = t("Tell us what works, what doesn't, or what you'd like next. Add your email only if you'd like a reply. What we keep, and for how long, is on the {privacy}.", { privacy: `<a href="/privacy#feedback" data-track="feedback.privacy">${t('privacy page')}</a>` })

const from = cameFrom()
const form = buildFeedbackForm({
  source: 'page',
  where: 'page',
  path: from ?? location.pathname,
  onClose: () => (from ? history.back() : location.assign('/')),
})
document.querySelector('.fb-page')!.appendChild(form)
track('feedback_opened', { where: 'page' })
