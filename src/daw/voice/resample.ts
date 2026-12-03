/** Streaming four-point Hermite interpolation, with three input samples of latency. Allocation-free, for the audio thread. */
export class Resampler {
  private w0 = 0
  private w1 = 0
  private w2 = 0
  private w3 = 0
  private frac = 0
  private readonly step: number
  constructor(rateIn: number, rateOut: number) { this.step = rateIn / rateOut }
  /** Exactly how many input frames the next `run` of `outFrames` consumes. */
  need(outFrames: number): number {
    let frac = this.frac, n = 0
    for (let i = 0; i < outFrames; i++) { frac += this.step; while (frac >= 1) { frac -= 1; n++ } }
    return n
  }
  /** Writes `outFrames` resampled frames into `out`, reading the `need(outFrames)` frames of `input`. */
  run(input: Float32Array, out: Float32Array, outFrames: number): void {
    let at = 0, a = this.w0, b = this.w1, c = this.w2, d = this.w3, t = this.frac
    for (let i = 0; i < outFrames; i++) {
      out[i] = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
      t += this.step
      while (t >= 1) { t -= 1; a = b; b = c; c = d; d = input[at++] }
    }
    this.w0 = a; this.w1 = b; this.w2 = c; this.w3 = d; this.frac = t
  }
}
