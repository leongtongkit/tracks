import { t } from '../../i18n/i18n'
// Shortcut cheat-sheet: press ? to toggle, Escape or click to close.

const SHORTCUTS: [string, string][] = [
  ['Space', t('Play / stop')],
  ['Enter', t('Back to start')],
  [t('Letter rows'), t('Play the armed track (two-manual keyboard)')],
  [t('Arrow up / down'), t('Octave up / down')],
  [t('Tab / Left Shift'), t('Pitch bend up / down')],
  ['Cmd Z / Shift Cmd Z', t('Undo / redo')],
  ['Cmd C / V', t('Copy / paste the selected notes, or else the clip (paste lands at the playhead)')],
  ['Cmd D', t('Duplicate the selected notes, or else the clip')],
  ['Cmd E', t('Split clip at the playhead')],
  ['Delete', t('Delete the selected notes or the selected clip, whichever you picked last')],
  [t('Shift drag (piano roll)'), t('Select multiple notes')],
  [t('Shift click (note)'), t('Add / remove a note from the selection')],
  [t('Double-click (note)'), t('Delete the note')],
  [t('Double-click (lane)'), t('New clip')],
  [t('Double-click (dial)'), t('Reset to default')],
  [t('Scroll or arrow keys (dial)'), t('Change the value; hold Shift for fine steps')],
  [t('Drag ruler'), t('Set the loop region')],
  ['?', t('Toggle this sheet')],
]

export function buildHelpOverlay(): { toggle(): void } {
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay hidden'
  const card = document.createElement('div')
  card.className = 'help-card'
  const close = document.createElement('button')
  close.dataset.track = 'help.close'
  close.type = 'button'
  close.className = 'seg-btn help-close help-close-top'
  close.textContent = t('Close')
  close.addEventListener('click', () => overlay.classList.add('hidden'))
  card.appendChild(close)
  const title = document.createElement('h2')
  title.textContent = t('Keyboard shortcuts')
  card.appendChild(title)
  const table = document.createElement('dl')
  table.className = 'help-list'
  for (const [keys, what] of SHORTCUTS) {
    const dt = document.createElement('dt')
    dt.textContent = keys
    const dd = document.createElement('dd')
    dd.textContent = what
    table.appendChild(dt)
    table.appendChild(dd)
  }
  card.appendChild(table)
  // links to the help page (the how-to videos and the full guide), each in a new tab
  const link = (track: string, href: string, text: string): HTMLAnchorElement => {
    const a = document.createElement('a')
    a.dataset.track = track
    a.href = href
    a.target = '_blank'
    a.rel = 'noopener'
    a.textContent = text
    a.className = 'help-tutorial'
    return a
  }
  card.append(
    link('help.open_controls', '/help/#controls', t('Watch the basic controls')),
    link('help.open_sound_design', '/help/#sound-design', t('Watch sound design and knobs')),
    link('help.open_mixing', '/help/#mixing-effects', t('Watch mixing and effects')),
    link('help.open_sheet', '/help/#sheet-music', t('Watch the sheet music editor')),
    link('help.open_export', '/help/#export-share', t('Watch exporting and sharing')),
    link('help.open_clips', '/help/#clips', t('Watch editing clips')),
    link('help.open_saving', '/help/#saving-backups', t('Watch saving and backups')),
    link('help.open_drums', '/help/#drums-and-patterns', t('Watch drums and patterns')),
    link('help.open_recording', '/help/#recording-audio', t('Watch recording and audio clips')),
    link('help.open_guide', '/help/', t('Full tutorial')),
  )
  overlay.appendChild(card)
  overlay.addEventListener('click', e => {
    if (e.target === overlay) overlay.classList.add('hidden')
  })
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') overlay.classList.add('hidden')
  })
  document.body.appendChild(overlay)
  return {
    toggle: () => overlay.classList.toggle('hidden'),
  }
}
