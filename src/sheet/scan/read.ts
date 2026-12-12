// The reader: staves from the ink plus the detector's boxes become one melody line.
// Pitch, clef and key tables ported from copisteria write.py (MID_LINE, _pitch) and vocab.py (key_alter).
import { t } from '../../i18n/i18n'
import { writeYueAbc, type GridNote } from '../../daw/abc'
import type { ScanResult } from './types'
import { staffSpacing, type Staff } from './staves'

export interface Det {
  cls: string
  conf: number
  xyxy: [number, number, number, number]
  attrs?: { staff_position?: string | number; stem_dir?: string; dots?: string | number; grace?: string; voice_slot?: string | number }
  attr_p?: Record<string, number>
}
export interface ReadItem { midi?: number; rest?: boolean; sixteenths: number }
export interface ReadOpts { minConf?: number; bpm?: number }

const MID_LINE: Record<string, number> = {
  G2: 34, G1: 36, F4: 22, F3: 24, F5: 20, C1: 32, C2: 30, C3: 28, C4: 26, C5: 24,
  G2_8b: 27, G2_8a: 41, G2_15b: 20, G2_15a: 48, F4_8b: 15, F4_8a: 29, F4_15b: 8, F4_15a: 36,
}
const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const STEPS = 'CDEFGAB'
const SHARP_ORDER = 'FCGDAEB', FLAT_ORDER = 'BEADGCF'
const NOTE_SIXTEENTHS: Record<string, number> = { long: 64, breve: 32, whole: 16, half: 8, quarter: 4, eighth: 2, '16th': 1 }
const ACCID: Record<string, number> = { accid_sharp: 1, accid_flat: -1, accid_natural: 0, accid_dsharp: 2, accid_dflat: -2 }

function keyAlter(step: string, fifths: number): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : 0
  if (fifths < 0) return FLAT_ORDER.slice(0, -fifths).includes(step) ? -1 : 0
  return 0
}
const cx = (d: Det) => (d.xyxy[0] + d.xyxy[2]) / 2
const cy = (d: Det) => (d.xyxy[1] + d.xyxy[3]) / 2
const posOf = (d: Det): number | null => {
  const v = Number(d.attrs?.staff_position)
  return d.attrs?.staff_position === undefined || d.attrs.staff_position === '<na>' || !Number.isFinite(v) ? null : v
}

type Core =
  | { fail: 'multi_staff' | 'unreadable' }
  | { items: ReadItem[]; fifths: number | null; num: number; den: number; meterFound: boolean; staves: number; messages: string[]; barsOk: number; bars: number; meanConf: number; noteCount: number }

