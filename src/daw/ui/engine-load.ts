import { t } from '../../i18n/i18n'
import { liveEngine, onLiveEngine } from '../voice/voice-clips'
import './engine-load.css'

/** Live voice load and any persistent quality warning. */
export function engineLoadLine(): HTMLElement {
  const el = document.createElement('p')
  el.className = 'voice-hint voice-engine-load'
  el.setAttribute('role', 'status')
  el.setAttribute('aria-live', 'polite')
  const meter = document.createElement('span')
  meter.className = 'voice-engine-load-meter'
  meter.title = t("Share of the audio thread's time the live voice takes")
  const message = document.createElement('span')
  message.className = 'voice-engine-load-message'
  el.append(meter, message)
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = onLiveEngine(() => {
    if (!el.isConnected) dispose()
    else update()
  })
  function dispose(): void {
    stop()
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  function update(): void {
    const { running, load, light, rate, overloaded } = liveEngine()
    const n = Math.round(load * 100)
    meter.hidden = !running
    meter.textContent = light
      ? t('Engine load {n} % · {rate} kHz', { n, rate: rate / 1000 })
      : t('Engine load {n} %', { n })
    message.textContent = overloaded
      ? t("This computer can't keep up, so live singing breaks up or goes silent. Plugging in, or closing other tabs, may help.")
      : light ? t("This computer couldn't keep up, so live singing now runs at a lighter {rate} kHz: a little duller. Reload the page to try full quality again.", { rate: rate / 1000 }) : ''
    message.hidden = !message.textContent
    el.hidden = !running && !light && !overloaded
    if (running && timer === undefined) {
      timer = setInterval(() => { if (!el.isConnected) dispose(); else update() }, 500)
    } else if (!running && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
  update()
  return el
}
