import type { DawApp, DawEvent, LiveMove } from '../daw-app'
import type { TrackData } from '../project'
import { sampleStore } from '../samples'
import { track } from '../analytics'
import { t } from '../../i18n/i18n'
import { renderProject } from '../render'
import { seamFade } from './timing'

export const LIVE_MAX_SECONDS = 60
export const LIVE_OPUS_BPS = 96_000
export const LIVE_AAC_BPS = 96_000
/** past this much slip (ms, the median of SLIP_SAMPLES readings) the performer sends its beat again */
export const SLIP_MS = 5
const SLIP_SAMPLES = 9

/**
 * The performer's beat runs on its audio clock, which loses time in small steps when
 * the audio thread misses a deadline; the room runs on wall time. Each reading is how
 * far (ms) the beat has fallen behind where the last anchor says it should be; once
 * the median of the last SLIP_SAMPLES passes SLIP_MS, returns the beat to re-anchor on
 * (the anchor's beat less the median slip, which is steadier than one reading).
 */
export class SlipWatch {
  private wall = 0
  private beat = 0
  private readings: number[] = []
  anchor(wall: number, beat: number): void { this.wall = wall; this.beat = beat; this.readings = [] }
  reset(): void { this.readings = [] }
  read(wall: number, beat: number, bpm: number): number | null {
    const perMs = bpm / 60_000, expected = this.beat + (wall - this.wall) * perMs
    this.readings.push((expected - beat) / perMs)
    if (this.readings.length > SLIP_SAMPLES) this.readings.shift()
    if (this.readings.length < SLIP_SAMPLES) return null
    const slip = [...this.readings].sort((a, b) => a - b)[SLIP_SAMPLES >> 1]
    return Math.abs(slip) > SLIP_MS ? expected - slip * perMs : null
  }
}

type LiveMessage = Record<string, unknown>

export class LiveOutbox {
  private moves: LiveMessage[] = []
  private loops = new Map<string, LiveMessage>()

  add(message: LiveMessage): void {
    if (message.type === 'loop' && typeof message.slot === 'string') {
      this.loops.set(message.slot, message)
      return
    }
    if (this.moves.length === 200) {
      this.moves.shift()
      console.error('Live outbox overflow; dropping oldest move')
    }
    this.moves.push(message)
  }

  flush(send: (message: LiveMessage) => void): void {
    for (const message of this.moves) send(message)
    this.moves = []
    for (const message of this.loops.values()) send(message)
    this.loops.clear()
  }
}

export interface LiveSession {
  code: string
  url: string
  listeners(): number
  readonly ended: boolean
  onChange(fn: () => void): () => void
  end(reason?: string): void
}

