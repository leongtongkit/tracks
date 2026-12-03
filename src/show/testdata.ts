// Test data builders shared by the show-import and telemetry tests: a minimal WAV and a minimal
// CHIMERA telemetry track, both built to the exact on-disk formats the parsers read.

export function wavBytes(sampleRate: number, dataSeconds: number): Uint8Array<ArrayBuffer> {
  const dataSize = Math.round(dataSeconds * sampleRate) * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const ascii = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)) }
  ascii(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); ascii(8, 'WAVE')
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  ascii(36, 'data'); view.setUint32(40, dataSize, true)
  return new Uint8Array(buffer)
}

export interface TeleFrameInput { f0: number; rms: number; clock: number; artic?: number[] }

// One telemetry frame is 185 f32: 11 scalars, 17 artic, 15 ph areas, 16 or areas,
// 31 pressureRms, 31 flow, 32 glottalArea, 32 glottalFlow.
export const TELE_FRAME_LEN = 185

export function teleBytes(frames: TeleFrameInput[], body: { female: number; child: number } = { female: 0, child: 0 }): Uint8Array<ArrayBuffer> {
  const count = frames.length
  const buffer = new ArrayBuffer(48 + 4 * TELE_FRAME_LEN * count)
  const view = new DataView(buffer)
  const ascii = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)) }
  ascii(0, 'CHTL'); view.setUint32(4, 1, true); view.setUint32(8, 48000, true); view.setUint32(12, 768, true)
  view.setUint32(16, count, true); view.setUint32(20, TELE_FRAME_LEN, true)
  view.setUint32(24, 17, true); view.setUint32(28, 15, true); view.setUint32(32, 16, true); view.setUint32(36, 32, true)
  view.setFloat32(40, body.female, true); view.setFloat32(44, body.child, true)
  let offset = 48
  const f32 = (value: number) => { view.setFloat32(offset, value, true); offset += 4 }
  const fill = (n: number, value: number) => { for (let i = 0; i < n; i++) f32(value) }
  for (const frame of frames) {
    f32(0); f32(0); f32(0); f32(frame.f0); f32(1); f32(0); f32(frame.rms); f32(0); f32(0); f32(1); f32(frame.clock)
    const artic = frame.artic ?? [0, 0, 0]
    for (let i = 0; i < 17; i++) f32(artic[i] ?? 0)
    fill(15, 0); fill(16, 0); fill(31, 0); fill(31, 0); fill(32, 0); fill(32, 0)
  }
  return new Uint8Array(buffer)
}
