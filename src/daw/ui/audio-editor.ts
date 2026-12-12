import { t } from '../../i18n/i18n'
import { toast } from '../../ui/toast'
// Audio track + audio clip editors. The track editor (Instrument tab) covers
// importing and how to record; the clip editor (Clip tab) covers per-clip
// gain and processing. Autotune mounts into the clip editor.

import type { DawApp } from '../daw-app'
import { autotuneChannel, normalizeChannels, reverseChannels } from '../dsp/autotune'
import { detectOnsets } from '../dsp/onsets'
import { extractStems } from '../dsp/stems'
import { newId, newTrack, TempoMap, warpRate, type Clip } from '../project'
import { chords } from '../chords/state'
import { cancelVoiceCleanup, cleanupOutcomeText, cleanupRunningText, couldNotLoad, loadCleanup, onCleanupText, said, switchCleanupOff, voiceCleanupActive, voiceCleanupOn } from '../voice/cleanup-state'
import { sampleStore } from '../samples'
import { audioSegments } from '../transport'
import { miniDial } from './mini-dial'

export function buildAudioTrackEditor(app: DawApp, trackId: string): HTMLElement {
  const root = document.createElement('div')
  root.className = 'audio-editor'

  const info = document.createElement('p')
  info.className = 'audio-hint'
  info.textContent =
    t('Record: arm this track, hit Rec, sing or play — the take lands on the timeline when you stop. Import: drop an audio file on this track’s lane, or use the button.')
  root.appendChild(info)

  if (app.micError) {
    const err = document.createElement('p')
    err.className = 'audio-error'
    err.textContent = app.micError
    root.appendChild(err)
  }

  const row = document.createElement('div')
  row.className = 'sampler-row'
  const importBtn = document.createElement('button')
  importBtn.dataset.track = 'clip.audio_import'
  importBtn.type = 'button'
  importBtn.className = 'seg-btn'
  importBtn.textContent = t('Import audio')
  // track: none (file picker is opened by the load button)
  const file = document.createElement('input')
  file.type = 'file'
  file.accept = 'audio/*,.wav,.mp3,.m4a,.ogg,.flac'
  file.style.display = 'none'
  file.addEventListener('change', () => {
    const f = file.files?.[0]
    if (!f) return
    const at = Math.floor(app.transport.positionBeat())
    void app.importAudioFile(f, trackId, at).catch(() => alert(t('Could not decode that audio file.')))
    file.value = ''
  })
  importBtn.addEventListener('click', () => file.click())
  row.appendChild(importBtn)
  row.appendChild(file)
  root.appendChild(row)
  return root
}

// Bake a processing function into a NEW sample and point the clip at it.
// The old sample stays in the store, so undo (which restores the old
// sampleId) still resolves.
function replaceSample(
  app: DawApp,
  clip: Clip,
  label: string,
  nameSuffix: string,
  fn: (channels: Float32Array<ArrayBuffer>[], rate: number) => void,
): void {
  const region = clip.audio
  const buffer = region ? sampleStore.get(region.sampleId) : undefined
  if (!region || !buffer) return
  const channels: Float32Array<ArrayBuffer>[] = []
  for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i).slice())
  fn(channels, buffer.sampleRate)
  const out = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate: buffer.sampleRate })
  channels.forEach((ch, i) => out.copyToChannel(ch, i))
  app.checkpoint(label)
  const name = `${(sampleStore.name(region.sampleId) ?? 'audio').replace(/ \(.*\)$/, '')} (${nameSuffix})`
  const id = newId()
  sampleStore.put(id, name, out)
  app.project.samples[id] = { name, duration: out.duration }
  region.sampleId = id
  // the processing is in the new take now, so it becomes the take that note moves start from
  delete region.noteEdit
  app.emit('clips')
}

