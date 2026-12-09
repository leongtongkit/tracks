import { t } from '../i18n/i18n'
// The Sheet music dialog: shows a track as notation (with chord names from a
// second track), plays along with a cursor, prints, and imports or exports ABC
// for YuE2, or opens the score in the sheet music editor. Loaded on first open,
// so none of it weighs on the studio's first load.
import { sendScore } from '../sheet/handoff'
import { exportAbc } from './abc'
import { track } from './analytics'
import { watchLink } from './ui/help-video'
import type { DawApp } from './daw-app'
import { fileBase } from './library'
import { downloadBlob } from './persist'
import { defaultParts, keyName, notationAbc } from './sheet'
import type { DrawnSheet } from './sheet-render'

export interface SheetDialogContext {
  app: DawApp
  importSheet(file: File): void
  onClose(): void
}

export function openSheetDialog(ctx: SheetDialogContext): { close(): void; status: HTMLElement } {
  const { app } = ctx
  const overlay = document.createElement('div'); overlay.className = 'help-overlay sheet-overlay'
  const card = document.createElement('div'); card.className = 'help-card replace-card sheet-card'
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', t('Sheet music'))
  card.innerHTML = `<div class="sheet-head"><h2>${t('Sheet music')}</h2><button class="seg-btn sheet-close" data-track="sheet.close" type="button">${t('Close')}</button></div>
<div class="sheet-bar"><label>${t('Melody from')} <select aria-label="${t('Melody from')}" data-track="sheet.melody_track"></select></label><label>${t('Chords from')} <select aria-label="${t('Chords from')}" data-track="sheet.chords_track"><option value="">${t('No chords')}</option></select></label><button class="seg-btn sheet-play" data-track="sheet.play_stop" type="button">${t('Play')}</button><button class="seg-btn sheet-print" data-track="sheet.print" type="button">${t('Print / Save as PDF')}</button></div>
<p class="sheet-meta"></p><div class="sheet-score"></div><p class="sheet-note"></p>
<div class="sheet-io"><h3>${t('Import')}</h3><button class="seg-btn sheet-choose" data-track="sheet.import" type="button">${t('Choose .abc file')}</button><!-- track: none (file picker opened by the import button) --><input type="file" accept=".abc,text/vnd.abc,text/plain" hidden><div class="sheet-drop">${t('or drop an .abc file here')}</div><p>${t("Notes, chords, tempo, time signature and key come in. Lyrics don't.")}</p><h3>${t('Export')}</h3><p>${t('Saves the melody and chords shown above as an .abc file, or opens them in the sheet music editor, where you can edit the score note by note.')}</p><div class="sheet-bar"><button class="seg-btn sheet-download" data-track="sheet.download" type="button">${t('Download .abc')}</button><button class="seg-btn sheet-edit" data-track="sheet.edit" type="button">${t('Edit as sheet music')}</button></div><p role="status"></p><a href="/blog/yue2-sheet-music-tracks" data-track="sheet.guide" target="_blank" rel="noopener">${t('How to use this with YuE2')}</a></div>`
  const $ = <T extends Element>(sel: string): T => card.querySelector<T>(sel)!
  $('.sheet-head h2').after(watchLink('sheet'))
  const input = $<HTMLInputElement>('input'), melody = $<HTMLSelectElement>('.sheet-bar label:first-child select'), chords = $<HTMLSelectElement>('.sheet-bar label:nth-child(2) select')
  const score = $<HTMLElement>('.sheet-score'), meta = $<HTMLElement>('.sheet-meta'), note = $<HTMLElement>('.sheet-note')
  const play = $<HTMLButtonElement>('.sheet-play'), print = $<HTMLButtonElement>('.sheet-print'), download = $<HTMLButtonElement>('.sheet-download'), editor = $<HTMLButtonElement>('.sheet-edit')
  const status = $<HTMLElement>('[role="status"]')

  let drawn: DrawnSheet | null = null
  let renders = 0
  let viewed = false
  let closed = false
  let frame = 0
  // Escape closes; Space still plays and stops. Other keys stay out of the
  // studio behind, so Backspace can't delete the clip you opened this for.
  const escape = (e: KeyboardEvent): void => { if (e.key === 'Escape') close(); else if (e.code !== 'Space') e.stopPropagation() }
  const close = (): void => {
    if (closed) return
    closed = true
    drawn?.destroy(); cancelAnimationFrame(frame)
    overlay.remove(); document.body.classList.remove('sheet-open')
    document.removeEventListener('keydown', escape)
    ctx.onClose()
  }
  document.addEventListener('keydown', escape)
  $('.sheet-close').addEventListener('click', close)
  $('.sheet-choose').addEventListener('click', () => input.click())
  input.addEventListener('change', () => { const f = input.files?.[0]; if (f) ctx.importSheet(f) })
  const drop = $('.sheet-drop')
  drop.addEventListener('dragover', e => { e.preventDefault() })
  drop.addEventListener('drop', e => { const f = (e as DragEvent).dataTransfer?.files[0]; if (f && /\.abc$/i.test(f.name)) { e.preventDefault(); ctx.importSheet(f) } })

  const p = app.project
  const tracks = p.tracks.filter(t => t.clips.some(c => c.notes.length))
  for (const t of tracks) { melody.add(new Option(t.name, t.id)); chords.add(new Option(t.name, t.id)) }
  const parts = defaultParts(p, app.selectedClip?.trackId)
  if (parts.melody) melody.value = parts.melody
  chords.value = parts.chords ?? ''
  download.disabled = print.disabled = play.disabled = editor.disabled = !tracks.length

  // the Play button follows the transport, whoever started it
  const follow = (): void => { const label = app.transport.playing ? t('Stop') : t('Play'); if (play.textContent !== label) play.textContent = label; frame = requestAnimationFrame(follow) }
  follow()
  play.addEventListener('click', () => app.togglePlay())
  print.addEventListener('click', () => { track('sheet_print', { from: 'studio' }); window.print() })

  const show = async (): Promise<void> => {
    drawn?.destroy(); drawn = null
    const render = ++renders
    score.removeAttribute('role'); score.removeAttribute('aria-label')
    if (!tracks.length) { score.textContent = t('Add a track with notes to see it here as sheet music.'); meta.textContent = ''; return }
    const sheet = notationAbc(app.project, melody.value, chords.value)
    const name = melody.selectedOptions[0]?.text ?? ''
    meta.textContent = chords.value ? t('{key} · {bpm} BPM · {num}/{den} · {name} with chords from {chords}', { key: keyName(app.project.key), bpm: Math.round(app.project.bpm), num: app.project.timeSig.num, den: app.project.timeSig.den, name, chords: chords.selectedOptions[0]?.text ?? '' }) : t('{key} · {bpm} BPM · {num}/{den} · {name}', { key: keyName(app.project.key), bpm: Math.round(app.project.bpm), num: app.project.timeSig.num, den: app.project.timeSig.den, name })
    note.textContent = sheet.messages.join(' ')
    if (sheet.error) { score.textContent = sheet.error; return }
    score.textContent = t('Drawing the notes…')
    try {
      const { drawSheet } = await import('./sheet-render')
      if (closed || render !== renders) return // closed, or another track was picked meanwhile
      drawn = drawSheet(score, sheet.text, Math.round(app.project.bpm), () => app.transport.positionBeat())
      score.setAttribute('role', 'img'); score.setAttribute('aria-label', t('Sheet music for {name}', { name }))
      if (!viewed) { viewed = true; track('sheet_view', { notes: sheet.notes, chords: sheet.chords, clef: sheet.clef }) }
    } catch {
      if (!closed && render === renders) score.textContent = t('Could not draw the sheet music. Check your connection and try again.')
    }
  }
  melody.addEventListener('change', () => { void show() })
  chords.addEventListener('change', () => { void show() })

  download.addEventListener('click', () => {
    const result = exportAbc(app.project, melody.value, chords.value)
    if (result.error) { status.textContent = result.error; return }
    const file = `${fileBase(app.project.name)}.abc`
    downloadBlob(new Blob([result.text], { type: 'text/vnd.abc' }), file)
    status.textContent = result.messages.join(' ') || t('Saved {file}.', { file })
    track('abc_export', { notes: result.notes, chords: result.chords, top_note: result.notes_dropped ? 1 : 0 })
    track('sheet_download', { from: 'studio' })
  })

  // the song itself is kept by the studio's save-on-leave, as for any link out
  editor.addEventListener('click', () => {
    const result = exportAbc(app.project, melody.value, chords.value)
    if (result.error) { status.textContent = result.error; return }
    if (!sendScore('sheet-music', { text: result.text, name: `${fileBase(app.project.name)}.abc` })) { status.textContent = t("This browser wouldn't hand the score over. Use Download .abc, then open the file in the editor."); return }
    location.assign('/sheet-music?from=studio')
  })

  overlay.appendChild(card); document.body.appendChild(overlay); document.body.classList.add('sheet-open')
  void show()
  return { close, status }
}
