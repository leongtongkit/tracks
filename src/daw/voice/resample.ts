/** Streaming four-point Hermite interpolation, with three input samples of latency. */
export class Resampler {
  private window = [0, 0, 0, 0]
  private frac = 0
  private readonly step: number
  constructor(rateIn: number, rateOut: number) { this.step = rateIn / rateOut }
  need(outFrames: number): number {
    let frac = this.frac, n = 0
    for (let i = 0; i < outFrames; i++) { frac += this.step; while (frac >= 1) { frac -= 1; n++ } }
    return n
  }
  run(input: Float32Array, _out: Float32Array, outFrames: number, add: (i: number, y: number) => void): void {
    let at = 0
    for (let i = 0; i < outFrames; i++) {
      const [a, b, c, d] = this.window, t = this.frac
      const y = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
      add(i, y)
      this.frac += this.step
      while (this.frac >= 1) { this.frac -= 1; this.window[0] = this.window[1]; this.window[1] = this.window[2]; this.window[2] = this.window[3]; this.window[3] = input[at++] }
    }
  }
}
