import { t } from '../../i18n/i18n'
import type { DawApp } from '../daw-app'

// Looper mode's performance surface: one row per track (a loop slot), scenes
// as launch snapshots, and the DJ controls — per-slot filter, echo send, A/B
// crossfader, master filter. Desktop only. Loops recorded here are ordinary
// clips: they stay in the song, show in the arrangement and export like any
// track. Keys: 1–8 launch/stop, Shift+1–8 mute, [ ] crossfade; MIDI notes
// 60–67 launch, 68–75 record (fixed mapping, no learn yet).

export const LOOPER_MIN_SLOTS = 8

export function buildLooperPanel(app: DawApp): { toggle(): void } {
  const overlay = document.createElement('div')
  overlay.className = 'help-overlay hidden looper-overlay'
  const card = document.createElement('div')
  card.className = 'help-card looper-card'
  card.addEventListener('click', e => e.stopPropagation())

  // ---------- header: title, scene column, loop length, undo, done ----------
  const head = document.createElement('div')
  head.className = 'looper-head'
  const title = document.createElement('h2')
  title.textContent = t('Looper')
  head.appendChild(title)

  const sceneWrap = document.createElement('label')
  sceneWrap.className = 'looper-scene-pick'
  sceneWrap.append(t('Scene') + ' ')
  const sceneSel = document.createElement('select')
  sceneSel.dataset.track = 'looper.scene'
  const sceneRefresh = (): void => {
    const n = Math.max(1, app.project.scenes.length, ...app.project.tracks.map(tr => tr.session.length))
    sceneSel.innerHTML = ''
    for (let s = 0; s < n; s++) {
      const opt = document.createElement('option')
      opt.value = String(s)
      opt.textContent = app.project.scenes[s]?.name ?? t('Scene {n}', { n: s + 1 })
      sceneSel.appendChild(opt)
    }
    const add = document.createElement('option')
    add.value = 'add'
    add.textContent = t('+ Scene')
    sceneSel.appendChild(add)
    sceneSel.value = String(app.looperScene)
  }
  sceneSel.addEventListener('change', () => {
    if (sceneSel.value === 'add') {
      app.addScene()
      app.looperScene = app.project.scenes.length - 1
    } else app.looperScene = Number(sceneSel.value)
    render()
  })
  sceneWrap.appendChild(sceneSel)
  head.appendChild(sceneWrap)

  const launchScene = document.createElement('button')
  launchScene.type = 'button'
  launchScene.className = 'seg-btn'
  launchScene.dataset.track = 'looper.scene_launch'
  launchScene.textContent = '▶ ' + t('Launch scene')
  launchScene.addEventListener('click', () => app.launchScene(app.looperScene))
  head.appendChild(launchScene)

  const barsWrap = document.createElement('label')
  barsWrap.className = 'looper-bars'
  barsWrap.append(t('Length') + ' ')
  const barsSel = document.createElement('select')
  barsSel.dataset.track = 'looper.bars'
  for (const b of [0, 1, 2, 4, 8]) {
    const opt = document.createElement('option')
    opt.value = String(b)
    opt.textContent = b === 0 ? t('Open (second press)') : t('{n} bars', { n: b })
    barsSel.appendChild(opt)
  }
  barsSel.value = '0'
  barsWrap.appendChild(barsSel)
  head.appendChild(barsWrap)

  const undo = document.createElement('button')
  undo.type = 'button'
  undo.className = 'seg-btn'
  undo.dataset.track = 'looper.undo'
  undo.textContent = t('Undo layer')
  undo.addEventListener('click', () => app.looperUndoLast())
  head.appendChild(undo)

  const done = document.createElement('button')
  done.type = 'button'
  done.className = 'help-close'
  done.dataset.track = 'looper.close'
  done.textContent = t('Done')
  done.addEventListener('click', () => toggle())
  head.appendChild(done)
  card.appendChild(head)

  // ---------- master strip: DJ filter + crossfader ----------
  const master = document.createElement('div')
  master.className = 'looper-master'
  const masterKnob = document.createElement('input')
  masterKnob.dataset.track = 'looper.filter'
  masterKnob.type = 'range'
  masterKnob.min = '0'
  masterKnob.max = '1'
  masterKnob.step = '0.01'
  masterKnob.value = '0.5'
  masterKnob.className = 'looper-dj'
  masterKnob.setAttribute('aria-label', t('Master filter (LP ← → HP)'))
  const djLabel = document.createElement('span')
  djLabel.textContent = t('Filter')
  const fade = document.createElement('input')
  fade.dataset.track = 'looper.crossfade'
  fade.type = 'range'
  fade.min = '0'
  fade.max = '1'
  fade.step = '0.01'
  fade.value = String(app.looperCrossfadeValue())
  fade.className = 'looper-crossfade'
  fade.setAttribute('aria-label', t('Crossfade A ↔ B'))
  const fadeLabel = document.createElement('span')
  fadeLabel.textContent = 'A / B'
  masterKnob.addEventListener('input', () => app.setLooperMasterFilter(Number(masterKnob.value)))
  fade.addEventListener('input', () => app.setLooperCrossfade(Number(fade.value)))
  master.append(djLabel, masterKnob, fadeLabel, fade)
  card.appendChild(master)

  // ---------- slot rows ----------
  const rows = document.createElement('div')
  rows.className = 'looper-rows'
  card.appendChild(rows)

  // a word when a pass catches nothing (pressed too early, or silence)
  const notice = document.createElement('p')
  notice.className = 'looper-notice audio-hint'
  card.appendChild(notice)
  const syncNotice = (): void => {
    const msg = app.looperNotice
    notice.textContent = msg ?? ''
    notice.classList.toggle('hidden', !msg)
  }

  const hint = document.createElement('p')
  hint.className = 'audio-hint'
  hint.textContent = t('Press a slot’s ● to record from the mic (audio track) or your keys (instrument track); recording starts and stops on the bar. Press the pad to launch or stop. Audio loops follow tempo changes by re-pitching. Keys 1–8 launch, Shift+1–8 mute, [ ] crossfade. Loops are saved with the song.')
  card.appendChild(hint)

  overlay.appendChild(card)
  overlay.addEventListener('click', () => toggle())
  document.body.appendChild(overlay)

  let open = false

  function slotRow(trackId: string, index: number): HTMLElement {
    const track = app.track(trackId)
    if (!track) return document.createElement('div')
    const row = document.createElement('div')
    row.className = 'looper-row'
    const pass = app.looperPass
    const recordingHere = pass?.trackId === trackId
    const playing = app.isSlotPlaying(trackId, app.looperScene)
    const clip = track.session[app.looperScene] ?? null

    const num = document.createElement('span')
    num.className = 'looper-num'
    num.textContent = String(index + 1)
    row.appendChild(num)

    const pad = document.createElement('button')
    pad.type = 'button'
    pad.className = 'looper-pad' + (playing ? ' looper-pad-playing' : '') + (clip ? '' : ' looper-pad-empty')
    pad.dataset.track = 'looper.pad'
    pad.textContent = clip ? (playing ? '■' : '▶') : '·'
    pad.title = clip ? (playing ? t('Stop this loop') : t('Launch this loop')) : t('Empty slot')
    pad.addEventListener('click', () => (playing ? app.stopSlot(trackId) : clip && app.launchSlot(trackId, app.looperScene)))
    row.appendChild(pad)

    const name = document.createElement('span')
    name.className = 'looper-name'
    name.textContent = track.name
    row.appendChild(name)

    const rec = document.createElement('button')
    rec.type = 'button'
    rec.className = 'looper-rec' + (recordingHere ? (pass!.state === 'recording' ? ' looper-rec-on' : ' looper-rec-armed') : '')
    rec.dataset.track = 'looper.record'
    rec.textContent = '●'
    rec.title = recordingHere ? t('Finish the loop') : track.kind === 'audio' ? t('Record the microphone into this slot') : t('Record your keys into this slot')
    rec.disabled = !!pass && !recordingHere
    rec.addEventListener('click', () => {
      void (recordingHere
        ? app.finishLoopPass()
        : app.looperRecord(trackId, app.looperScene, barsSel.value === '0' ? undefined : Number(barsSel.value)))
    })
    row.appendChild(rec)

    const mute = document.createElement('button')
    mute.type = 'button'
    mute.className = 'seg-btn looper-mute' + (track.mixer.mute ? ' looper-mute-on' : '')
    mute.dataset.track = 'looper.mute'
    mute.textContent = 'M'
    mute.title = t('Mute')
    mute.addEventListener('click', () => { app.setMixer(trackId, { mute: !track.mixer.mute }); render() })
    row.appendChild(mute)

    const vol = document.createElement('input')
    vol.dataset.track = 'looper.volume'
    vol.type = 'range'
    vol.min = '0'
    vol.max = '1'
    vol.step = '0.01'
    vol.value = String(track.mixer.volume)
    vol.className = 'looper-vol'
    vol.setAttribute('aria-label', t('{name} volume', { name: track.name }))
    vol.addEventListener('input', () => app.setMixer(trackId, { volume: Number(vol.value) }))
    row.appendChild(vol)

    const group = document.createElement('button')
    group.type = 'button'
    group.className = 'seg-btn looper-group'
    group.dataset.track = 'looper.group'
    group.textContent = app.looperGroup(trackId)
    group.title = t('Crossfade group')
    group.addEventListener('click', () => { app.setLooperGroup(trackId, app.looperGroup(trackId) === 'A' ? 'B' : 'A'); render() })
    row.appendChild(group)

    const echo = document.createElement('input')
    echo.dataset.track = 'looper.echo'
    echo.type = 'range'
    echo.min = '0'
    echo.max = '1'
    echo.step = '0.01'
    echo.value = String(track.mixer.sendB)
    echo.className = 'looper-echo'
    echo.setAttribute('aria-label', t('{name} echo', { name: track.name }))
    echo.title = t('Echo send')
    echo.addEventListener('input', () => app.setMixer(trackId, { sendB: Number(echo.value) }))
    row.appendChild(echo)

    const dj = document.createElement('input')
    dj.dataset.track = 'looper.slot_filter'
    dj.type = 'range'
    dj.min = '0'
    dj.max = '1'
    dj.step = '0.01'
    dj.value = '0.5'
    dj.className = 'looper-dj looper-dj-slot'
    dj.setAttribute('aria-label', t('{name} filter', { name: track.name }))
    dj.addEventListener('input', () => app.setLooperSlotFilter(trackId, Number(dj.value)))
    row.appendChild(dj)

    return row
  }

  function render(): void {
    sceneRefresh()
    syncNotice()
    rows.innerHTML = ''
    const tracks = app.project.tracks.slice(0, 64)
    tracks.forEach((tr, i) => rows.appendChild(slotRow(tr.id, i)))
    for (let i = tracks.length; i < LOOPER_MIN_SLOTS; i++) {
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'looper-add'
      add.dataset.track = 'looper.add_slot'
      add.textContent = t('+ Loop {n}', { n: i + 1 })
      add.addEventListener('click', () => {
        const track = app.addTrack('audio')
        track.name = t('Loop {n}', { n: i + 1 })
        app.looperFxRefresh()
        render()
      })
      rows.appendChild(add)
    }
  }

  const refresh = (): void => {
    if (open) render()
  }
  app.on('tracks', refresh)
  app.on('transport', refresh)
  app.on('clips', refresh)
  app.on('transport', syncNotice)

  /** the single entry point: the mode and this surface always move together */
  function toggle(): void {
    app.toggleLooperMode()
    open = app.looperMode
    if (open) {
      render()
      overlay.classList.remove('hidden')
    } else overlay.classList.add('hidden')
  }

  return { toggle }
}
