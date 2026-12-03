import { t } from '../../i18n/i18n'
import { liveEngine, onLiveEngine } from '../voice/voice-clips'
import './engine-load.css'

/** Live voice load and any persistent quality warning. Only the warning is announced: the load changes twice a second. */
export function engineLoadLine(): HTMLElement {
  const el = document.createElement('p')
  el.className = 'voice-engine-load'
  const meter = document.createElement('span')
  meter.className = 'voice-engine-load-meter'
  meter.title = t("Share of the audio thread's time the live voice takes")
  const message = document.createElement('span')
  message.className = 'voice-engine-load-message'
  message.setAttribute('role', 'status')
  el.append(meter, message)
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = onLiveEngine(tick)
  // every panel puts the line in the page as it builds it, so a line out of the page has been removed
  function tick(): void {
    if (!el.isConnected) return dispose()
    update()
  }
  function dispose(): void {
    stop()
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  const write = (node: HTMLElement, text: string): void => { if (node.textContent !== text) node.textContent = text }
  function update(): void {
    const { running, load, light, rate, overloaded } = liveEngine()
    const n = Math.round(load * 100)
    meter.hidden = !running
    write(meter, light ? t('Engine load {n} % · {rate} kHz', { n, rate: rate / 1000 }) : t('Engine load {n} %', { n }))
    write(message, overloaded
      ? t("This computer can't keep up, so live singing breaks up or goes silent. Plugging in, or closing other tabs, may help.")
      : light ? t("This computer couldn't keep up, so live singing now runs at a lighter {rate} kHz: a little duller. Reload the page to try full quality again.", { rate: rate / 1000 }) : '')
    el.hidden = !running && !light && !overloaded
    if (running && timer === undefined) timer = setInterval(tick, 500)
    else if (!running && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
  update()
  return el
}
