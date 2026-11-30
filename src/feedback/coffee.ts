import { track } from '../daw/analytics'

export const COFFEE_URL = 'https://buy.stripe.com/aFaeVcgQYdHS37C0iN3sI00'

export function coffeeLink(where: 'studio' | 'sheet' | 'site' | 'thanks', text = 'Buy the creator a coffee'): HTMLAnchorElement {
  const link = document.createElement('a')
  link.href = COFFEE_URL
  link.target = '_blank'
  link.rel = 'noopener'
  link.textContent = text
  link.addEventListener('click', () => track('coffee_click', { where }))
  return link
}
