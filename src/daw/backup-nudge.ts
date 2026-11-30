const KEY = 'tracks.backupNudge.v1'
const IDLE_MS = 120_000
const THRESHOLD = 1200

type Entry = { s: number; shown?: true }
type Entries = Record<string, Entry>

export class BackupNudge {
  private entries: Entries = {}
  private id: string | null = null
  private last: number
  private changed: number | null = null
  private visible: boolean

  constructor(private storage: Pick<Storage, 'getItem' | 'setItem'>, now: number, visible: boolean, private show: () => void) {
    this.last = now
    this.visible = visible
    try {
      const raw: unknown = JSON.parse(storage.getItem(KEY) || '{}')
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [id, value] of Object.entries(raw).slice(-50)) {
          if (value && typeof value === 'object' && typeof value.s === 'number' && Number.isFinite(value.s) && value.s >= 0) {
            this.entries[id] = { s: value.s, ...(value.shown === true ? { shown: true as const } : {}) }
          }
        }
      }
    } catch { /* start fresh */ }
  }

  private persist(id: string, entry: Entry): void {
    delete this.entries[id]
    this.entries[id] = entry
    while (Object.keys(this.entries).length > 50) delete this.entries[Object.keys(this.entries)[0]]
    try { this.storage.setItem(KEY, JSON.stringify(this.entries)) } catch { /* storage unavailable */ }
  }

  tick(now: number, id: string | null, visible: boolean): void {
    if (this.id && this.visible && this.changed !== null) {
      const seconds = Math.max(0, Math.min(now, this.changed + IDLE_MS) - this.last) / 1000
      const entry = this.entries[this.id] ?? { s: 0 }
      if (!entry.shown && seconds > 0) {
        entry.s += seconds
        if (entry.s >= THRESHOLD && id === this.id) {
          entry.shown = true
          this.persist(this.id, entry)
          this.show()
        } else this.persist(this.id, entry)
      }
    }
    if (id !== this.id) this.changed = null
    this.id = id
    this.visible = visible
    this.last = now
    if (id && this.entries[id] && !this.entries[id].shown && this.entries[id].s >= THRESHOLD) {
      this.entries[id].shown = true
      this.persist(id, this.entries[id])
      this.show()
    }
  }

  change(now: number, id: string | null, visible: boolean): void {
    this.tick(now, id, visible)
    if (id) this.changed = now
  }

  save(now: number, id: string | null, visible: boolean): void {
    this.tick(now, id, visible)
    if (id && !this.entries[id]?.shown) this.persist(id, { s: 0 })
  }
}