export function buildAudioClipEditor(app: DawApp, _trackId: string, clip: Clip): HTMLElement {
  const root = document.createElement('div')
  root.className = 'audio-editor'
  const region = clip.audio
  if (!region) return root
  // tempo at this clip's start → correct beats↔seconds under a variable tempo map
  const localSpb = 60 / new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)

  const buffer = sampleStore.get(region.sampleId)
  const info = document.createElement('p')
  info.className = 'audio-hint'
  info.textContent = buffer
    ? t('{name} — {duration}s @ {rate} Hz. Drag the clip to move it; drag its right edge to trim.', { name: sampleStore.name(region.sampleId) ?? t('audio'), duration: buffer.duration.toFixed(2), rate: buffer.sampleRate })
    : t('Sample missing (it was not embedded in this project file).')
  root.appendChild(info)

  // comping: take selector (only when this clip has more than one recorded take)
  if (clip.takes && clip.takes.length > 1) {
    const takes = document.createElement('div')
    takes.className = 'sampler-row take-row'
    const tag = document.createElement('span')
    tag.className = 'mix-tag'
    tag.textContent = t('Takes')
    takes.appendChild(tag)
    clip.takes.forEach((_, i) => {
      const wrap = document.createElement('span')
      wrap.className = 'take-chip' + (i === clip.activeTake ? ' take-active' : '')
      const pick = document.createElement('button')
      pick.dataset.track = 'clip.take_select'
      pick.type = 'button'
      pick.className = 'take-pick'
      pick.textContent = t('Take {number}', { number: i + 1 })
      pick.title = t('Play this take')
      pick.addEventListener('click', () => app.setActiveTake(_trackId, clip.id, i))
      wrap.appendChild(pick)
      const del = document.createElement('button')
      del.dataset.track = 'clip.take_delete'
      del.type = 'button'
      del.className = 'take-del'
      del.textContent = '×'
      del.title = t('Delete this take')
      del.addEventListener('click', () => app.removeTake(_trackId, clip.id, i))
      wrap.appendChild(del)
      takes.appendChild(wrap)
    })
    root.appendChild(takes)

    // swipe-comp: one lane per take — click in a take's lane to play it from
    // that point onward; shaded spans show the current composite.
    const compWrap = document.createElement('div')
    compWrap.className = 'comp-lanes'
    const compHead = document.createElement('div')
    compHead.className = 'sampler-row'
    const compTag = document.createElement('span')
    compTag.className = 'mix-tag'
    compTag.textContent = t('Comp')
    compHead.appendChild(compTag)
    const clearComp = document.createElement('button')
    clearComp.dataset.track = 'clip.comp_clear'
    clearComp.type = 'button'
    clearComp.className = 'seg-btn'
    clearComp.textContent = t('Clear comp')
    clearComp.title = t('Reset to a single take across the whole clip')
    clearComp.addEventListener('click', () => app.clearComp(_trackId, clip.id))
    compHead.appendChild(clearComp)
    compWrap.appendChild(compHead)
    const segs = audioSegments(clip)
    clip.takes.forEach((take, i) => {
      const lane = document.createElement('div')
      lane.className = 'comp-lane'
      const label = document.createElement('span')
      label.className = 'comp-lane-label'
      label.textContent = `T${i + 1}`
      lane.appendChild(label)
      const strip = document.createElement('div')
      strip.className = 'comp-strip'
      for (const s of segs) {
        if (s.region !== take) continue
        const fill = document.createElement('div')
        fill.className = 'comp-fill'
        fill.style.left = `${(s.startRel / clip.length) * 100}%`
        fill.style.width = `${((s.endRel - s.startRel) / clip.length) * 100}%`
        strip.appendChild(fill)
      }
      strip.title = t('Click to play Take {number} from that point', { number: i + 1 })
      strip.addEventListener('pointerdown', e => {
        const rect = strip.getBoundingClientRect()
        const beat = ((e.clientX - rect.left) / rect.width) * clip.length
        app.setCompPoint(_trackId, clip.id, beat, i)
      })
      lane.appendChild(strip)
      compWrap.appendChild(lane)
    })
    root.appendChild(compWrap)
  }

  const row = document.createElement('div')
  row.className = 'sampler-row'
  row.appendChild(
    miniDial({
      track: 'clip.audio_gain',
      label: t('Gain'),
      get: () => region.gain,
      set: v => {
        app.checkpoint('clip gain')
        region.gain = v
      },
      min: 0,
      max: 2,
      reset: 1,
      fmt: v => String(Math.round(v * 100)),
    }),
  )
  const procBtn = (track: string, text: string, title: string, fn: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.dataset.track = track
    b.type = 'button'
    b.className = 'seg-btn'
    b.textContent = text
    b.title = title
    b.addEventListener('click', fn)
    row.appendChild(b)
    return b
  }
  procBtn('clip.normalize', t('Normalize'), t('Raise the clip to full level'), () =>
    replaceSample(app, clip, 'normalize', 'norm', chs => normalizeChannels(chs)))
  procBtn('clip.reverse', t('Reverse'), t('Flip the audio backwards'), () =>
    replaceSample(app, clip, 'reverse', 'rev', chs => reverseChannels(chs)))

  // tempo warp: off / repitch (vinyl) / stretch (pitch-preserving)
  const warpWrap = document.createElement('span')
  warpWrap.className = 'mini-dial'
  warpWrap.title = t('Follow the song tempo. Repitch = speed+pitch move together (vinyl); Stretch = tempo changes, pitch stays')
  const warpLabel = document.createElement('span')
  warpLabel.textContent = t('Warp')
  const warpSel = document.createElement('select')
  warpSel.dataset.track = 'clip.warp_mode'
  warpSel.className = 'seg-select'
  for (const [v, text] of [['off', t('Off')], ['repitch', t('Repitch')], ['stretch', t('Stretch')]] as const) {
    const o = document.createElement('option')
    o.value = v
    o.textContent = text
    if (region.warp === v) o.selected = true
    warpSel.appendChild(o)
  }
  warpSel.addEventListener('change', () => {
    app.checkpoint('warp')
    region.warp = warpSel.value as 'off' | 'repitch' | 'stretch'
    app.emit('clips')
  })
  warpWrap.appendChild(warpLabel)
  warpWrap.appendChild(warpSel)
  row.appendChild(warpWrap)
  // the fade dials mutate live and publish at gesture end: a per-move 'clips' emit
  // rebuilds this whole tab, which replaces the dial under the pointer and kills
  // the drag after a pixel or two
  const fadeDial = (which: 'fadeIn' | 'fadeOut', label: string, id: string): HTMLElement => {
    let inGesture = false
    return miniDial({
      track: id,
      label,
      get: () => region[which],
      set: v => {
        if (!inGesture) { app.checkpoint(label.toLowerCase()); inGesture = true }
        region[which] = v
      },
      commit: () => { inGesture = false; app.emit('clips') },
      min: 0,
      max: 8,
      reset: 0,
      fmt: v => `${v.toFixed(2)} b`,
    })
  }
  row.appendChild(fadeDial('fadeIn', t('Fade in'), 'clip.fade_in'))
  row.appendChild(fadeDial('fadeOut', t('Fade out'), 'clip.fade_out'))
  row.appendChild(
    miniDial({
      track: 'clip.original_bpm',
      label: t('Orig BPM'),
      get: () => region.origBpm,
      set: v => {
        app.checkpoint('warp bpm')
        region.origBpm = Math.round(v)
      },
      min: 40,
      max: 240,
      reset: app.project.bpm,
      fmt: v => String(Math.round(v)),
    }),
  )
  root.appendChild(row)

  // ---------- autotune ----------

  const tune = document.createElement('div')
  tune.className = 'autotune'
  const tag = document.createElement('span')
  tag.className = 'mix-tag'
  tag.textContent = t('Autotune')
  tune.appendChild(tag)

  const keyNote = document.createElement('span')
  keyNote.className = 'audio-hint'
  const keyName = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][app.project.key.root]
  keyNote.textContent = t('Snaps to the song key ({key} {scale}) — set it in the transport bar.', { key: keyName, scale: app.project.key.scale === 'major' ? t('major') : t('minor') })
  tune.appendChild(keyNote)

  const tuneRow = document.createElement('div')
  tuneRow.className = 'sampler-row'
  let retuneMs = 20
  let amount = 1
  tuneRow.appendChild(
    miniDial({
      track: 'clip.autotune_speed',
      label: t('Speed'),
      get: () => retuneMs,
      set: v => {
        retuneMs = v
      },
      min: 5,
      max: 250,
      reset: 20,
      fmt: v => `${v.toFixed(0)}ms`,
    }),
  )
  tuneRow.appendChild(
    miniDial({
      track: 'clip.autotune_amount',
      label: t('Amount'),
      get: () => amount,
      set: v => {
        amount = v
      },
      min: 0,
      max: 1,
      reset: 1,
      fmt: v => `${Math.round(v * 100)}%`,
    }),
  )
  const apply = document.createElement('button')
  apply.dataset.track = 'clip.autotune_apply'
  apply.type = 'button'
  apply.className = 'seg-btn'
  apply.textContent = t('Apply Autotune')
  apply.title = t('Pitch-correct this clip to the song key (5ms speed = hard snap)')
  apply.addEventListener('click', () => applyAutotune(app, clip, retuneMs, amount, apply))
  tuneRow.appendChild(apply)
  tune.appendChild(tuneRow)
  root.appendChild(tune)

  // ---------- clean up voice (the noise suppressor loads only when pressed) ----------

  const clean = finderSection(root, t('Cleanup'), t('Remove fan and room noise from a recorded or imported clip. The original is kept — switch off to hear it again.'),
    'clip.voice_cleanup', t('Clean up voice'), t('Strip background noise from this clip, keeping the original recording'))
  const cleanLabel = t('Clean up voice')
  const syncCleanSwitch = (): void => {
    const on = voiceCleanupOn(clip)
    clean.button.classList.toggle('seg-on', on)
    clean.button.textContent = cleanupRunningText(clip.id) ?? cleanLabel
    clean.button.disabled = voiceCleanupActive() && !voiceCleanupActive(clip.id)
    // every outcome stays beside the switch, where the eye is
    clean.status.textContent = voiceCleanupActive(clip.id)
      ? ''
      : (cleanupOutcomeText(clip.id) ?? (on ? t('On — switching off restores the original recording.') : ''))
    // after a press, every rebuild of this panel brings the row back into view (its progress, then its
    // outcome), until the hand goes elsewhere in the panel: the panel scrolls back to the top when rebuilt
    if (cleanupRevealFor === clip.id) {
      requestAnimationFrame(() => { if (clean.row.isConnected) clean.row.scrollIntoView({ block: 'nearest' }) })
    }
  }
  if (cleanupRevealFor !== clip.id) cleanupRevealFor = '' // another clip's panel: that press is history
  for (const kind of ['pointerdown', 'wheel', 'keydown'] as const) {
    root.addEventListener(kind, e => { if (!clean.row.contains(e.target as Node)) cleanupRevealFor = '' }, { passive: true })
  }
  clean.button.addEventListener('click', () => {
    cleanupRevealFor = clip.id
    if (voiceCleanupActive(clip.id)) return void cancelVoiceCleanup() // a press during the run stops it
    if (voiceCleanupOn(clip)) return void (switchCleanupOff(app, clip), syncCleanSwitch())
    // the run's code loads on the first press (the model only when it runs)
    void loadCleanup()
      .then(m => m.setVoiceCleanup(app, clip, true, text => (clean.button.textContent = text)), () => said(clip, couldNotLoad()))
      .then(syncCleanSwitch)
  })
  const offCleanupText = onCleanupText((clipId, text) => {
    if (clipId !== clip.id) return
    if (!clean.button.isConnected) return void offCleanupText() // this panel is gone
    clean.button.textContent = text
  })
  syncCleanSwitch()
  // the clip bar's press hands off here (one-shot): start the cleanup now
  if (cleanupShownFor === clip.id) {
    cleanupShownFor = ''
    cleanupRevealFor = clip.id
    syncCleanSwitch()
    // press once this panel is in the page: a press now would redraw the panel while it is still being built
    requestAnimationFrame(() => { if (clean.button.isConnected && !voiceCleanupOn(clip)) clean.button.click() })
  }

  // ---------- single notes: the take's notes on a pitch grid, each dragged to its pitch (loads when pressed) ----------

  const np = finderSection(root, t('Pitch'), t('Fix single notes: drag a sung note up or down onto the right pitch. The take as sung is kept.'),
    'clip.notes_show', t('Show notes'), t('Find the sung notes in this clip and show them on a pitch grid'))
  const notes = (): Promise<void> => showClipNotes(app, clip, np)
  np.button.addEventListener('click', () => { void notes() })
  // a redraw after a move shows the notes again, at once, so the moved note keeps the keys
  if (notesShownFor === clip.id) void (notePitch ? notePitch.showNotes(app, clip, np, localSpb) : notes())

  // ---------- chords (the chord finder loads only when pressed) ----------

  const ch = finderSection(root, t('Chords'), t('Play a song: its chords appear above the timeline, ready to become a chord track.'),
    'clip.show_chords', t('Show chords'), t('Find the chords in this clip and show them above the timeline'))
  ch.button.addEventListener('click', () => showClipChords(app, clip, ch))
  // the clip bar's press hands off here (one-shot); a redraw while this clip's
  // analysis is running, or after it finished, re-attaches to it — both return
  // at once inside. Nothing else may start a run on its own
  if (chordsShownFor === clip.id) { chordsShownFor = ''; showClipChords(app, clip, ch) }
  else if (chords()?.clipId === clip.id) showClipChords(app, clip, ch)

  // ---------- stem extraction ----------

  const ext = document.createElement('div')
  ext.className = 'autotune'
  const extTag = document.createElement('span')
  extTag.className = 'mix-tag'
  extTag.textContent = t('Extract')
  ext.appendChild(extTag)
  const extNote = document.createElement('span')
  extNote.className = 'audio-hint'
  extNote.textContent = t('Split this clip into vocals / drums / bass / other — each lands on its own new track.')
  ext.appendChild(extNote)
  const extRow = document.createElement('div')
  extRow.className = 'sampler-row'
  const extBtn = document.createElement('button')
  extBtn.dataset.track = 'clip.stems_extract'
  extBtn.type = 'button'
  extBtn.className = 'seg-btn'
  extBtn.textContent = t('Extract stems')
  extBtn.title = t('Separate vocal, drum, bass, and remaining components of this clip')
  extBtn.addEventListener('click', () => {
    void (async () => {
      const buffer = sampleStore.get(region.sampleId)
      if (!buffer) return
      extBtn.disabled = true
      try {
        const spb = localSpb
        const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
        const i1 = Math.min(buffer.length, i0 + Math.ceil(clip.length * spb * buffer.sampleRate))
        const channels: Float32Array<ArrayBuffer>[] = []
        for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
          channels.push(buffer.getChannelData(c).slice(i0, i1))
        }
        const stems = await extractStems(channels, buffer.sampleRate, frac => {
          extBtn.textContent = t('Extracting {percent}%', { percent: Math.round(frac * 100) })
        })
        app.checkpoint('extract stems')
        const base = (sampleStore.name(region.sampleId) ?? 'audio').replace(/ \(.*\)$/, '')
        let made = 0
        for (const stem of stems) {
          if (stem.rms < 2e-4) continue // skip stems the source doesn't contain
          const out = new AudioBuffer({ length: stem.channels[0].length, numberOfChannels: 2, sampleRate: buffer.sampleRate })
          out.copyToChannel(stem.channels[0], 0)
          out.copyToChannel(stem.channels[1], 1)
          const id = newId()
          const stemLabel = { vocals: t('vocals'), drums: t('drums'), bass: t('bass'), other: t('other') }[stem.name]
          const name = t('{base} ({stem})', { base, stem: stemLabel })
          sampleStore.put(id, name, out)
          app.project.samples[id] = { name, duration: out.duration }
          const trackName = { vocals: t('Vocals'), drums: t('Drums'), bass: t('Bass'), other: t('Other') }[stem.name]
          const track = newTrack(trackName, { kind: 'audio' })
          track.clips = [{ id: newId(), start: clip.start, length: clip.length, notes: [], audio: { sampleId: id, offsetSec: 0, gain: 1, warp: region.warp, origBpm: region.origBpm, fadeIn: 0, fadeOut: 0 } }]
          app.project.tracks.push(track)
          made++
        }
        void app.song?.syncTracks(app.project)
        app.emit('tracks', 'clips')
        extBtn.textContent = made > 0 ? t('Done — {count} tracks added', { count: made }) : t('Nothing to extract')
        setTimeout(() => {
          extBtn.textContent = t('Extract stems')
          extBtn.disabled = false
        }, 1800)
      } catch {
        extBtn.textContent = t('Extract stems')
        extBtn.disabled = false
      }
    })()
  })
  extRow.appendChild(extBtn)

  // chop at transients onto a fresh Pads track, replayed at original timing
  const sliceBtn = document.createElement('button')
  sliceBtn.dataset.track = 'clip.slice_to_pads'
  sliceBtn.type = 'button'
  sliceBtn.className = 'seg-btn'
  sliceBtn.textContent = t('Slice to pads')
  sliceBtn.title = t('Chop this clip at its transients onto a new 16-pad track, with a clip replaying the chops')
  sliceBtn.addEventListener('click', () => {
    const buffer = sampleStore.get(region.sampleId)
    if (!buffer) return
    const spb = localSpb
    const rate = warpRate(region, app.project.bpm)
    const i0 = Math.floor(region.offsetSec * buffer.sampleRate)
    const i1 = Math.min(buffer.length, i0 + Math.ceil(clip.length * spb * rate * buffer.sampleRate))
    const mono = buffer.getChannelData(0).slice(i0, i1)
    const onsets = detectOnsets(mono, buffer.sampleRate, 16)
    if (onsets.length < 2) {
      sliceBtn.textContent = t('No transients found')
      setTimeout(() => (sliceBtn.textContent = t('Slice to pads')), 1500)
      return
    }
    app.checkpoint('slice to pads')
    const base = (sampleStore.name(region.sampleId) ?? 'audio').replace(/ \(.*\)$/, '')
    const padsTrack = newTrack(t('{base} chops', { base: base.slice(0, 12) }), { kind: 'pads' })
    const notes = []
    for (let s = 0; s < onsets.length; s++) {
      const from = onsets[s]
      const to = s + 1 < onsets.length ? onsets[s + 1] : i1 - i0
      const sliceBuf = new AudioBuffer({
        length: Math.max(64, to - from),
        numberOfChannels: Math.min(2, buffer.numberOfChannels),
        sampleRate: buffer.sampleRate,
      })
      for (let c = 0; c < sliceBuf.numberOfChannels; c++) {
        sliceBuf.copyToChannel(buffer.getChannelData(c).slice(i0 + from, i0 + to), c)
      }
      const id = newId()
      const name = `${base} #${s + 1}`
      sampleStore.put(id, name, sliceBuf)
      app.project.samples[id] = { name, duration: sliceBuf.duration }
      padsTrack.pads.pads[s] = { sampleId: id, gain: 1, tune: 0, oneshot: true }
      notes.push({
        start: from / buffer.sampleRate / rate / spb,
        dur: Math.max(0.125, (to - from) / buffer.sampleRate / rate / spb),
        pitch: 36 + s,
        vel: 0.9,
      })
    }
    padsTrack.clips = [{ id: newId(), start: clip.start, length: clip.length, notes }]
    app.project.tracks.push(padsTrack)
    app.armedTrackId = padsTrack.id
    void app.song?.syncTracks(app.project)
    app.emit('tracks', 'clips', 'arm')
  })
  extRow.appendChild(sliceBtn)
  ext.appendChild(extRow)
  root.appendChild(ext)

  // ---------- turn into notes (the note finder loads only when pressed) ----------

  const tn = finderSection(root, t('Notes'), t('Sing, hum or play one line: its notes land on a new instrument track, ready to edit.'),
    'clip.to_notes', t('Turn into notes'), t('Find the notes in this clip and put them on a new instrument track'))
  tn.button.addEventListener('click', () => turnClipIntoNotes(app, clip, tn))

  // ---------- match tempo (its code and the tempo finder load only when pressed) ----------

  const tm = finderSection(root, t('Tempo'), t('Set the song to this clip’s tempo, so the grid and new parts line up with it.'),
    'clip.match_tempo', t('Match tempo'), t('Find the tempo of this clip and set the song to it'))
  tm.button.addEventListener('click', () => matchClipTempo(app, clip, tm))
  // a redraw after a match shows its result again
  if (tempoLoaded) void loadTempoSection(app, clip, tm)
  return root
}

