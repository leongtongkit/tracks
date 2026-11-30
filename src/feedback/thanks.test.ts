import { describe, expect, test } from 'vitest'
import { orderPayload, updateSeenList, validSessionId } from './thanks'

describe('coffee orders', () => {
  test('accepts Stripe session ids only', () => {
    expect(validSessionId('cs_test_abc12345')).toBe(true)
    expect(validSessionId('cs_live_abc12345')).toBe(true)
    for (const id of [null, '', 'cs_test_', 'cs_test_a/b', 'other']) expect(validSessionId(id)).toBe(false)
  })
  test('remembers at most 20 ids and tolerates malformed storage', () => {
    expect(updateSeenList('{', 'new')).toEqual({ seen: false, ids: ['new'] })
    expect(updateSeenList('["old"]', 'old')).toEqual({ seen: true, ids: ['old'] })
    const ids = Array.from({ length: 20 }, (_, i) => String(i))
    expect(updateSeenList(JSON.stringify(ids), 'new').ids).toEqual([...ids.slice(1), 'new'])
  })
  test('builds the purchase with the order quantity and value', () => {
    expect(orderPayload({ id: 'cs_test_abc12345', quantity: 2, value: 10, currency: 'USD' })).toEqual({
      order_id: 'cs_test_abc12345', revenue: 10, total: 10, value: 10, currency: 'USD',
      products: [{ product_id: 'coffee', sku: 'coffee', name: 'Coffee for the creator', price: 5, quantity: 2 }],
    })
  })
})
