import { t } from '../../i18n/i18n'
import type { DawApp } from '../daw-app'
import { startLive } from '../looper/live-client'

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
    app.emit('transport')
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

  const liveStart = document.createElement('button')
  liveStart.type = 'button'
  liveStart.className = 'seg-btn'
  liveStart.dataset.track = 'looper.go_live'
  liveStart.textContent = t('Go live')
  const liveEnd = document.createElement('button')
  liveEnd.type = 'button'
  liveEnd.className = 'seg-btn'
  liveEnd.dataset.track = 'looper.go_live_end'
  liveEnd.textContent = t('End live')
  liveEnd.hidden = true
  const liveLink = document.createElement('input')
  liveLink.dataset.track = 'looper.live_link'
  liveLink.readOnly = true
  liveLink.hidden = true
  liveLink.setAttribute('aria-label', t('Share link'))
  liveLink.addEventListener('click', () => liveLink.select())
  const liveCount = document.createElement('span')
  liveCount.hidden = true
  liveStart.addEventListener('click', () => {
    liveStart.disabled = true
    void startLive(app).then(session => {
      liveStart.hidden = true
      liveEnd.hidden = false
      liveLink.value = session.url
      liveLink.hidden = false
      liveCount.hidden = false
      const update = (): void => {
        const label = t('Listeners: {n}', { n: session.listeners() })
        if (liveCount.textContent !== label) liveCount.textContent = label
        if (session.ended) {
          liveStart.hidden = false
          liveEnd.hidden = true
          liveLink.hidden = true
          liveCount.hidden = true
        }
      }
      session.onChange(update)
      update()
    }).catch(error => {
      app.looperNotice = error instanceof Error && error.message === 'rate' ? t('Too many rooms. Try later.') : t('Could not go live.')
      syncNotice()
    }).finally(() => { liveStart.disabled = false })
  })
  liveEnd.addEventListener('click', () => app.liveConnection?.end())
  head.append(liveStart, liveEnd, liveLink, liveCount)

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
    if (notice.textContent !== (msg ?? '')) notice.textContent = msg ?? ''
    if (notice.classList.contains('looper-notice-empty') !== !msg) notice.classList.toggle('looper-notice-empty', !msg) // space stays reserved: no control ever moves
  }

  const hint = document.createElement('p')
  hint.className = 'audio-hint'
  hint.textContent = t('Press a slot’s ● to record from the mic (audio track) or your keys (instrument track); recording starts and stops on the bar. Press the pad to launch or stop. Audio loops follow tempo changes by re-pitching. Keys 1–8 launch, Shift+1–8 mute, [ ] crossfade. Loops are saved with the song.')
  card.appendChild(hint)

  overlay.appendChild(card)
  overlay.addEventListener('click', () => toggle())
  document.body.appendChild(overlay)

  let open = false

  // A performer presses exactly when the grid moves (bar lines, launches), so
  // row controls are never replaced while they can be under a finger: rows are
  // created and removed only when the TRACK LIST changes, and every state
  // change (pass arms/rolls/ends, launches, mute, group, mixers) updates the
  // existing controls in place. Handlers read state at event time.
  interface RowHandles {
    root: HTMLElement
    num: HTMLElement
    pad: HTMLButtonElement
    name: HTMLElement
    rec: HTMLButtonElement
    mute: HTMLButtonElement
    vol: HTMLInputElement
    group: HTMLButtonElement
    echo: HTMLInputElement
    dj: HTMLInputElement
  }
  const rowMap = new Map<string, RowHandles>()
  let addCount = -1
  let sceneSig = ''

  function buildRow(trackId: string): RowHandles {
    const root = document.createElement('div')
    root.className = 'looper-row'
    const num = document.createElement('span')
    num.className = 'looper-num'
    root.appendChild(num)

    const pad = document.createElement('button')
    pad.type = 'button'
    pad.dataset.track = 'looper.pad'
    pad.addEventListener('click', () => {
      if (app.isSlotPlaying(trackId, app.looperScene)) app.stopSlot(trackId)
      else if (app.track(trackId)?.session[app.looperScene]) app.launchSlot(trackId, app.looperScene)
    })
    root.appendChild(pad)

    const name = document.createElement('span')
    name.className = 'looper-name'
    root.appendChild(name)

    const rec = document.createElement('button')
    rec.type = 'button'
    rec.dataset.track = 'looper.record'
    rec.textContent = '●'
    rec.addEventListener('click', () => {
      if (app.looperPass?.trackId === trackId) void app.finishLoopPass()
      else if (!app.looperPass) void app.looperRecord(trackId, app.looperScene, barsSel.value === '0' ? undefined : Number(barsSel.value))
    })
    root.appendChild(rec)

    const mute = document.createElement('button')
    mute.type = 'button'
    mute.dataset.track = 'looper.mute'
    mute.textContent = 'M'
    mute.title = t('Mute')
    mute.addEventListener('click', () => { app.setMixer(trackId, { mute: !app.track(trackId)?.mixer.mute }); syncRows() })
    root.appendChild(mute)

    const vol = document.createElement('input')
    vol.dataset.track = 'looper.volume'
    vol.type = 'range'
    vol.min = '0'
    vol.max = '1'
    vol.step = '0.01'
    vol.className = 'looper-vol'
    vol.addEventListener('input', () => app.setMixer(trackId, { volume: Number(vol.value) }))
    root.appendChild(vol)

    const group = document.createElement('button')
    group.type = 'button'
    group.className = 'seg-btn looper-group'
    group.dataset.track = 'looper.group'
    group.title = t('Crossfade group')
    group.addEventListener('click', () => { app.setLooperGroup(trackId, app.looperGroup(trackId) === 'A' ? 'B' : 'A'); syncRows() })
    root.appendChild(group)

    const echo = document.createElement('input')
    echo.dataset.track = 'looper.echo'
    echo.type = 'range'
    echo.min = '0'
    echo.max = '1'
    echo.step = '0.01'
    echo.className = 'looper-echo'
    echo.title = t('Echo send')
    echo.addEventListener('input', () => app.setMixer(trackId, { sendB: Number(echo.value) }))
    root.appendChild(echo)

    const dj = document.createElement('input')
    dj.dataset.track = 'looper.slot_filter'
    dj.type = 'range'
    dj.min = '0'
    dj.max = '1'
    dj.step = '0.01'
    dj.value = '0.5'
    dj.className = 'looper-dj looper-dj-slot'
    dj.addEventListener('input', () => app.setLooperSlotFilter(trackId, Number(dj.value)))
    root.appendChild(dj)

    return { root, num, pad, name, rec, mute, vol, group, echo, dj }
  }

  /** volatile state, written onto the EXISTING controls (never a rebuild).
   * Every write is guarded: a sync that changes nothing must touch the DOM
   * not at all, because rewriting a control's text or class mid-press makes
   * WebKit drop the pending click (a performer holds a control across bar
   * lines and launches — the press must survive them). */
  function syncRows(): void {
    const pass = app.looperPass
    for (const [trackId, h] of rowMap) {
      const track = app.track(trackId)
      if (!track) continue
      const playing = app.isSlotPlaying(trackId, app.looperScene)
      const clip = track.session[app.looperScene] ?? null
      const recordingHere = pass?.trackId === trackId

      const num = String(app.project.tracks.findIndex(tr => tr.id === trackId) + 1)
      if (h.num.textContent !== num) h.num.textContent = num
      const padCls = 'looper-pad' + (playing ? ' looper-pad-playing' : '') + (clip ? '' : ' looper-pad-empty')
      if (h.pad.className !== padCls) h.pad.className = padCls
      const glyph = clip ? (playing ? '■' : '▶') : '·'
      if (h.pad.textContent !== glyph) h.pad.textContent = glyph
      const padTitle = clip ? (playing ? t('Stop this loop') : t('Launch this loop')) : t('Empty slot')
      if (h.pad.title !== padTitle) h.pad.title = padTitle
      if (h.name.textContent !== track.name) {
        h.name.textContent = track.name
        h.vol.setAttribute('aria-label', t('{name} volume', { name: track.name }))
        h.echo.setAttribute('aria-label', t('{name} echo', { name: track.name }))
        h.dj.setAttribute('aria-label', t('{name} filter', { name: track.name }))
      }
      const recCls = 'looper-rec' + (recordingHere ? (pass!.state === 'recording' ? ' looper-rec-on' : ' looper-rec-armed') : '')
      if (h.rec.className !== recCls) h.rec.className = recCls
      const recTitle = recordingHere ? t('Finish the loop') : track.kind === 'audio' ? t('Record the microphone into this slot') : t('Record your keys into this slot')
      if (h.rec.title !== recTitle) h.rec.title = recTitle
      const recDisabled = !!pass && !recordingHere
      if (h.rec.disabled !== recDisabled) h.rec.disabled = recDisabled
      const muteCls = 'seg-btn looper-mute' + (track.mixer.mute ? ' looper-mute-on' : '')
      if (h.mute.className !== muteCls) h.mute.className = muteCls
      const group = app.looperGroup(trackId)
      if (h.group.textContent !== group) h.group.textContent = group
      // never fight the slider under the user's pointer
      if (document.activeElement !== h.vol && Math.abs(Number(h.vol.value) - track.mixer.volume) > 1e-6) h.vol.value = String(track.mixer.volume)
      if (document.activeElement !== h.echo && Math.abs(Number(h.echo.value) - track.mixer.sendB) > 1e-6) h.echo.value = String(track.mixer.sendB)
    }
    syncNotice()
  }

  /** structure: rows exist for exactly the track list, in order */
  function render(): void {
    const tracks = app.project.tracks.slice(0, 64)
    for (const [id, h] of rowMap) {
      if (!tracks.some(tr => tr.id === id)) {
        h.root.remove()
        rowMap.delete(id)
      }
    }
    for (const tr of tracks) {
      let h = rowMap.get(tr.id)
      if (!h) {
        h = buildRow(tr.id)
        rowMap.set(tr.id, h)
      }
    }
    // re-order ONLY when the order actually changed: re-appending a node
    // removes and re-inserts it, and a removal mid-press cancels the press
    let node: Element | null = rows.firstElementChild
    let ordered = true
    for (const tr of tracks) {
      const h = rowMap.get(tr.id)!
      if (node !== h.root) {
        ordered = false
        break
      }
      node = node.nextElementSibling
    }
    if (!ordered) for (const tr of tracks) rows.appendChild(rowMap.get(tr.id)!.root)
    if (tracks.length !== addCount) {
      addCount = tracks.length
      for (const child of Array.from(rows.children)) {
        if (child.classList.contains('looper-add')) child.remove()
      }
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
    const sig = `${app.project.scenes.length}:${app.project.scenes.map(s => s.name).join('|')}`
    if (sig !== sceneSig) {
      sceneSig = sig
      sceneRefresh()
    }
    sceneSel.value = String(app.looperScene)
    syncRows()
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