let tempoLoaded = false
let notesShownFor = '' // the clip whose notes are on show
let chordsShownFor = '' // the clip whose chords the chord lane is on show for
let cleanupShownFor = '' // the clip whose cleanup the clip bar just asked for
let cleanupRevealFor = '' // the clip whose Cleanup row a rebuild brings back into view, since its last press
let notePitch: typeof import('../pitch/note-pitch') | undefined

function hideClipBarAfterTool(app: DawApp, clip: Clip): void {
  if (app.lastNewAudioClip?.clipId !== clip.id) return
  app.lastNewAudioClip = null
  document.querySelector('.clip-bar')?.remove()
}

export function applyAutotune(app: DawApp, clip: Clip, retuneMs = 20, amount = 1, button?: HTMLButtonElement): void {
  hideClipBarAfterTool(app, clip)
  if (button) { button.disabled = true; button.textContent = t('Tuning...') }
  setTimeout(() => {
    try {
      replaceSample(app, clip, 'autotune', 'tuned', (chs, rate) => {
        const opts = { root: app.project.key.root, scale: app.project.key.scale, retuneMs, amount }
        for (const ch of chs) ch.set(autotuneChannel(ch, rate, opts))
      })
    } finally {
      if (button) { button.disabled = false; button.textContent = t('Apply Autotune') }
    }
  }, 30)
}