function core(staves: Staff[], dets: Det[], opts: ReadOpts = {}): Core {
  if (!staves.length) return { fail: 'unreadable' }
  const minConf = opts.minConf ?? 0.3
  const sps = staves.map(staffSpacing)
  const mids = staves.map(s => (s.lines[0].y + s.lines[4].y) / 2)
  const staffOf = (y: number): number => {
    let best = -1, bd = Infinity
    mids.forEach((m, i) => { const d = Math.abs(y - m); if (d < bd) { bd = d; best = i } })
    return best >= 0 && bd <= 2 * sps[best] + 6 * sps[best] ? best : -1
  }
  const spans = (d: Det, i: number, frac: number) => {
    const top = staves[i].lines[0].y, bot = staves[i].lines[4].y
    return Math.min(d.xyxy[3], bot) - Math.max(d.xyxy[1], top) >= frac * (bot - top)
  }

  // multi_staff: a brace or bracket, a bar line, over two staves, or alternating G / F clefs close together
  for (const d of dets) {
    if (d.conf >= 0.4 && (d.cls === 'grpSym_brace' || d.cls === 'grpSym_bracket') && staves.filter((_, i) => spans(d, i, 0.5)).length >= 2) return { fail: 'multi_staff' }
    if (d.conf >= 0.3 && d.cls.startsWith('barLine')) {
      for (let i = 0; i + 1 < staves.length; i++) if (d.xyxy[1] < staves[i].lines[4].y - sps[i] && d.xyxy[3] > staves[i + 1].lines[0].y + sps[i + 1]) return { fail: 'multi_staff' }
    }
  }
  const firstClef = staves.map((_, i) => dets.filter(d => d.cls.startsWith('clef_') && d.conf >= minConf && staffOf(cy(d)) === i).sort((a, b) => cx(a) - cx(b))[0]?.cls.slice(5))
  for (let i = 0; i + 1 < staves.length; i++) {
    const a = firstClef[i], b = firstClef[i + 1]
    const gap = staves[i + 1].lines[0].y - staves[i].lines[4].y
    if (a && b && a !== b && /^[GF]/.test(a) && /^[GF]/.test(b) && a[0] !== b[0] && gap < 2 * (staves[i].lines[4].y - staves[i].lines[0].y)) return { fail: 'multi_staff' }
  }

  const meter = dets.filter(d => /^meterSig_\d+_\d+$/.test(d.cls) && d.conf >= 0.4).sort((a, b) => a.xyxy[0] - b.xyxy[0] || a.xyxy[1] - b.xyxy[1])[0]
  let num = 4, den = 4
  if (meter) { const m = meter.cls.split('_'); num = +m[1]; den = +m[2] }
  const barLen = num * 16 / den
  if (!Number.isInteger(barLen) || barLen <= 0) return { fail: 'unreadable' }

  const messages: string[] = []
  const items: ReadItem[] = []
  let clef = 'G2', fifths: number | null = null, shortNotes = false, chords = false, odd = false
  let barsOk = 0, bars = 0, confSum = 0, noteCount = 0
  const seenKeys: number[] = []

  for (let si = 0; si < staves.length; si++) {
    const sp = sps[si], mid = mids[si]
    const here = dets.filter(d => d.conf >= minConf && staffOf(cy(d)) === si)
    // drop duplicate boxes (the same head found as two classes)
    const heads: Det[] = []
    for (const d of here.filter(d => (d.cls.startsWith('note_') && d.cls !== 'note_x') || (d.cls.startsWith('rest_') && d.cls !== 'rest_x') || d.cls === 'mRest_measure').sort((a, b) => b.conf - a.conf)) {
      if (!heads.some(h => Math.abs(cx(h) - cx(d)) < 0.5 * sp && Math.abs(cy(h) - cy(d)) < 0.5 * sp)) heads.push(d)
    }
    const accids = here.filter(d => d.cls in ACCID)
    const alterOf = new Map<Det, number>()
    for (const a of accids) {
      const ap = Math.round((mid - cy(a)) / (sp / 2))
      let best: Det | null = null, bs = Infinity
      for (const h of heads) {
        const p = posOf(h)
        if (!h.cls.startsWith('note_') || p === null) continue
        const dx = h.xyxy[0] - a.xyxy[2], dp = Math.abs(p - ap)
        if (dx < -0.4 * sp || dx > 2.5 * sp || dp > 1) continue
        const s = dp * 10 + dx
        if (s < bs) { bs = s; best = h }
      }
      if (best) alterOf.set(best, ACCID[a.cls])
    }
    type Ev = { x: number; kind: 'clef' | 'key' | 'bar' | 'head'; d: Det }
    const evs: Ev[] = []
    for (const d of here) {
      if (d.cls.startsWith('clef_')) evs.push({ x: cx(d), kind: 'clef', d })
      else if (/^keySig_/.test(d.cls)) evs.push({ x: cx(d), kind: 'key', d })
      else if (d.cls.startsWith('barLine')) evs.push({ x: cx(d), kind: 'bar', d })
    }
    for (const h of heads) evs.push({ x: cx(h), kind: 'head', d: h })
    evs.sort((a, b) => a.x - b.x)

    if (firstClef[si] && !(firstClef[si] in MID_LINE)) return { fail: 'unreadable' }
    let held = new Map<number, number>(), barSum = 0, barAny = false
    const closeBar = (final = false) => {
      if (barAny) { bars++; if (barSum === barLen) barsOk++ }
      barSum = 0; barAny = false; held = new Map(); void final
    }
    let i = 0
    while (i < evs.length) {
      const e = evs[i]
      if (e.kind === 'clef') { const c = e.d.cls.slice(5); if (c in MID_LINE) clef = c; else return { fail: 'unreadable' }; i++; continue }
      if (e.kind === 'key') {
        const m = /^keySig_(\d)([sf])?$/.exec(e.d.cls)
        if (m) { fifths = m[2] === 'f' ? -+m[1] : +m[1]; seenKeys.push(fifths) }
        i++; continue
      }
      if (e.kind === 'bar') { closeBar(); i++; continue }
      // a head, with the heads stacked on it (a chord reads as its top note)
      const group = [e.d]
      while (i + 1 < evs.length && evs[i + 1].kind === 'head' && evs[i + 1].x - e.x < 0.6 * sp && evs[i + 1].d.cls.startsWith('note_') && e.d.cls.startsWith('note_')) { group.push(evs[i + 1].d); i++ }
      i++
      const d = group[0]
      if (d.attrs?.grace && d.attrs.grace !== '<na>' && d.attrs.grace !== 'none') continue
      const isRest = !d.cls.startsWith('note_')
      let dur: number
      if (d.cls === 'mRest_measure' || d.cls === 'rest_whole') dur = barLen
      else {
        const type = d.cls.slice(d.cls.indexOf('_') + 1)
        let base = NOTE_SIXTEENTHS[type]
        if (base === undefined) { base = 1; shortNotes = true }
        const dots = Number(d.attrs?.dots)
        dur = Number.isFinite(dots) && dots > 0 ? Math.max(1, Math.round(base * (2 - 0.5 ** Math.min(dots, 3)))) : base
      }
      barAny = true; barSum += dur
      if (isRest) { items.push({ rest: true, sixteenths: dur }); continue }
      if (group.length > 1) chords = true
      let top: { midi: number; conf: number } | null = null
      for (const h of group) {
        const p = posOf(h)
        if (p === null) continue
        const idx = (MID_LINE[clef] ?? 34) + p
        const step = STEPS[((idx % 7) + 7) % 7]
        const alter = alterOf.has(h) ? alterOf.get(h)! : held.get(idx) ?? keyAlter(step, fifths ?? 0)
        if (alterOf.has(h)) held.set(idx, alter)
        const midi = 12 * (Math.floor(idx / 7) + 1) + SEMI[step] + alter
        if (!top || midi > top.midi) top = { midi, conf: h.conf }
      }
      if (!top) { odd = true; barSum -= dur; continue }
      items.push({ midi: top.midi, sixteenths: dur }); confSum += top.conf; noteCount++
    }
    closeBar(true)
  }
  if (dets.some(d => (d.cls.startsWith('tuplet') ) && d.conf >= 0.4)) messages.push(t('Triplets and other tuplets are not read, so check the bars that have them.'))
  if (shortNotes) messages.push(t('Notes shorter than a sixteenth note were read as sixteenth notes.'))
  if (chords) messages.push(t('Where notes were stacked as a chord, only the top note was kept.'))
  if (!meter) messages.push(t('No time signature was found, so the score is in 4/4.'))
  if (fifths === null) messages.push(t('No key signature was found, so the score is in C major.'))
  if (odd) messages.push(t('A few notes could not be placed on the staff and were left out.'))
  return { items, fifths, num, den, meterFound: !!meter, staves: staves.length, messages, barsOk, bars, meanConf: noteCount ? confSum / noteCount : 0, noteCount }
}

