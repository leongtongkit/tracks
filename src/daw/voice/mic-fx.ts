// CHIMERA's close-mic effect for the beatbox (its AudioEngine at 9ce7771): low-end body, a little
// presence, a firm squeeze and make-up gain, with the same values.

export function micChain(ctx: BaseAudioContext): { input: AudioNode; output: AudioNode } {
  const body = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 120, gain: 9 })
  const presence = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 3500, Q: 0.8, gain: 3 })
  const squeeze = new DynamicsCompressorNode(ctx, { threshold: -28, knee: 8, ratio: 5, attack: 0.002, release: 0.12 })
  const makeUp = new GainNode(ctx, { gain: 2.2 })
  body.connect(presence).connect(squeeze).connect(makeUp)
  return { input: body, output: makeUp }
}

/** A rendered beat as the site plays it with Mic FX on. */
export async function bakeMic(buffer: AudioBuffer): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(1, buffer.length, buffer.sampleRate)
  const src = new AudioBufferSourceNode(ctx, { buffer })
  const chain = micChain(ctx)
  src.connect(chain.input)
  chain.output.connect(ctx.destination)
  src.start()
  return ctx.startRendering()
}