export async function showClipNotes(app: DawApp, clip: Clip, section?: FinderSection): Promise<void> {
  hideClipBarAfterTool(app, clip)
  notesShownFor = clip.id
  if (!section) {
    document.querySelector<HTMLButtonElement>('[data-track="clip.panel.clip"]')?.click()
    return
  }
  try {
    notePitch ??= await import('../pitch/note-pitch')
    const spb = 60 / new TempoMap(app.project.bpm, app.project.tempoMap).bpmAtBeat(clip.start)
    await notePitch.showNotes(app, clip, section, spb)
  } catch {
    section.status.textContent = t('The note view could not load. Check your connection and try again.')
  }
}

function detachedSection(label: string): FinderSection {
  // track: none (detached status placeholder, never displayed)
  return { row: document.createElement('div'), button: document.createElement('button'), status: document.createElement('span'), label }
}

export function turnClipIntoNotes(app: DawApp, clip: Clip, section = detachedSection(t('Turn into notes'))): void {
  hideClipBarAfterTool(app, clip)
  section.button.disabled = true
  section.status.textContent = ''
  void import('../pitch/to-notes')
    .then(m => m.turnIntoNotes(app, clip, text => (section.button.textContent = text)))
    .catch(() => t('The note finder could not load. Check your connection and try again.'))
    .then(text => {
      if (section.status.isConnected) section.status.textContent = text
      else toast(text)
      section.button.textContent = section.label
      section.button.disabled = false
    })
}

