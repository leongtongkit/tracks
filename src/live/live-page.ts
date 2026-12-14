import { beatAtTime, bestOffset, clockSample, type ClockSample, type Move, type RoomMessage } from '../worker/room-protocol'
import { gridBeat, gridTime, rebase, steer, type Grid, type Steer } from './grid'
import { t, translateDom } from '../i18n/i18n'
import { track } from '../daw/analytics'

translateDom()
const root = document.querySelector<HTMLElement>('#live-root')!
const song = document.querySelector<HTMLElement>('#song')!
const badge = document.querySelector<HTMLElement>('.badge')!
const label = document.querySelector<HTMLElement>('.label')!
const audience = document.querySelector<HTMLElement>('.audience')!
const count = document.querySelector<HTMLElement>('#count')!
count.textContent = t('Listening: {n}', { n: 0 })
const state = document.querySelector<HTMLElement>('#state')!
const play = document.querySelector<HTMLButtonElement>('#play')!
const volume = document.querySelector<HTMLInputElement>('#volume')!
type Loop = Extract<Move, { type: 'loop' }>
type Channel = { input: GainNode; lp: BiquadFilterNode; hp: BiquadFilterNode; gain: GainNode; send: GainNode }
type SlotState = { loop?: Loop; launch?: number; stop?: number; mute: boolean; volume: number; filter: number; echo: number; group: 'A' | 'B'; channel?: Channel; cursor?: number; audio?: AudioBufferSourceNode; nodes: Set<AudioScheduledSourceNode>; generation: number }
const slots = new Map<string, SlotState>()
const buffers = new Map<string, Promise<AudioBuffer>>()
let ctx: AudioContext | undefined, master: Channel | undefined, output: GainNode | undefined, echoBus: GainNode | undefined
let playing = false, ended = false, seeded = false, offset: number | null = null, maxListeners = 0
let anchorTime = Date.now(), anchorBeat = 0, bpm = 120, crossfade = 0.5, masterFilter = 0.5
const pings: ClockSample[] = [] // the last few pings' readings of the room clock; see bestOffset
// this page's grid (room beat -> its own audio time), set at Play; see grid.ts
let grid: Grid | undefined, steering: Steer = { lag: null, rate: 1 }, steeredAt = 0
const LOOKAHEAD = 0.25 // seconds: a loop is started this close to its first beat, so no later rate change can move its onset
let socket: WebSocket | undefined, pingTimer: ReturnType<typeof setInterval> | undefined, scheduler: ReturnType<typeof setInterval> | undefined, retry: ReturnType<typeof setTimeout> | undefined
const slotFor = (id: string | number): SlotState => {
  const key = String(id)
  let slot = slots.get(key)
  if (!slot) { slot = { mute: false, volume: 1, filter: 0.5, echo: 0, group: 'A', nodes: new Set(), generation: 0 }; slots.set(key, slot) }
  return slot
}
const roomBeat = () => beatAtTime(Date.now() + (offset ?? 0), anchorTime, anchorBeat, bpm)
/** (re)set the grid on the room's beat now; nothing playing moves with it, so callers restart what plays */
function regrid(): void {
  grid = ctx && playing ? { time: ctx.currentTime, beat: roomBeat(), bpm, rate: 1 } : undefined
  steering = { lag: null, rate: 1 }; steeredAt = ctx?.currentTime ?? 0
}
/** ease the grid toward the room's clock: every playing loop's rate moves together */
function follow(): void {
  if (!grid || !ctx) return
  const now = ctx.currentTime
  const next = steer(steering, (roomBeat() - gridBeat(grid, now)) * 60 / grid.bpm, now - steeredAt)
  steeredAt = now
  if (next === 'snap') { regrid(); for (const slot of slots.values()) clearSlot(slot); return }
  steering = next
  if (next.rate === grid.rate) return
  const at = now + 0.02
  grid = rebase(grid, at, next.rate)
  for (const slot of slots.values()) if (slot.audio && slot.loop) slot.audio.playbackRate.setValueAtTime(grid.bpm / slot.loop.origBpm * next.rate, at)
}
function makeChannel(destination: AudioNode): Channel {
  const input = ctx!.createGain(), lp = ctx!.createBiquadFilter(), hp = ctx!.createBiquadFilter(), gain = ctx!.createGain()
  lp.type = 'lowpass'; hp.type = 'highpass'; lp.Q.value = hp.Q.value = 0.71
  input.connect(lp); lp.connect(hp); hp.connect(gain); gain.connect(destination)
  const send = ctx!.createGain(); send.gain.value = 0; gain.connect(send); if (echoBus) send.connect(echoBus)
  return { input, lp, hp, gain, send }
}
function filter(channel: Channel, value: number): void {
  const x = Math.max(0, Math.min(1, value))
  channel.lp.frequency.setTargetAtTime(x >= 0.5 ? 20000 : 20000 * Math.pow(120 / 20000, (0.5 - x) * 2), ctx!.currentTime, 0.01)
  channel.hp.frequency.setTargetAtTime(x <= 0.5 ? 20 : 20 * Math.pow(8000 / 20, (x - 0.5) * 2), ctx!.currentTime, 0.01)
}
function updateSlot(slot: SlotState): void {
  if (!slot.channel) return
  filter(slot.channel, slot.filter)
  slot.channel.send.gain.setTargetAtTime(Math.max(0, slot.echo), ctx!.currentTime, 0.02)
  const x = Math.max(0, Math.min(1, crossfade))
  const fade = slot.group === 'B' ? Math.sin(x * Math.PI / 2) : Math.cos(x * Math.PI / 2)
  slot.channel.gain.gain.setTargetAtTime(slot.mute ? 0 : Math.max(0, slot.volume) * fade, ctx!.currentTime, 0.01)
}
function channelFor(slot: SlotState): Channel {
  if (!slot.channel) { slot.channel = makeChannel(master!.input); updateSlot(slot) }
  return slot.channel
}
function clearSlot(slot: SlotState): void {
  slot.generation++
  for (const node of slot.nodes) { try { node.stop() } catch { /* already stopped */ } }
  slot.nodes.clear(); slot.audio = undefined; slot.cursor = undefined
}
/**
 * Decoders differ in how much of the encoder's padding they trim, so a loop can decode a little
 * shorter than its musical length. Give it a silent tail: it then wraps on the beat rather than
 * early on every pass, and a loop started part way through lands where the grid says.
 */
