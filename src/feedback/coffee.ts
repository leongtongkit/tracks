import { ecommerce } from '../daw/analytics'

export const COFFEE_ITEM = { product_id: 'coffee', sku: 'coffee', name: 'Coffee for the creator', price: 5, quantity: 1 }

export const COFFEE_URL = 'https://buy.stripe.com/aFaeVcgQYdHS37C0iN3sI00'

export function coffeeLink(where: 'studio' | 'sheet' | 'site' | 'thanks', text = 'Buy the creator a coffee'): HTMLAnchorElement {
  const link = document.createElement('a')
  link.dataset.track = 'feedback.coffee'
  link.href = COFFEE_URL
  link.target = '_blank'
  link.rel = 'noopener'
  link.textContent = text
  link.addEventListener('click', () => ecommerce('Checkout Started', { value: 5, currency: 'USD', where, products: [COFFEE_ITEM] }))
  return link
}
