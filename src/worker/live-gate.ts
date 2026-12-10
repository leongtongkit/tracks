// Rate limit live room creation by IP address.

import { gateWindow } from './room-protocol'
const CREATE_LIMIT = 10 // rooms per IP per hour
interface Storage { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }
interface State { storage: Storage; blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> }
export class LiveGate {
  constructor(private state: State) {}
  async fetch(): Promise<Response> {
    return this.state.blockConcurrencyWhile(async () => {
      const now = Date.now()
      const entries = gateWindow((await this.state.storage.get<number[]>('requests')) ?? [], now)
      if (entries.length >= CREATE_LIMIT) return Response.json({ error: 'rate limit exceeded' }, { status: 429 })
      entries.push(now)
      await this.state.storage.put('requests', entries)
      return Response.json({ ok: true })
    })
  }
}
