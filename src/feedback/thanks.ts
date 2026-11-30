import { translateDom } from '../i18n/i18n'
import { ecommerce } from '../daw/analytics'
import { COFFEE_ITEM } from './coffee'

if (typeof document !== 'undefined') translateDom()

const KEY = 'tracks.coffee.v1'
export interface CoffeeOrder { id: string; quantity: number; value: number; currency: 'USD' }

export function validSessionId(id: string | null): id is string {
  return typeof id === 'string' && /^cs_(test|live)_[a-zA-Z0-9]+$/.test(id)
}

export function updateSeenList(raw: string | null, id: string): { seen: boolean; ids: string[] } {
  let ids: string[] = []
  try {
    const parsed: unknown = JSON.parse(raw || '[]')
    if (Array.isArray(parsed)) ids = parsed.filter((item): item is string => typeof item === 'string')
  } catch { /* start a new list */ }
  if (ids.includes(id)) return { seen: true, ids }
  return { seen: false, ids: [...ids, id].slice(-20) }
}

export function orderPayload(order: CoffeeOrder) {
  return { order_id: order.id, revenue: order.value, total: order.value, value: order.value, currency: 'USD', products: [{ ...COFFEE_ITEM, quantity: order.quantity }] }
}

async function lookup(id: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const response = await fetch(`/api/coffee/order?session=${encodeURIComponent(id)}`)
      if (response.status === 400) return
      if (response.status === 200) {
        const { order } = await response.json() as { order?: CoffeeOrder }
        if (!order || order.id !== id || !Number.isInteger(order.quantity) || order.quantity < 1 || !Number.isFinite(order.value) || order.value < 0 || order.currency !== 'USD') return
        const list = updateSeenList(localStorage.getItem(KEY), order.id)
        if (!list.seen) {
          localStorage.setItem(KEY, JSON.stringify(list.ids))
          ecommerce('Order Completed', orderPayload(order))
        }
        return
      }
    } catch { /* leave the thank-you page usable */ }
    if (attempt < 5) await new Promise(resolve => setTimeout(resolve, 2000))
  }
}

if (typeof window !== 'undefined') {
  try {
    const id = new URLSearchParams(window.location.search).get('session_id')
    if (validSessionId(id)) void lookup(id).catch(() => {})
  } catch { /* leave the thank-you page usable */ }
}
