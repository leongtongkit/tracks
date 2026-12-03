import { t } from '../../../i18n/i18n'
import type { DawApp } from '../../daw-app'
import { DuetStage } from './head-stage'
import { activeSyllable, getActiveShow, getShowVoice } from './duet-show'
import './duet.css'

export class ShowPanel {
  readonly el = document.createElement('section')
  private readonly heads: { head: ReturnType<DuetStage['addHead']>; entry: NonNullable<ReturnType<typeof getShowVoice>> }[] = []
  private frame: number | null = null
  constructor(private readonly app: DawApp) {
    this.el.style.overflow = 'auto'
    const hint = document.createElement('p')
    hint.textContent = t("Heads follow the show's telemetry; the notes stay editable.")
    const stageEl = document.createElement('div')
    this.el.append(hint, stageEl)
    const stage = new DuetStage(stageEl)
    for (const id of getActiveShow()?.trackIds ?? []) {
      const entry = getShowVoice(id)
      if (!entry) continue
      const head = stage.addHead({ name: entry.voice.name })
      head.setTrack(entry.tele)
      this.heads.push({ head, entry })
    }
  }
  update(): void {
    const seconds = this.app.transport.positionBeat() * 60 / this.app.project.bpm
    for (const { head, entry } of this.heads) head.update(seconds, activeSyllable(entry, seconds))
  }
  start(): void {
    if (this.frame !== null) return
    const tick = () => { this.update(); this.frame = requestAnimationFrame(tick) }
    this.update()
    this.frame = requestAnimationFrame(tick)
  }
  stop(): void { if (this.frame !== null) cancelAnimationFrame(this.frame); this.frame = null }
  destroy(): void { this.stop(); for (const { head } of this.heads) head.destroy(); this.el.remove() }
}
