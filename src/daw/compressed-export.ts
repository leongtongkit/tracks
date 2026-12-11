import { AudioBufferSource, BufferTarget, Mp4OutputFormat, OggOutputFormat, Output, Quality } from 'mediabunny'

// M4A (AAC) and Opus files made by the browser's own audio encoder (WebCodecs), packed into a file by
// Mediabunny. Loaded only when one of these exports is pressed; the audio never leaves the browser.
// The packer writes the encoder's start delay into the file (an MP4 edit list, the Ogg pre-skip), so
// players start on the song's first sample, as the WAV does. The encoder pads its last frame, so the
// end is then set to the song's own length (see setMp4Length and setOggOpusLength).

export type CompressedFormat = 'm4a' | 'opus'

// WebKit's Opus encoder cuts the bass (5 dB at 40-80 Hz) and starts the sound
// early, whatever it is asked — the same call boot.ts's export buttons make
// this check for; song files must not store degraded recordings either.
// Read lazily: this module also loads in node (vitest), where navigator.vendor
// does not exist.
export const withholdsOpus = (): boolean =>
  typeof navigator !== 'undefined' && (navigator.vendor ?? '').startsWith('Apple')

/**
 * True only where the export path would trust the browser's Opus encoder: a
 * real AudioEncoder that accepts opus, on a non-Apple engine. Song files above
 * the compression cap are only stored as opus when this holds; otherwise they
 * stay WAV-embedded (readers take both).
 */
export async function trustedOpusEncoder(): Promise<boolean> {
  if (withholdsOpus()) return false
  if (typeof AudioEncoder === 'undefined') return false
  try {
    const status = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48_000, numberOfChannels: 2 })
    return status.supported === true
  } catch {
    return false
  }
}

export async function encodeCompressed(buf: AudioBuffer, format: CompressedFormat, bitrate: number): Promise<Blob> {
  const output = new Output({
    format: format === 'm4a' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new OggOutputFormat(),
    target: new BufferTarget(),
  })
  const source = new AudioBufferSource({
    codec: format === 'm4a' ? 'aac' : 'opus',
    quality: new Quality({ bitrate }),
    // music, not speech: a speech setting cuts the bass (WebKit's Opus encoder does by default)
    onEncoderConfig: config => { if (config.opus) Object.assign(config.opus, { application: 'audio', signal: 'music' }) },
  })
  output.addAudioTrack(source)
  await output.start()
  await source.add(buf)
  source.close()
  await output.finalize()
  const bytes = new Uint8Array(output.target.buffer!)
  if (format === 'm4a') setMp4Length(bytes, buf.duration)
  else setOggOpusLength(bytes, buf.duration)
  return new Blob([bytes], { type: format === 'm4a' ? 'audio/mp4' : 'audio/ogg' })
}

/**
 * Shortens a one-track MP4 to `seconds`: the movie and track durations, and the edit list's last
 * segment (players stop where it ends, so the encoder's padding after the song is not heard).
 * Only ever shortens; a file without an edit list is left as it is.
 */
export function setMp4Length(bytes: Uint8Array, seconds: number): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const boxes = (start: number, end: number): Map<string, number[]> => {
    const found = new Map<string, number[]>()
    for (let o = start; o + 8 <= end;) {
      let size = view.getUint32(o)
      let header = 8
      if (size === 1) { size = Number(view.getBigUint64(o + 8)); header = 16 } else if (size === 0) size = end - o
      if (size < header) break
      const type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7])
      found.set(type, [...(found.get(type) ?? []), o + header, o + size])
      o += size
    }
    return found
  }
  const moov = boxes(0, bytes.length).get('moov')
  if (!moov) return
  const inMoov = boxes(moov[0], moov[1])
  const mvhd = inMoov.get('mvhd')
  const trak = inMoov.get('trak')
  if (!mvhd || !trak) return
  const v1 = (at: number): boolean => bytes[at] === 1
  const timescale = view.getUint32(mvhd[0] + (v1(mvhd[0]) ? 20 : 12))
  const length = Math.round(seconds * timescale)
  const shorten = (at: number, wide: boolean, to: number): void => {
    if (wide) { if (view.getBigUint64(at) > BigInt(to)) view.setBigUint64(at, BigInt(to)) }
    else if (view.getUint32(at) > to) view.setUint32(at, to)
  }
  const inTrak = boxes(trak[0], trak[1])
  const elst = inTrak.get('edts') && boxes(inTrak.get('edts')![0], inTrak.get('edts')![1]).get('elst')
  if (!elst) return
  const wide = v1(elst[0])
  const count = view.getUint32(elst[0] + 4)
  if (count < 1) return
  const entry = wide ? 20 : 12
  let before = 0 // the segments before the last one (an empty lead-in, if any)
  for (let i = 0; i < count - 1; i++) {
    const at = elst[0] + 8 + i * entry
    before += wide ? Number(view.getBigUint64(at)) : view.getUint32(at)
  }
  if (length <= before) return
  shorten(elst[0] + 8 + (count - 1) * entry, wide, length - before)
  shorten(mvhd[0] + (v1(mvhd[0]) ? 24 : 16), v1(mvhd[0]), length)
  const tkhd = inTrak.get('tkhd')
  if (tkhd) shorten(tkhd[0] + (v1(tkhd[0]) ? 28 : 20), v1(tkhd[0]), length)
}

let crcTable: Uint32Array | null = null
/** The Ogg page checksum: CRC-32, polynomial 0x04c11db7, not reflected, starting at 0. */
export function oggCrc(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let r = i << 24
      for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
      crcTable[i] = r >>> 0
    }
  }
  let crc = 0
  for (const b of bytes) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ b) & 0xff]) >>> 0
  return crc
}

/**
 * Shortens an Ogg Opus file to `seconds`: the last page's granule position (in 48 kHz samples, after
 * the pre-skip) tells players where the sound ends. Only ever shortens.
 */
export function setOggOpusLength(bytes: Uint8Array, seconds: number): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const pages: [number, number][] = []
  for (let o = 0; o + 27 <= bytes.length;) {
    if (view.getUint32(o) !== 0x4f676753) return // 'OggS'
    const segments = bytes[o + 26]
    let size = 27 + segments
    for (let i = 0; i < segments; i++) size += bytes[o + 27 + i]
    pages.push([o, size])
    o += size
  }
  if (pages.length < 2) return
  const head = pages[0][0] + 27 + bytes[pages[0][0] + 26]
  if (String.fromCharCode(...bytes.subarray(head, head + 8)) !== 'OpusHead') return
  const preSkip = view.getUint16(head + 10, true)
  const [at, size] = pages[pages.length - 1]
  const end = BigInt(preSkip + Math.round(seconds * 48000))
  if (view.getBigInt64(at + 6, true) <= end) return
  view.setBigInt64(at + 6, end, true)
  view.setUint32(at + 22, 0, true)
  view.setUint32(at + 22, oggCrc(bytes.subarray(at, at + size)), true)
}
