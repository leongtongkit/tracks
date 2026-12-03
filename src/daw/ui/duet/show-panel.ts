import { t } from '../../../i18n/i18n'
import type { DawApp } from '../../daw-app'
import { DuetStage } from './head-stage'
import { activeSyllable, getActiveShow, getShowVoice } from './duet-show'
import { ShowRecorder } from './show-video'
import './duet.css'

export class ShowPanel {
  readonly el = document.createElement('section')
  private readonly heads: { head: ReturnType<DuetStage['addHead']>; entry: NonNullable<ReturnType<typeof getShowVoice>> }[] = []
  private frame: number | null = null
  private recorder: ShowRecorder | null = null
  private readonly elapsed = document.createElement('span')
  private readonly recordBar = document.createElement('div')
  private readonly recordBtn: HTMLButtonElement
  private readonly cancelBtn: HTMLButtonElement
  private readonly saveBtn: HTMLButtonElement
  constructor(private readonly app: DawApp) {
    this.el.style.overflow = 'auto'
    const hint = document.createElement('p')
    hint.className = 'audio-hint duet-hint'
    hint.textContent = t('Each head sings its voice part; the notes stay editable.')
    const stageEl = document.createElement('div')
    this.recordBar.className = 'duet-record-bar'
    this.elapsed.className = 'duet-record-elapsed'
    this.elapsed.hidden = true
    const button = (label: string, id: string): HTMLButtonElement => {
      const b = document.createElement('button')
      b.type = 'button'; b.className = 'seg-btn'; b.dataset.track = id; b.textContent = label
      return b
    }
    this.recordBtn = button(t('Record video'), 'clip.show_record')
    this.cancelBtn = button(t('Cancel'), 'clip.show_cancel')
    this.saveBtn = button(t('Save'), 'clip.show_save')
    this.cancelBtn.hidden = true; this.saveBtn.hidden = true
    this.recordBtn.addEventListener('click', () => this.startRecording())
    this.cancelBtn.addEventListener('click', () => this.stopRecording(true))
    this.saveBtn.addEventListener('click', () => this.stopRecording(false))
    this.recordBar.append(this.recordBtn, this.elapsed, this.cancelBtn, this.saveBtn)
    this.el.append(hint, this.recordBar, stageEl)
    const stage = new DuetStage(stageEl)
    for (const id of getActiveShow()?.trackIds ?? []) {
      const entry = getShowVoice(id)
      if (!entry) continue
      const head = stage.addHead({ name: entry.voice.name })
      head.setTrack(entry.tele)
      this.heads.push({ head, entry })
    }
    this.recordBtn.disabled = this.heads.length === 0
  }
  private startRecording(): void {
    if (this.recorder?.active) return
    if (this.heads.length === 0) return // nothing to film: a show of telemetry-only voices
    this.app.ensureAudio()
    this.recorder = new ShowRecorder(this.app, (ctx, theme) => {
      const n = this.heads.length
      if (n === 0) return
      const h = 1280 / n
      for (let i = 0; i < n; i++) this.heads[i].head.drawPanel(ctx, 0, i * h, 720, h, theme)
    })
    if (!this.recorder.start()) {
      this.recorder = null
      this.elapsed.hidden = false
      this.elapsed.textContent = t('This browser cannot record video.')
      return
    }
    // the take runs from the top when idle, started only once the recorder holds, so
    // an unsupported browser never restarts the song for nothing
    if (!this.app.transport.playing) { this.app.transport.setPosition(0); this.app.transport.start() }
    this.recordBtn.hidden = true; this.cancelBtn.hidden = false; this.saveBtn.hidden = false; this.elapsed.hidden = false
  }
  private stopRecording(cancelled: boolean): void {
    // the recorder may already have died on its own (onerror): still clean it up
    if (!this.recorder) { this.resetBar(); return }
    if (cancelled) this.recorder.cancel(); else this.recorder.save()
    this.resetBar()
  }
  private resetBar(): void {
    this.recordBtn.hidden = false; this.cancelBtn.hidden = true; this.saveBtn.hidden = true; this.elapsed.hidden = true
    this.elapsed.textContent = ''
  }
  update(): void {
    const seconds = this.app.transport.positionBeat() * 60 / this.app.project.bpm
    for (const { head, entry } of this.heads) head.update(seconds, activeSyllable(entry, seconds))
    if (this.recorder?.active) this.elapsed.textContent = `${Math.floor((performance.now() - this.recorder.startedAt) / 1000)}s`
  }
  start(): void {
    if (this.frame !== null) return
    const tick = () => { this.update(); this.frame = requestAnimationFrame(tick) }
    this.update()
    this.frame = requestAnimationFrame(tick)
  }
  // leaving the Show tab (or tearing the panel down) also ends any take: a hidden
  // panel would record a frozen frame over moving audio
  stop(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    if (this.recorder?.active) this.stopRecording(true)
  }
  destroy(): void { this.stop(); this.stopRecording(true); for (const { head } of this.heads) head.destroy(); this.el.remove() }
}
