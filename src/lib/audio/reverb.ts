export interface Reverb {
  input: GainNode
  output: GainNode
  setWet(wet: number, preDelay: number): void
}

function createImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
  const sr = ctx.sampleRate
  const length = Math.max(1, Math.floor(sr * seconds))
  const buffer = ctx.createBuffer(2, length, sr)

  // Sparse early outdoor reflections (terrain / walls) + air-damped diffuse tail
  const earlyTaps = [0.011, 0.019, 0.031, 0.047, 0.068]

  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel)
    let lowpassed = 0

    for (let i = 0; i < length; i += 1) {
      const progress = i / length
      const decay = Math.pow(1 - progress, 2.35)
      const white = Math.random() * 2 - 1
      // Progressive air absorption: tail grows warmer as sound travels farther
      const damp = 0.55 + 0.4 * progress
      lowpassed = lowpassed * damp + white * (1 - damp)
      data[i] = lowpassed * decay * 0.85
    }

    for (let t = 0; t < earlyTaps.length; t += 1) {
      const tapSec = (earlyTaps[t] ?? 0.02) + (channel === 1 ? 0.004 : 0)
      const idx = Math.floor(tapSec * sr)
      if (idx > 0 && idx < length) {
        data[idx] = (data[idx] ?? 0) + (channel === 0 ? 1 : -1) * (0.28 / (t + 1))
      }
    }
  }

  return buffer
}

export function createReverb(ctx: AudioContext): Reverb {
  const input = ctx.createGain()
  const output = ctx.createGain()
  const dry = ctx.createGain()
  dry.gain.value = 0.85

  const preDelay = ctx.createDelay(0.2)
  preDelay.delayTime.value = 0.02

  const convolver = ctx.createConvolver()
  convolver.buffer = createImpulse(ctx, 3.2)

  const wet = ctx.createGain()
  wet.gain.value = 0.3

  input.connect(dry)
  dry.connect(output)
  input.connect(preDelay)
  preDelay.connect(convolver)
  convolver.connect(wet)
  wet.connect(output)

  return {
    input,
    output,
    setWet(wetLevel: number, delay: number): void {
      const now = ctx.currentTime
      preDelay.delayTime.setTargetAtTime(delay, now, 0.1)
      wet.gain.setTargetAtTime(wetLevel, now, 0.3)
      dry.gain.setTargetAtTime(1 - wetLevel * 0.5, now, 0.3)
    },
  }
}
