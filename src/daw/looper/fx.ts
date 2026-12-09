// The looper's performance FX: a DJ filter per slot and on the master, and an
// A/B crossfader riding each slot's output. Live-only — nothing here is saved
// into the song; leaving looper mode unwires every node it made.

export interface FxEngineSurface {
  ctx(): BaseAudioContext | null
  channel(trackId: string): { insertLive(dj: BiquadFilterNode, xfade: GainNode): void; removeLive(): void } | undefined
  insertMasterLive(first: AudioNode | null, last?: AudioNode): void
}

interface SlotFx {
  lp: BiquadFilterNode
  hp: BiquadFilterNode
  xfade: GainNode
}

// one knob, centre neutral: left closes a low-pass, right opens a high-pass.
// Both filters stay "open" at the centre so the pass-through is transparent.
export function djFrequencies(t: number): { lp: number; hp: number } {
  const x = Math.max(0, Math.min(1, t))
  const lp = x >= 0.5 ? 20000 : 20000 * Math.pow(120 / 20000, (0.5 - x) * 2)
  const hp = x <= 0.5 ? 20 : 20 * Math.pow(8000 / 20, (x - 0.5) * 2)
  return { lp, hp }
}

export class LooperFx {
  private readonly slots = new Map<string, SlotFx>()
  private master: { lp: BiquadFilterNode; hp: BiquadFilterNode; input: GainNode } | null = null
  private readonly groups = new Map<string, 'A' | 'B'>()
  private crossfade = 0.5
  private readonly filter = new Map<string, number>()

  constructor(private readonly engine: FxEngineSurface) {}

  private makeDj(): { lp: BiquadFilterNode; hp: BiquadFilterNode } {
    const ctx = this.engine.ctx()!
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.Q.value = 0.71
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.Q.value = 0.71
    const { lp: l, hp: h } = djFrequencies(0.5)
    lp.frequency.value = l
    hp.frequency.value = h
    return { lp, hp }
  }

  /** wire live FX into a slot's channel (idempotent per slot) */
  engageSlot(trackId: string): void {
    const ctx = this.engine.ctx()
    if (!ctx || this.slots.has(trackId)) return
    const ch = this.engine.channel(trackId)
    if (!ch) return
    const { lp, hp } = this.makeDj()
    const xfade = ctx.createGain()
    lp.connect(hp)
    hp.connect(xfade)
    ch.insertLive(lp, xfade)
    this.slots.set(trackId, { lp, hp, xfade })
    this.applyCrossfade(trackId)
    const f = this.filter.get(trackId)
    if (f !== undefined) this.setSlotFilter(trackId, f)
  }

  /** wire the master DJ filter: input → low-pass → high-pass, in series */
  engageMaster(): void {
    const ctx = this.engine.ctx()
    if (!ctx || this.master) return
    const { lp, hp } = this.makeDj()
    const input = ctx.createGain()
    input.connect(lp)
    lp.connect(hp)
    this.engine.insertMasterLive(input, hp)
    this.master = { lp, hp, input }
    this.setMasterFilter(0.5)
  }

  /** re-apply wiring after channels were rebuilt (tracks added/removed) */
  reengage(trackIds: readonly string[]): void {
    for (const id of trackIds) this.engageSlot(id)
    for (const id of [...this.slots.keys()]) {
      if (!trackIds.includes(id)) this.slots.delete(id)
    }
  }

  disengage(): void {
    for (const [id] of this.slots) this.engine.channel(id)?.removeLive()
    this.slots.clear()
    if (this.master) this.engine.insertMasterLive(null)
    this.master = null
  }

  /** slot DJ filter, 0..1 (0.5 neutral). An engaged-but-absent slot remembers
   *  its value for when it engages. */
  setSlotFilter(trackId: string, t: number): void {
    this.filter.set(trackId, t)
    const fx = this.slots.get(trackId)
    if (!fx) return
    const { lp, hp } = djFrequencies(t)
    const ctx = this.engine.ctx()
    const now = ctx ? ctx.currentTime : 0
    fx.lp.frequency.setTargetAtTime(lp, now, 0.01)
    fx.hp.frequency.setTargetAtTime(hp, now, 0.01)
  }

  slotFilter(trackId: string): number {
    return this.filter.get(trackId) ?? 0.5
  }

  /** master DJ filter, 0..1 (0.5 neutral) */
  setMasterFilter(t: number): void {
    if (!this.master) return
    const { lp, hp } = djFrequencies(t)
    const ctx = this.engine.ctx()
    const now = ctx ? ctx.currentTime : 0
    this.master.lp.frequency.setTargetAtTime(lp, now, 0.01)
    this.master.hp.frequency.setTargetAtTime(hp, now, 0.01)
  }

  /** which crossfade group a slot rides (runtime-only choice) */
  setGroup(trackId: string, group: 'A' | 'B'): void {
    this.groups.set(trackId, group)
    this.applyCrossfade(trackId)
  }

  group(trackId: string): 'A' | 'B' {
    return this.groups.get(trackId) ?? 'A'
  }

  /** 0 = all A, 1 = all B, equal-power in between */
  setCrossfade(x: number): void {
    this.crossfade = Math.max(0, Math.min(1, x))
    for (const id of this.slots.keys()) this.applyCrossfade(id)
  }

  crossfadeValue(): number {
    return this.crossfade
  }

  private applyCrossfade(trackId: string): void {
    const fx = this.slots.get(trackId)
    if (!fx) return
    const a = Math.cos(this.crossfade * Math.PI / 2)
    const b = Math.sin(this.crossfade * Math.PI / 2)
    fx.xfade.gain.value = this.groups.get(trackId) === 'B' ? b : a
  }
}
