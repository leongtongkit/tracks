// CHIMERA's per-voice telemetry track (src/show/tele.ts and crates/chimera-cli/src/render.rs at 9ce7771):
// a "CHTL" header followed by little-endian f32 frames. An imported show's voices carry one, and so does
// every sung, spoken, played and beat clip the studio renders. Frames are read when asked for, as views
// on the file's numbers, so a long song keeps only the file in memory.
export interface TeleFrame {
  phLen: number; orLen: number; velumPort: number; f0: number; voicing: number
  pLung: number; outRms: number; rms: number; noiseLevel: number; noiseNode: number
  gate: number; clock: number; artic: Float32Array; phAreas: Float32Array; orAreas: Float32Array
  pressureRms: Float32Array; flow: Float32Array; glottalArea: Float32Array; glottalFlow: Float32Array
}

export class TeleTrack {
  private constructor(
    readonly sampleRate: number, readonly hop: number, readonly frames: number,
    readonly frameLen: number, readonly nArtic: number, readonly nPh: number,
    readonly nOr: number, readonly nScope: number,
    readonly body: { female: number; child: number }, private readonly data: Float32Array,
  ) {}
  private last: { i: number; frame: TeleFrame } | null = null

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
    // a view on the numbers where they sit (little-endian, as every browser's typed arrays are), else a copy
    const at = bytes.byteOffset + 48, count = frames * frameLen
    const data = at % 4 === 0 ? new Float32Array(bytes.buffer, at, count) : new Float32Array(bytes.slice(48).buffer, 0, count)
    return new TeleTrack(sampleRate, hop, frames, frameLen, nArtic, nPh, nOr, nScope,
      { female: view.getFloat32(40, true), child: view.getFloat32(44, true) }, data)
  }

  get frameRate(): number { return this.sampleRate / this.hop }
  get durationSec(): number { return (this.frames - 1) * this.hop / this.sampleRate }
  // Upstream clamps a non-finite time to the first frame, not the last.
  frameAt(t: number): TeleFrame {
    const i = Math.floor(t * this.frameRate + 1e-6)
    return this.frame(Math.min(this.frames - 1, Math.max(0, Number.isFinite(i) ? i : 0)))
  }
  private frame(i: number): TeleFrame {
    if (this.last?.i === i) return this.last.frame
    const d = this.data, o = i * this.frameLen
    let k = o + 11
    const take = (n: number) => d.subarray(k, (k += n))
    const frame = { phLen: d[o], orLen: d[o + 1], velumPort: d[o + 2], f0: d[o + 3], voicing: d[o + 4], pLung: d[o + 5],
      outRms: d[o + 6], rms: d[o + 6], noiseLevel: d[o + 7], noiseNode: d[o + 8], gate: d[o + 9], clock: d[o + 10],
      artic: take(this.nArtic), phAreas: take(this.nPh), orAreas: take(this.nOr), pressureRms: take(this.nPh + this.nOr),
      flow: take(this.nPh + this.nOr), glottalArea: take(this.nScope), glottalFlow: take(this.nScope) }
    this.last = { i, frame }
    return frame
  }
}