export async function startLive(app: DawApp): Promise<LiveSession> {
  const response = await fetch('/api/live/room', { method: 'POST' })
  if (!response.ok) throw new Error(response.status === 429 ? 'rate' : 'network')
  const { code, token } = await response.json() as { code: string; token: string }
  sessionStorage.setItem(`tracks.live.${code}`, JSON.stringify({ code, token }))
  const url = `${location.protocol === 'http:' ? 'http:' : 'https:'}//${location.host}/live/${encodeURIComponent(code)}`
  let socket: WebSocket | null = null, seq = 0, count = 0, ended = false, started = false, retries = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  let slipTimer: ReturnType<typeof setInterval> | undefined
  const slip = new SlipWatch()
  let queue = Promise.resolve()
  const observers = new Set<() => void>()
  const notify = (): void => { for (const fn of observers) fn() }
  const outbox = new LiveOutbox()
  const send = (message: LiveMessage): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...message, seq: ++seq }))
    else {
      if (!socket) console.error('Live send called with null socket')
      outbox.add(message)
    }
  }
  /** "my beat is `beat` now": the room anchors its clock there, and the slip watch measures from it */
  const sendTempo = (beat: number): void => {
    slip.anchor(Date.now(), beat)
    send({ type: 'tempo', bpm: app.project.bpm, beat })
  }
  // read every quarter second, not with the 30 s ping: at the listeners' 0.1% easing a
  // 50 ms slip takes 50 s to close, so it has to be seen within a second or two
  const watchSlip = (): void => {
    if (!app.transport.playing || socket?.readyState !== WebSocket.OPEN) { slip.reset(); return }
    const beat = slip.read(Date.now(), app.transport.positionBeat(), app.project.bpm)
    if (beat !== null) sendTempo(beat)
  }
  const versions = new Map<string, number>()
  const sendLoop = (trackId: string, scene: number): void => {
    const trackData = app.track(trackId), clip = trackData?.session[scene]
    if (!trackData || !clip) return
    const slot = `${trackId}:${scene}`, bpm = app.project.bpm
    const original = clip.audio ? sampleStore.get(clip.audio.sampleId) : undefined
    const seconds = clip.audio ? Math.max(clip.length * 60 / (clip.audio.origBpm ?? bpm), original?.duration ?? 0) : clip.length * 60 / bpm
    const version = (versions.get(slot) ?? 0) + 1
    versions.set(slot, version)
    if (seconds > LIVE_MAX_SECONDS) {
      const notice = t('This loop is too long to share live.')
      if (app.looperNotice !== notice) { app.looperNotice = notice; app.emit('transport') }
      return
    }
    const snapshot = structuredClone(trackData), project = structuredClone(app.project)
    const format = navigator.vendor.startsWith('Apple') ? 'm4a' : 'opus'
    const rate = format === 'opus' ? 48000 : 44100
    queue = queue.then(async () => {
      if (ended || versions.get(slot) !== version) return
      try {
        let buffer: AudioBuffer
        if (clip.audio) {
          if (!original) return
          if (original.sampleRate === rate) buffer = original
          else {
            const convert = new OfflineAudioContext(2, Math.ceil(original.duration * rate), rate)
            const source = convert.createBufferSource(); source.buffer = original; source.connect(convert.destination); source.start()
            buffer = await convert.startRendering()
          }
        } else {
          const loop = structuredClone(clip)
          snapshot.clips = [{ ...loop, start: 0 }, { ...loop, id: `${loop.id}-live-second`, start: loop.length }]
          snapshot.session = []; snapshot.auto = {}; snapshot.frozen = undefined
          snapshot.mixer = { ...snapshot.mixer, volume: 1, mute: false, solo: false, sendB: 0, output: 'master' }
          project.tracks = [snapshot]; project.bpm = bpm; project.tempoMap = []
          const rendered = await renderProject(project, rate, { neutralMaster: true })
          const frames = Math.round(seconds * rate), offset = Math.round((seconds + 0.05) * rate)
          buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: rate })
          for (let ch = 0; ch < 2; ch++) buffer.copyToChannel(rendered.getChannelData(ch).subarray(offset, offset + frames), ch)
          seamFade([buffer.getChannelData(0), buffer.getChannelData(1)], Math.round(rate * 0.003))
        }
        const { encodeCompressed } = await import('../compressed-export')
        const blob = await encodeCompressed(buffer, format, format === 'opus' ? LIVE_OPUS_BPS : LIVE_AAC_BPS)
        if (blob.size > 1_048_576 || ended || versions.get(slot) !== version) return
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let binary = ''
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        if (!ended && versions.get(slot) === version) send({ type: 'loop', slot, clipId: clip.id, lengthBeats: clip.length, origBpm: clip.audio?.origBpm ?? bpm, format, b64: btoa(binary) })
      } catch (error) { console.error('Live loop encoding failed', error) }
    })
  }
  const state = new Map<string, string>()
  const changed = (key: string, value: Record<string, unknown>): void => {
    const signature = JSON.stringify(value)
    if (state.get(key) === signature) return
    state.set(key, signature)
    send(value)
  }
  const sync = (): void => {
    changed('meta', { type: 'meta', songName: app.project.name, scene: app.looperScene, listenersCap: 100 })
    changed('xfade', { type: 'xfade', pos: app.looperCrossfadeValue() })
    changed('filter:master', { type: 'filter', slot: 'master', params: { value: app.looperMasterFilter } })
    for (const tr of app.project.tracks) for (let scene = 0; scene < tr.session.length; scene++) {
      if (!tr.session[scene]) continue
      const slot = `${tr.id}:${scene}`
      changed(`mute:${slot}`, { type: 'mute', slot, on: tr.mixer.mute })
      changed(`echo:${slot}`, { type: 'echo', slot, send: tr.mixer.sendB })
      changed(`volume:${slot}`, { type: 'volume', slot, v: tr.mixer.volume })
      changed(`filter:${slot}`, { type: 'filter', slot, params: { value: app.looperSlotFilter(tr.id), group: app.looperGroup(tr.id) } })
    }
  }
  let lastBpm = app.project.bpm
  const signatures = new Map<string, string>()
  // what makes a keys loop sound different; mute, volume and echo are moves, not re-renders
  const signatureOf = (tr: TrackData, clip: NonNullable<TrackData['session'][number]>): string =>
    JSON.stringify([clip, tr.kind, tr.patch, tr.drums, tr.sampler, tr.pads, tr.soundfont, tr.voice, tr.mixer.pan, tr.mixer.eq, tr.mixer.comp, tr.mixer.gate, tr.mixer.deEss, tr.mixer.duck, tr.mixer.sendA, app.project.bpm])
  /** seed the map after a (re)connect's direct sends, so the first later move does not read as a change */
  const reseedSignatures = (): void => {
    signatures.clear()
    for (const tr of app.project.tracks) tr.session.forEach((clip, scene) => {
      if (!clip || clip.audio) return
      signatures.set(`${tr.id}:${scene}`, signatureOf(tr, clip))
    })
  }
  const onEvent = (): void => {
    if (lastBpm !== app.project.bpm) {
      lastBpm = app.project.bpm
      sendTempo(app.transport.positionBeat())
    }
    for (const tr of app.project.tracks) tr.session.forEach((clip, scene) => {
      if (!clip || clip.audio) return
      const key = `${tr.id}:${scene}`
      const signature = signatureOf(tr, clip)
      if (signatures.get(key) !== signature) { signatures.set(key, signature); sendLoop(tr.id, scene) }
    })
    sync()
  }
  const events: DawEvent[] = ['clips', 'tracks', 'transport', 'mixer', 'project']
  const onMove = (move: LiveMove): void => {
    if (move.type === 'loop') sendLoop(move.trackId, move.scene)
    else if (move.type === 'fx') onEvent()
    else send(move)
  }
  for (const event of events) app.on(event, onEvent)
  app.liveMoveListeners.add(onMove)
  const session: LiveSession = {
    code, url, listeners: () => count, get ended() { return ended },
    onChange(fn) { observers.add(fn); return () => { observers.delete(fn) } },
    end(reason = 'performer ended') {
      if (ended) return
      send({ type: 'end', reason })
      ended = true
      clearTimeout(retry); clearInterval(ping); clearInterval(slipTimer)
      sessionStorage.removeItem(`tracks.live.${code}`)
      socket?.close()
      for (const event of events) app.off(event, onEvent)
      app.liveMoveListeners.delete(onMove)
      if (started) track('live_end', { reason })
      notify()
    },
  }
  app.liveConnection = session
  let firstResolve: (() => void) | undefined
  let firstReject: ((error: Error) => void) | undefined
  const firstOpen = new Promise<void>((resolve, reject) => { firstResolve = resolve; firstReject = reject })
  const connect = (): void => {
    if (ended) return
    const ws = new WebSocket(`${location.protocol === 'http:' ? 'ws:' : 'wss:'}//${location.host}/live/${encodeURIComponent(code)}?token=${encodeURIComponent(token)}`)
    socket = ws
    ws.onopen = () => {
      retries = 0
      firstResolve?.()
      firstResolve = undefined; firstReject = undefined
      state.clear()
      send({ type: 'meta', songName: app.project.name, scene: app.looperScene, listenersCap: 100 })
      sendTempo(app.transport.positionBeat())
      for (const tr of app.project.tracks) tr.session.forEach((clip, scene) => {
        if (!clip) return
        sendLoop(tr.id, scene)
        const launchBeat = app.liveLaunchBeat(tr.id, scene)
        if (launchBeat !== undefined) send({ type: 'launch', slot: `${tr.id}:${scene}`, atBeat: launchBeat })
      })
      sync()
      reseedSignatures()
      outbox.flush(send)
      ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }, 30_000)
      clearInterval(slipTimer); slipTimer = setInterval(watchSlip, 250)
    }
    ws.onmessage = event => {
      try {
        const message = JSON.parse(String(event.data)) as { type: string; n?: number; reason?: string }
        if (message.type === 'listeners' && typeof message.n === 'number') { count = message.n; notify() }
        if (message.type === 'ended') session.end(message.reason ?? 'room ended')
      } catch { /* ignore malformed frames */ }
    }
    ws.onerror = () => {
      if (firstReject) {
        firstReject(new Error('network'))
        firstResolve = undefined; firstReject = undefined
        session.end('connection failed')
      }
    }
    ws.onclose = () => {
      if (firstReject) { firstReject(new Error('network')); firstResolve = undefined; firstReject = undefined; session.end('connection failed') }
      clearInterval(ping); clearInterval(slipTimer)
      if (!ended) { retry = setTimeout(connect, [1000, 2000, 5000, 10000][Math.min(retries++, 3)]) }
    }
  }
  connect()
  await firstOpen
  started = true
  track('live_start')
  return session
}