// The notes and rests as read, in order, so a test can score them against the music that was printed.
export function readItems(staves: Staff[], dets: Det[], opts?: ReadOpts): ReadItem[] | null {
  const c = core(staves, dets, opts)
  return 'fail' in c ? null : c.items
}

export function readPage(staves: Staff[], dets: Det[], opts: ReadOpts = {}): ScanResult {
  const c = core(staves, dets, opts)
  if ('fail' in c) return { ok: false, kind: c.fail }
  // quality guard: never wrong notes, so a poor reading is "unreadable"
  if (c.noteCount < 4 || c.meanConf < 0.5 || c.bars === 0 || c.barsOk / c.bars < 0.5) return { ok: false, kind: 'unreadable' }
  const messages = [...c.messages]
  if (c.barsOk < c.bars) messages.push(t('Some bars did not add up to the time signature, so check the notes there.'))
  const vocal: GridNote[] = []
  let pos = 0
  for (const it of c.items) {
    if (!it.rest && it.midi !== undefined) vocal.push({ start: pos, end: pos + it.sixteenths, pitch: it.midi })
    pos += it.sixteenths
  }
  const fifths = c.fifths ?? 0
  const key = { root: (((fifths * 7) % 12) + 12) % 12, scale: 'major' as const }
  let text: string
  try {
    text = writeYueAbc({ timeSig: { num: c.num, den: c.den }, bpm: opts.bpm ?? 96, key, grid: 4, vocal, ins: [], chords: [] })
  } catch { return { ok: false, kind: 'unreadable' } }
  return { ok: true, text, notes: vocal.length, staves: c.staves, messages }
}
