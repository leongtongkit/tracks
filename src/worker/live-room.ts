import { HARD_CAP_MS, beatAtTime, canWrite, deadlineReason, hashesMatch, listenerFull, nextDeadline, sha256, type Move, type Role } from './room-protocol'

type Attachment = { role: Role }
interface Socket extends WebSocket { serializeAttachment(value: Attachment): void; deserializeAttachment(): Attachment | null }
interface Storage { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void>; list<T>(options: { prefix: string }): Promise<Map<string, T>>; deleteAll(): Promise<void>; setAlarm(time: number): Promise<void> }
interface State { storage: Storage; acceptWebSocket(socket: Socket): void; getWebSockets(): Socket[]; blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> }
interface Clock { anchorTime: number; anchorBeat: number; bpm: number }
interface Room { created: number; goneAt: number | null; joined: boolean; tokenHash: string; clock: Clock; snapshot: Record<string, unknown>; seq: number }
declare const WebSocketPair: { new(): { 0: Socket; 1: Socket } }
const safeCloseCode = (code: number) => Number.isInteger(code) && ((code >= 1000 && code <= 1003) || (code >= 3000 && code <= 4999)) ? code : 1000
const send = (socket: Socket, value: unknown) => { try { socket.send(JSON.stringify(value)) } catch { /* socket already closed */ } }
export class LiveRoom {
  constructor(private state: State) {}
  private async schedule(room: Room) { await this.state.storage.setAlarm(nextDeadline(room.created, room.goneAt)) }
  private broadcast(value: unknown) { for (const ws of this.state.getWebSockets()) if (ws.deserializeAttachment()?.role === 'listener') send(ws, value) }
  // listener-count changes go to EVERY socket (the performer shows the count too)
  private liveCount() { const n = this.listeners(); for (const ws of this.state.getWebSockets()) send(ws, { type: 'listeners', n }) }
  private listeners() { return this.state.getWebSockets().filter(ws => ws.deserializeAttachment()?.role === 'listener').length }
  private async end(reason: string) {
    for (const ws of this.state.getWebSockets()) { send(ws, { type: 'ended', reason }); try { ws.close(1000, reason.slice(0, 123)) } catch { /* already closed */ } }
    await this.state.storage.deleteAll()
  }
  // a page cannot read a refused handshake's status (a 404 just looks like a dropped line and
  // the page retries for ever), so a room that is over or never existed opens the socket,
  // says it has ended and closes it
  private over(reason: string): Response {
    const pair = new WebSocketPair()
    const server = pair[1]
    this.state.acceptWebSocket(server); server.serializeAttachment({ role: 'pending' })
    send(server, { type: 'ended', reason }); try { server.close(1000, reason.slice(0, 123)) } catch { /* already closed */ }
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/init') return this.state.blockConcurrencyWhile(async () => {
      if (await this.state.storage.get<Room>('room')) return new Response('already initialized', { status: 409 })
      const { tokenHash } = await request.json() as { tokenHash: string }
      if (!/^[a-f0-9]{64}$/.test(tokenHash)) return new Response('invalid hash', { status: 400 })
      const now = Date.now()
      const room: Room = { created: now, goneAt: now, joined: false, tokenHash, clock: { anchorTime: now, anchorBeat: 0, bpm: 120 }, snapshot: {}, seq: -1 }
      await this.state.storage.put('room', room)
      await this.schedule(room)
      return new Response(null, { status: 201 })
    })
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('upgrade required', { status: 426 })
    const room = await this.state.storage.get<Room>('room')
    const reason = room && deadlineReason(Date.now(), room.created, room.goneAt, room.joined)
    if (reason) await this.end(reason)
    if (!room || reason) return this.over(reason || 'room not found')
    const pair = new WebSocketPair()
    const server = pair[1]
    this.state.acceptWebSocket(server)
    const token = url.searchParams.get('token')
    if (token !== null) {
      if (!hashesMatch(room.tokenHash, await sha256(token))) { server.serializeAttachment({ role: 'pending' }); server.close(4401, 'unauthorized') }
      else {
        for (const old of this.state.getWebSockets()) if (old !== server && old.deserializeAttachment()?.role === 'performer') { old.serializeAttachment({ role: 'pending' }); try { old.close(1000, 'replaced') } catch { /* already closed */ } }
        server.serializeAttachment({ role: 'performer' })
        room.joined = true; room.goneAt = null
        await this.state.storage.put('room', room); await this.schedule(room)
      }
    } else server.serializeAttachment({ role: 'pending' })
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
  }
  async webSocketMessage(ws: Socket, raw: string | ArrayBuffer) {
    const room = await this.state.storage.get<Room>('room')
    if (!room) { ws.close(1000, 'room ended'); return }
    const reason = deadlineReason(Date.now(), room.created, room.goneAt, room.joined)
    if (reason) { await this.end(reason); return }
    if (typeof raw !== 'string' || raw.length > 1_500_000) { ws.close(1009, 'message too large'); return }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { ws.close(1003, 'invalid JSON'); return }
    if (typeof parsed !== 'object' || parsed === null) return
    const message = parsed as Record<string, unknown>
    if (typeof message.type !== 'string') return
    const role = ws.deserializeAttachment()?.role ?? 'pending'
    if (!canWrite(role, message.type)) { ws.close(4403, 'forbidden'); return }
    if (message.type === 'ping') { if (role !== 'pending' && typeof message.t === 'number') send(ws, { type: 'pong', t: message.t, doNow: Date.now() }); return }
    if (message.type === 'hello') {
      if (role !== 'pending') return
      if (listenerFull(this.listeners())) { send(ws, { type: 'full' }); ws.close(1000, 'full'); return }
      ws.serializeAttachment({ role: 'listener' })
      const now = Date.now(); const clock = room.clock
      const loops = [...(await this.state.storage.list<Move>({ prefix: 'loop:' })).values()]
      send(ws, { type: 'seed', stateSnapshot: room.snapshot, loops, barClock: { doNow: now, beat: beatAtTime(now, clock.anchorTime, clock.anchorBeat, clock.bpm), bpm: clock.bpm }, roomEndsAt: room.created + HARD_CAP_MS })
      this.liveCount(); return
    }
    if (!['loop', 'launch', 'stop', 'mute', 'volume', 'echo', 'xfade', 'filter', 'tempo', 'meta', 'end'].includes(message.type) || typeof message.seq !== 'number' || !Number.isSafeInteger(message.seq) || message.seq <= room.seq) return
    if (message.type === 'loop') {
      if (Object.keys(message).some(key => !['type', 'slot', 'clipId', 'lengthBeats', 'origBpm', 'format', 'b64', 'seq'].includes(key))) return
      if ((typeof message.slot !== 'string' && typeof message.slot !== 'number') || typeof message.clipId !== 'string' || typeof message.lengthBeats !== 'number' || !Number.isFinite(message.lengthBeats) || message.lengthBeats <= 0 || typeof message.origBpm !== 'number' || !Number.isFinite(message.origBpm) || message.origBpm <= 0 || (message.format !== 'opus' && message.format !== 'm4a') || typeof message.b64 !== 'string' || message.b64.length > 1_398_104 || 'kind' in message || 'notes' in message || 'opusB64' in message) return
      try { if (atob(message.b64).length > 1_048_576) return } catch { return }
      await this.state.storage.put(`loop:${message.slot}`, message)
    }
    if ((message.type === 'launch' || message.type === 'stop') && (typeof message.atBeat !== 'number' || !Number.isFinite(message.atBeat))) return
    if (message.type === 'volume' && (typeof message.v !== 'number' || !Number.isFinite(message.v))) return
    if (message.type === 'echo' && (typeof message.send !== 'number' || !Number.isFinite(message.send))) return
    if (message.type === 'xfade' && (typeof message.pos !== 'number' || !Number.isFinite(message.pos))) return
    if (message.type === 'tempo') {
      if (typeof message.bpm !== 'number' || !Number.isFinite(message.bpm) || message.bpm <= 0 || typeof message.beat !== 'number' || !Number.isFinite(message.beat)) return
      // v1.3: a tempo event means "at receipt my position is `beat` and the tempo is now
      // `bpm`" - anchor at DO receipt time. Anchoring the beat under the OLD clock breaks
      // a Go-live started mid-session (the room clock was still at its init 0/120).
      room.clock = { anchorTime: Date.now(), anchorBeat: message.beat, bpm: message.bpm }
      // listeners anchor on the room's own receipt time, not on when their tab got the message
      message.doNow = room.clock.anchorTime
    }
    if (message.type === 'meta') { if (typeof message.songName !== 'string') return; message.songName = message.songName.slice(0, 200); message.listenersCap = 100 }
    room.seq = message.seq
    if (message.type === 'end') { await this.end(typeof message.reason === 'string' ? message.reason : 'performer ended'); return }
    if (message.type !== 'loop') {
      const key = ['launch', 'stop'].includes(message.type) ? `play:${message.slot}` : ['mute', 'volume', 'filter', 'echo'].includes(message.type) ? `${message.type}:${message.slot}` : message.type
      room.snapshot[key] = message
    }
    await this.state.storage.put('room', room)
    this.broadcast(message)
  }
  async webSocketClose(ws: Socket, code: number) {
    const role = ws.deserializeAttachment()?.role
    try { ws.close(safeCloseCode(code)) } catch { /* already closed */ }
    ws.serializeAttachment({ role: 'pending' })
    if (role === 'listener') this.liveCount()
    if (role === 'performer') {
      const room = await this.state.storage.get<Room>('room')
      if (room && !this.state.getWebSockets().some(s => s !== ws && s.deserializeAttachment()?.role === 'performer')) { room.goneAt = Date.now(); await this.state.storage.put('room', room); await this.schedule(room) }
    }
  }
  async webSocketError(ws: Socket) { await this.webSocketClose(ws, 1011) }
  async alarm() { const room = await this.state.storage.get<Room>('room'); if (!room) return; const reason = deadlineReason(Date.now(), room.created, room.goneAt, room.joined); if (reason) await this.end(reason); else await this.schedule(room) }
}
