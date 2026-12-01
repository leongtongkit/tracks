type Method = 'key' | 'midi'

export class LiveKeysCounter {
  private counts: Record<Method, number> = { key: 0, midi: 0 }
  private last = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly now: () => number,
    private readonly later: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
    private readonly cancel: (timer: ReturnType<typeof setTimeout>) => void,
    private readonly send: (method: Method, count: number) => void,
  ) {}

  note(method: Method): void {
    try {
      this.counts[method]++
      this.last = this.now()
      if (this.timer !== undefined) this.cancel(this.timer)
      this.timer = this.later(() => this.check(), 20_000)
    } catch {
      // counting must never get in the way of playing
    }
  }

  private check(): void {
    const remaining = 20_000 - (this.now() - this.last)
    if (remaining > 0) this.timer = this.later(() => this.check(), remaining)
    else this.flush()
  }

  flush(): void {
    if (this.timer !== undefined) this.cancel(this.timer)
    this.timer = undefined
    for (const method of ['key', 'midi'] as const) {
      const count = this.counts[method]
      this.counts[method] = 0
      if (count) this.send(method, count)
    }
  }
}