function toMusicalLength(buffer: AudioBuffer, loop: Loop): AudioBuffer {
  const frames = Math.round(loop.lengthBeats * 60 / loop.origBpm * buffer.sampleRate)
  if (!(buffer.length < frames)) return buffer
  const padded = ctx!.createBuffer(buffer.numberOfChannels, frames, buffer.sampleRate)
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) padded.copyToChannel(buffer.getChannelData(ch), ch)
  return padded
}
function decode(loop: Loop): Promise<AudioBuffer> {
  const key = `${loop.slot}:${loop.seq}`
  let result = buffers.get(key)
  if (!result) {
    result = Promise.resolve().then(() => {
      const raw = atob(loop.b64), bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      return ctx!.decodeAudioData(bytes.buffer.slice(0)).catch(async error => {
        console.error('Live loop decodeAudioData failed', { slot: loop.slot, seq: loop.seq, format: loop.format, error })
        const { Input, BufferSource, AudioBufferSink, MP4, OGG } = await import('mediabunny')
        const input = new Input({ source: new BufferSource(bytes.buffer), formats: [MP4, OGG] })
        try {
          const track = await input.getPrimaryAudioTrack()
          if (!track) throw new Error('Live loop has no audio track')
          const chunks: AudioBuffer[] = []
          for await (const { buffer } of new AudioBufferSink(track).buffers()) chunks.push(buffer)
          if (!chunks.length) throw new Error('Live loop decoded no audio')
          const first = chunks[0], length = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
          const decoded = ctx!.createBuffer(first.numberOfChannels, length, first.sampleRate)
          let position = 0
          for (const chunk of chunks) {
            if (chunk.sampleRate !== first.sampleRate || chunk.numberOfChannels !== first.numberOfChannels) throw new Error('Live loop audio format changed during decode')
            for (let ch = 0; ch < first.numberOfChannels; ch++) decoded.copyToChannel(chunk.getChannelData(ch), ch, position)
            position += chunk.length
          }
          return decoded
        } finally { input.dispose() }
      })
    })
    result = result.then(buffer => toMusicalLength(buffer, loop)).catch(error => { console.error('Live loop decode failed', { slot: loop.slot, seq: loop.seq, format: loop.format, error }); throw error })
    buffers.set(key, result)
  }
  return result
}
function tick(): void {
  if (!playing || !ctx || ctx.state !== 'running') return
  if (!grid) regrid()
  follow()
  const beat = gridBeat(grid!, ctx.currentTime)
  for (const slot of slots.values()) {
    const loop = slot.loop
    if (!loop || !(loop.lengthBeats > 0) || slot.launch === undefined) continue
    if (slot.stop !== undefined && beat >= slot.stop) { clearSlot(slot); slot.launch = undefined; continue }
    if (slot.audio || slot.cursor !== undefined) continue
    if (gridTime(grid!, slot.launch) - ctx.currentTime > LOOKAHEAD) { void decode(loop).catch(() => { /* logged in decode */ }); continue }
    const expected = loop, generation = slot.generation
    slot.cursor = slot.launch
    void decode(loop).then(buffer => {
      const g = grid
      if (!playing || !g || slot.generation !== generation || slot.loop !== expected || slot.launch === undefined || slot.audio || slot.cursor === undefined) return
      const source = ctx!.createBufferSource()
      // loop on the MUSICAL length, never the decoded length: Firefox decodes
      // an M4A with the encoder's padding still attached as silent tail (~19 ms
      // longer than the music) while other decoders trim it — the music starts
      // at sample 0 everywhere, so loop [0, musical length] and the extra tail
      // never plays
      const passSeconds = loop.lengthBeats * 60 / loop.origBpm
      const span = Math.min(buffer.duration, passSeconds)
      source.buffer = buffer; source.loop = true
      source.loopStart = 0; source.loopEnd = span
      source.playbackRate.value = g.bpm / loop.origBpm * g.rate
      source.connect(channelFor(slot).input)
      const at = ctx!.currentTime, current = gridBeat(g, at), startBeat = Math.max(current, slot.launch)
      if (slot.stop !== undefined && startBeat >= slot.stop) { source.disconnect(); slot.cursor = undefined; return }
      const phase = ((startBeat - slot.launch) % loop.lengthBeats + loop.lengthBeats) % loop.lengthBeats
      slot.audio = source; slot.nodes.add(source)
      source.onended = () => { slot.nodes.delete(source); if (slot.audio === source) slot.audio = undefined }
      source.start(Math.max(at, gridTime(g, startBeat)), phase / loop.lengthBeats * span)
      if (slot.stop !== undefined) source.stop(Math.max(ctx!.currentTime, gridTime(g, slot.stop)))
    }).catch(error => { console.error('Live loop playback failed', { slot: loop.slot, seq: loop.seq, error }); if (slot.generation === generation) { clearSlot(slot); slot.cursor = slot.launch } })
  }
}
function apply(message: Move): void {
  if (message.type === 'tempo') {
    const restart = message.bpm !== bpm
    anchorTime = typeof message.doNow === 'number' ? message.doNow : Date.now() + (offset ?? 0); anchorBeat = message.beat; bpm = message.bpm
    // a new tempo restarts every loop at its new speed; the same tempo is the performer
    // re-anchoring its own clock, which the grid eases to with nothing restarted
    if (restart) { regrid(); for (const slot of slots.values()) clearSlot(slot) }
  } else if (message.type === 'meta') song.textContent = message.songName || t('Live session')
  else if (message.type === 'xfade') { crossfade = message.pos; for (const slot of slots.values()) updateSlot(slot) }
  else if (message.type === 'filter' && message.slot === 'master') { masterFilter = Number(message.params.value); if (master && Number.isFinite(masterFilter)) filter(master, masterFilter) }
  else if ('slot' in message) {
    const slot = slotFor(message.slot)
    if (message.type === 'loop') { clearSlot(slot); slot.loop = message }
    else if (message.type === 'launch') { clearSlot(slot); slot.launch = message.atBeat; slot.stop = undefined }
    else if (message.type === 'stop') { slot.stop = message.atBeat; if (slot.audio && ctx && grid) { try { slot.audio.stop(Math.max(ctx.currentTime, gridTime(grid, message.atBeat))) } catch { /* already stopped */ } } }
    else if (message.type === 'mute') slot.mute = message.on
    else if (message.type === 'volume') slot.volume = message.v
    else if (message.type === 'echo') slot.echo = message.send
    else if (message.type === 'filter') { if (typeof message.params.value === 'number') slot.filter = message.params.value; slot.group = message.params.group === 'B' ? 'B' : 'A' }
    updateSlot(slot)
  }
  tick()
}
function finish(reason: string, full = false): void {
  if (ended) return
  ended = true; playing = false; clearInterval(pingTimer); clearInterval(scheduler); clearTimeout(retry)
  for (const slot of slots.values()) clearSlot(slot)
  socket?.close(); play.disabled = true
  badge.style.display = 'none'; audience.style.display = 'none'; label.style.display = 'none'; play.textContent = t('Play') // nothing still claims to be playing once the room is over
  state.textContent = full ? t('This room is full.') : t('This live session has ended.')
  if (!full && seeded) track('live_end', { reason }) // only a set the listener was in; a dead link is not one
}
function connect(): void {
  if (ended) return
  state.textContent = t('Connecting…')
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/live/${encodeURIComponent(root.dataset.code ?? '')}`)
  socket = ws
  const ping = () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })) }
  // a few pings while the page settles, so at least one round trip lands while it is not busy
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'hello' })); ping(); for (const delay of [250, 500, 2000, 4000]) setTimeout(ping, delay); pingTimer = setInterval(ping, 30_000) }
  ws.onmessage = event => {
    let message: RoomMessage
    try { message = JSON.parse(String(event.data)) as RoomMessage } catch (error) { console.error('Live message decode failed', error); return }
    if (message.type === 'pong') { pings.push(clockSample(message.t, Date.now(), message.doNow)); if (pings.length > 6) pings.shift(); offset = bestOffset(pings) }
    else if (message.type === 'seed') {
      for (const slot of slots.values()) { clearSlot(slot); slot.channel?.input.disconnect() }
      slots.clear(); anchorTime = message.barClock.doNow; anchorBeat = message.barClock.beat; bpm = message.barClock.bpm
      if (offset === null) offset = message.barClock.doNow - Date.now() // one way only: the first pong replaces it
      regrid()
      for (const loop of message.loops) if (loop.type === 'loop') apply(loop)
      const moves = Object.values(message.stateSnapshot) as Move[]
      for (const move of moves) if (move.type !== 'tempo') apply(move)
      track('live_join', { late: moves.some(move => move.type === 'launch') ? 1 : 0 })
      seeded = true; state.textContent = ''; play.disabled = false; tick()
    } else if (message.type === 'listeners') { count.textContent = t('Listening: {n}', { n: message.n }); if (message.n > maxListeners) { maxListeners = message.n; track('live_listeners', { max: maxListeners }) } }
    else if (message.type === 'full') finish('full', true)
    else if (message.type === 'ended') finish(message.reason)
    else apply(message)
  }
  ws.onclose = () => { clearInterval(pingTimer); if (!ended) { state.textContent = t('Connecting…'); retry = setTimeout(connect, 2000) } }
}
play.disabled = true
play.addEventListener('click', () => {
  if (!seeded || ended) return
  if (!ctx) {
    ctx = new AudioContext(); output = ctx.createGain(); output.gain.value = Number(volume.value); output.connect(ctx.destination)
    master = makeChannel(output); filter(master, masterFilter)
    echoBus = ctx.createGain(); const delay = ctx.createDelay(2), damp = ctx.createBiquadFilter(), feedback = ctx.createGain()
    delay.delayTime.value = 0.32; damp.type = 'lowpass'; damp.frequency.value = 4200; feedback.gain.value = 0.38
    echoBus.connect(delay); delay.connect(damp); damp.connect(feedback); feedback.connect(delay); damp.connect(master.input)
  }
  if (playing) { playing = false; regrid(); for (const slot of slots.values()) clearSlot(slot); play.textContent = t('Play') }
  else { playing = true; void ctx.resume().then(() => { regrid(); tick() }).catch(error => { console.error('Live audio resume failed', error) }); play.textContent = t('Pause') }
})
volume.addEventListener('input', () => { if (output) output.gain.value = Number(volume.value) })
scheduler = setInterval(tick, 50)
// bare /live (no room code) has no room to join: say so rather than retry a socket that cannot open
if (root.dataset.code) connect(); else finish('no room code')