/** From the clip bar: open the clip panel, whose Cleanup section runs the
 *  switch. The flag is the same one-shot handoff the chords section uses. */
export function showClipCleanup(app: DawApp, clip: Clip, section?: FinderSection): void {
  hideClipBarAfterTool(app, clip)
  if (!section) {
    cleanupShownFor = clip.id
    const panelButton = document.querySelector<HTMLButtonElement>('[data-track="clip.panel.clip"]')
    if (panelButton) { panelButton.click(); return }
  }
  const sec = section ?? detachedSection(t('Clean up voice'))
  sec.button.click()
}

export function showClipChords(app: DawApp, clip: Clip, section?: FinderSection): void {
  hideClipBarAfterTool(app, clip)
  // from the clip bar: open the clip panel, whose Chords section runs this.
  // The flag is the one-shot handoff: only the bar's press sets it, only the
  // section build consumes it — so no later redraw can resurrect a run
  if (!section) {
    chordsShownFor = clip.id
    const panelButton = document.querySelector<HTMLButtonElement>('[data-track="clip.panel.clip"]')
    if (panelButton) { panelButton.click(); return }
  }
  const sec = section ?? detachedSection(t('Show chords'))
  sec.button.disabled = true
  sec.status.textContent = ''
  void import('../chords/show-chords')
    .then(m => m.showChords(app, clip, text => (sec.button.textContent = text)))
    .catch(() => t('The chord finder could not load. Check your connection and try again.'))
    .then(text => {
      if (text) {
        if (sec.status.isConnected) sec.status.textContent = text
        else toast(text)
      }
      sec.button.textContent = sec.label
      sec.button.disabled = false
    })
}

