import type { DawApp, DawEvent, LiveMove } from '../daw-app'
import { sampleStore } from '../samples'
import { track } from '../analytics'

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
  let queue = Promise.resolve()
  const observers = new Set<() => void>()
  const notify = (): void => { for (const fn of observers) fn() }
  const send = (message: Record<string, unknown>): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...message, seq: ++seq }))
  }
  const sendLoop = (trackId: string, scene: number): void => {
    const clip = app.track(trackId)?.session[scene]
    if (!clip) return
    const slot = `${trackId}:${scene}`
    const base = { type: 'loop', slot, clipId: clip.id, lengthBeats: clip.length }
    if (!clip.audio) {
      const notes = clip.notes.map(note => ({ ...note }))
      queue = queue.then(() => { if (!ended) send({ ...base, kind: 'keys', notes }) })
      return
    }
    const buffer = sampleStore.get(clip.audio.sampleId)
    const origBpm = clip.audio.origBpm ?? app.project.bpm
    if (!buffer) return
    queue = queue.then(async () => {
      if (ended) return
      try {
        const { encodeCompressed } = await import('../compressed-export')
        const blob = await encodeCompressed(buffer, 'opus', 96_000)
        if (blob.size > 1_048_576 || ended) return
        const bytes = new Uint8Array(await blob.arrayBuffer())
        let binary = ''
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        send({ ...base, kind: 'audio', origBpm, opusB64: btoa(binary) })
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
      changed(`volume:${slot}`, { type: 'volume', slot, v: tr.mixer.volume })
      changed(`filter:${slot}`, { type: 'filter', slot, params: { value: app.looperSlotFilter(tr.id), group: app.looperGroup(tr.id) } })
    }
  }
  let lastBpm = app.project.bpm
  const onEvent = (): void => {
    if (lastBpm !== app.project.bpm) {
      lastBpm = app.project.bpm
      send({ type: 'tempo', bpm: lastBpm, beat: app.transport.positionBeat() })
    }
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
      clearTimeout(retry); clearInterval(ping)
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
      send({ type: 'tempo', bpm: app.project.bpm, beat: app.transport.positionBeat() })
      for (const tr of app.project.tracks) tr.session.forEach((clip, scene) => {
        if (!clip) return
        sendLoop(tr.id, scene)
        if (app.isSlotPlaying(tr.id, scene)) send({ type: 'launch', slot: `${tr.id}:${scene}`, atBeat: app.transport.positionBeat() })
      })
      sync()
      ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }, 30_000)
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
      clearInterval(ping)
      if (!ended) { retry = setTimeout(connect, [1000, 2000, 5000, 10000][Math.min(retries++, 3)]) }
    }
  }
  connect()
  await firstOpen
  started = true
  track('live_start')
  return session
}
