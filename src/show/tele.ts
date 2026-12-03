// CHIMERA's per-voice telemetry track (src/show/tele.ts and crates/chimera-cli/src/render.rs at 9ce7771):
// a "CHTL" header followed by little-endian f32 frames.
export interface TeleFrame {
  phLen: number; orLen: number; velumPort: number; f0: number; voicing: number
  pLung: number; outRms: number; rms: number; noiseLevel: number; noiseNode: number
  gate: number; clock: number; artic: number[]; phAreas: number[]; orAreas: number[]
  pressureRms: number[]; flow: number[]; glottalArea: number[]; glottalFlow: number[]
}

export class TeleTrack {
  private constructor(
    readonly sampleRate: number, readonly hop: number, readonly frames: number,
    readonly frameLen: number, readonly nArtic: number, readonly nPh: number,
    readonly nOr: number, readonly nScope: number,
    readonly body: { female: number; child: number }, private readonly data: TeleFrame[],
  ) {}

  static parse(bytes: Uint8Array): TeleTrack {
    if (bytes.byteLength < 48) throw new Error(`telemetry header: expected at least 48 bytes, actual ${bytes.byteLength}`)
    const magic = new TextDecoder().decode(bytes.subarray(0, 4))
    if (magic !== 'CHTL') throw new Error(`telemetry magic: expected CHTL, actual ${JSON.stringify(magic)}`)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const version = view.getUint32(4, true)
    if (version !== 1) throw new Error(`telemetry version: expected 1, actual ${version}`)
    const sampleRate = view.getUint32(8, true), hop = view.getUint32(12, true)
    const frames = view.getUint32(16, true), frameLen = view.getUint32(20, true)
    const nArtic = view.getUint32(24, true), nPh = view.getUint32(28, true)
    const nOr = view.getUint32(32, true), nScope = view.getUint32(36, true)
    const expectedLen = 11 + nArtic + 3 * (nPh + nOr) + 2 * nScope
    if (frameLen !== expectedLen) throw new Error(`telemetry frameLen: expected ${expectedLen}, actual ${frameLen}`)
    for (const [name, value] of [['frames', frames], ['hop', hop], ['sampleRate', sampleRate]] as const) {
      if (value < 1) throw new Error(`telemetry ${name}: expected at least 1, actual ${value}`)
    }
    const expectedBytes = 48 + 4 * frames * frameLen
    if (bytes.byteLength !== expectedBytes) throw new Error(`telemetry length: expected ${expectedBytes} bytes, actual ${bytes.byteLength}`)
    const data: TeleFrame[] = []
    let offset = 48
    const read = () => { const value = view.getFloat32(offset, true); offset += 4; return value }
    const take = (n: number) => Array.from({ length: n }, read)
    for (let i = 0; i < frames; i++) {
      const phLen = read(), orLen = read(), velumPort = read(), f0 = read(), voicing = read()
      const pLung = read(), outRms = read(), noiseLevel = read(), noiseNode = read(), gate = read(), clock = read()
      data.push({ phLen, orLen, velumPort, f0, voicing, pLung, outRms, rms: outRms, noiseLevel, noiseNode, gate, clock,
        artic: take(nArtic), phAreas: take(nPh), orAreas: take(nOr), pressureRms: take(nPh + nOr),
        flow: take(nPh + nOr), glottalArea: take(nScope), glottalFlow: take(nScope) })
    }
    return new TeleTrack(sampleRate, hop, frames, frameLen, nArtic, nPh, nOr, nScope,
      { female: view.getFloat32(40, true), child: view.getFloat32(44, true) }, data)
  }

  get frameRate(): number { return this.sampleRate / this.hop }
  get durationSec(): number { return (this.frames - 1) * this.hop / this.sampleRate }
  // Upstream clamps a non-finite time to the first frame, not the last.
  frameAt(t: number): TeleFrame {
    const i = Math.floor(t * this.frameRate + 1e-6)
    return this.data[Math.min(this.frames - 1, Math.max(0, Number.isFinite(i) ? i : 0))]
  }
}