function loadTempoSection(app: DawApp, clip: Clip, section: FinderSection) {
  return import('../tempo/match-tempo').then(m => ((tempoLoaded = true), m.tempoSection(app, clip, section)))
}

export function matchClipTempo(app: DawApp, clip: Clip, section = detachedSection(t('Match tempo'))): void {
  hideClipBarAfterTool(app, clip)
  void loadTempoSection(app, clip, section).then(
    s => s.match(),
    () => {
      const message = t('The tempo finder could not load. Check your connection and try again.')
      if (section.status.isConnected) section.status.textContent = message
      else toast(message)
    },
  )
}

/** A section of the panel with one button that loads its own code when pressed, and a status line. */
export interface FinderSection { row: HTMLElement; button: HTMLButtonElement; status: HTMLElement; label: string }

function finderSection(root: HTMLElement, tag: string, hint: string, track: string, label: string, title: string): FinderSection {
  const box = document.createElement('div')
  box.className = 'autotune'
  const tagEl = document.createElement('span')
  tagEl.className = 'mix-tag'
  tagEl.textContent = tag
  const note = document.createElement('span')
  note.className = 'audio-hint'
  note.textContent = hint
  const row = document.createElement('div')
  row.className = 'sampler-row'
  const button = document.createElement('button')
  button.dataset.track = track
  button.type = 'button'
  button.className = 'seg-btn'
  button.textContent = label
  button.title = title
  const status = document.createElement('span')
  status.className = 'audio-hint'
  status.setAttribute('role', 'status')
  row.append(button, status)
  box.append(tagEl, note, row)
  root.appendChild(box)
  return { row, button, status, label }
}
