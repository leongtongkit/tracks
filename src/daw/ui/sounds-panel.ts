import { t } from '../../i18n/i18n'
import type { DawApp } from '../daw-app'
import type { TrackData } from '../project'
import { buildSound, CATEGORY_LABEL, categoriesFor, currentSound, knobsFor, knobWrites, SOUNDS, type SoundDef } from '../sounds'
import { miniDial } from './mini-dial'
import './sounds-panel.css'

// The Sounds tab: one tap gives the armed track a finished sound (instrument, effects, EQ and compressor),
// one undo step; the knobs above the list each move several of its settings together. Loaded on first use.

const shown = (def: SoundDef): string => t(def.name)

function set(o: unknown, path: string, value: number | boolean): void {
  const keys = path.split('.')
  const last = keys.pop()!
  const parent = keys.reduce<unknown>((x, k) => (x as Record<string, unknown>)[k], o) as Record<string, unknown>
  parent[last] = value
}

/** Put a sound on a track as one undo step; a plain reason (and no change) when it cannot be used. */
export function applySound(app: DawApp, trackId: string, def: SoundDef | undefined): string | null {
  const track = app.track(trackId)
  if (!track) return 'no such track'
  const built = buildSound(track, def)
  if (typeof built === 'string') return built
  app.checkpoint(`sound ${trackId}`, false)
  if (track.kind === 'synth') built.patch.name = shown(def!)
  track.patch = built.patch
  track.drums = built.drums
  Object.assign(track.mixer, built.mixer)
  track.sound = built.sound
  app.song?.store(trackId)?.loadPatch(track.patch)
  app.song?.applyMixers(app.project)
  if (track.kind === 'synth') app.presetLoaded(trackId, shown(def!))
  app.emit('tracks', 'mixer')
  return null
}

function turnKnob(app: DawApp, track: TrackData, def: SoundDef, index: number, v: number): void {
  if (!track.sound) return
  const knobs = [...track.sound.knobs]
  knobs[index] = v
  const built = buildSound(track, def, knobs)
  if (typeof built === 'string') return
  app.checkpoint(`sound knob ${track.id} ${index}`)
  track.sound = built.sound
  const store = app.song?.store(track.id)
  // effect settings go through the track's patch store so the sound changes as the knob turns
  for (const [path, value] of knobWrites(built, def.category, index)) {
    if (path.startsWith('patch.') && store) store.set(path.slice(6), value)
    else set(track, path, value)
  }
  app.song?.applyMixers(app.project)
  app.emit('mixer')
}

export function mountSounds(host: HTMLElement, app: DawApp, trackId: string): void {
  const track = app.track(trackId)
  if (!track) return
  app.song?.collectPatches(app.project) // the synth's live settings, for the name check below
  const el = document.createElement('div')
  el.className = 'sounds-panel'
  host.appendChild(el)
  const cats = categoriesFor(track.kind)
  const intro = document.createElement('p')
  intro.className = 'sounds-intro'
  intro.textContent = cats.length
    ? t('One tap sets the instrument and its effects together. Undo puts the old sound back.')
    : t('Sounds are for synth, drum, audio and singing voice tracks.')
  el.appendChild(intro)
  if (!cats.length) return

  const current = currentSound(track, shown)
  if (current) {
    const head = document.createElement('div')
    head.className = 'sounds-knobs'
    const name = document.createElement('strong')
    name.textContent = shown(current)
    head.appendChild(name)
    for (const [i, knob] of knobsFor(current.category).entries()) {
      head.appendChild(miniDial({
        label: t(knob.label),
        track: 'instrument.sound_knob.' + knob.id,
        get: () => track.sound?.knobs[i] ?? 0.5,
        set: v => turnKnob(app, track, current, i, v),
        min: 0,
        max: 1,
        reset: 0.5,
        fmt: v => String(Math.round(v * 100)),
      }))
    }
    el.appendChild(head)
    const note = document.createElement('p')
    note.className = 'sounds-note'
    note.textContent = t(current.note)
    el.appendChild(note)
  }

  const msg = document.createElement('p')
  msg.className = 'sounds-msg'
  msg.setAttribute('role', 'status')
  msg.hidden = true
  el.appendChild(msg)

  const list = document.createElement('div')
  list.className = 'sounds-list'
  for (const cat of cats) {
    const group = document.createElement('div')
    group.className = 'sounds-group'
    const h = document.createElement('span')
    h.className = 'sounds-cat'
    h.textContent = t(CATEGORY_LABEL[cat])
    group.appendChild(h)
    for (const def of SOUNDS.filter(s => s.category === cat)) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'seg-btn'
      b.dataset.track = 'instrument.sound.' + def.id
      b.textContent = shown(def)
      b.title = t(def.note)
      b.classList.toggle('seg-on', current?.id === def.id)
      b.addEventListener('click', () => {
        if (applySound(app, trackId, def) === null) return
        msg.textContent = t('That sound could not be loaded, so the track is unchanged.')
        msg.hidden = false
      })
      group.appendChild(b)
    }
    list.appendChild(group)
  }
  el.appendChild(list)
}
