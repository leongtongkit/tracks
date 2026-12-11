import { t } from './i18n/i18n'
// Phone gate for the apps (studio + synth). Tablets and larger are allowed —
// only true phones get the "use a bigger screen" message. We gate on a coarse
// pointer AND a small physical screen (min side < 600 CSS px): every iPhone /
// Android phone fails it; every iPad / tablet / desktop passes. Using
// screen.* (not window.inner*) means a small desktop browser window is never
// mistaken for a phone.

import { installUiTracking } from './daw/ui-tracking'
import { track } from './daw/analytics'

export function isPhone(): boolean {
  try {
    const coarse = window.matchMedia('(pointer: coarse)').matches
    const minSide = Math.min(window.screen.width, window.screen.height)
    return coarse && minSide < 600
  } catch {
    return false
  }
}

// A saved song file (".tracks.json") holds everything a set needs — the phone
// plays it straight from the person's own Drive, nothing is uploaded anywhere.
const MAX_SONG_MB = 150

async function openSongFile(file: File, status: HTMLElement, block: HTMLElement): Promise<void> {
  const fail = (message: string, reason: string): void => {
    track('phone_open_file', { ok: 0, reason })
    status.textContent = message
  }
  const mb = file.size / 1_048_576
  if (mb > MAX_SONG_MB) { fail(t('This song file is too big for a phone.'), 'big'); return }
  try {
    const { importProjectTextCompressed, looksLikeSongFile } = await import('./daw/persist')
    const text = await file.text()
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      // bytes that don't even parse: the file broke on its way here
      fail(t('This song file is damaged.'), 'bytes'); return
    }
    if (!looksLikeSongFile(raw)) { fail(t('This file isn’t a Tracks song.'), 'shape'); return }
    const report = { decodeFailed: 0 }
    const project = await importProjectTextCompressed(text, report)
    if (!Array.isArray(project.tracks)) { fail(t('This file isn’t a Tracks song.'), 'shape'); return }
    block.remove()
    const { playSong } = await import('./player/player')
    track('phone_open_file', { ok: 1, mb: Math.round(mb * 10) / 10, ...(report.decodeFailed ? { decode_failed: report.decodeFailed } : {}) })
    await playSong(project, 'phone', { fromFile: true, decodeFailed: report.decodeFailed })
  } catch (error) {
    track('phone_open_file', { ok: 0, reason: String((error as Error)?.message ?? error).slice(0, 80) })
    status.textContent = t('This song file is damaged.')
  }
}

interface BlockLink {
  href: string
  label: string
}

export function renderMobileBlock(name: string, links: BlockLink[], studio = false): HTMLElement {
  if (studio) installUiTracking()
  const root = document.getElementById('app')
  if (root) root.innerHTML = ''
  const el = document.createElement('div')
  el.className = 'mobile-block'
  const linkHtml = links
    .map(l => `<a data-track="phone.navigation" href="${l.href}">${l.label}</a>`)
    .join('')
  el.innerHTML = `
    <div class="mb-card">
      <h1>${name}</h1>
      <p class="mb-lead">${t("{name} isn't available on phones.", { name })}</p>
      <p class="mb-sub">${t('It needs more room than a phone screen. Open it on a {devices} for the full experience.', { devices: `<strong>${t('desktop, laptop, or tablet')}</strong>` })}</p>
      ${studio ? `<div class="mb-actions">
        <a data-track="phone.sheet" href="/sheet-music" data-choice="sheet">${t('Open the sheet music editor')}</a>
        <button data-track="phone.demo" type="button" data-choice="demo">${t('Play a demo song')}</button>
        <button data-track="phone.open_file" type="button" data-choice="openfile">${t('Open a song file')}</button>
        <button data-track="phone.send_link" type="button" data-choice="send">${t('Send this link to my computer')}</button>
        <p class="mb-status" aria-live="polite"></p>
        <!-- track: none (file picker opened by the phone.open_file button) --><input type="file" accept=".tracks.json,application/json" hidden>
      </div>` : ''}
      <div class="mb-links">${linkHtml}</div>
    </div>`
  document.body.appendChild(el)
  if (studio) {
    const status = el.querySelector<HTMLElement>('.mb-status')!
    const picker = el.querySelector<HTMLInputElement>('input[type=file]')!
    const openBtn = el.querySelector<HTMLButtonElement>('[data-choice=openfile]')!
    openBtn.addEventListener('click', () => picker.click())
    picker.addEventListener('change', () => {
      const file = picker.files?.[0]
      picker.value = ''
      if (file) void openSongFile(file, status, el)
    })
  }
  return el
}
