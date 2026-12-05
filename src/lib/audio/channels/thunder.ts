import type { AudioEvent } from '../../domain/events'
import { clamp } from '../../domain/units'
import type { InstrumentChannel } from '../engine'
import { createNoiseBuffer } from '../noise'

interface ThunderTarget {
  level: number
}

const RUMBLE_MIN = 3.2
const RUMBLE_MAX = 6.5
const RUMBLE_TOP = 180
const RUMBLE_FLOOR = 45
const SHADOW_TOP = 140
const SHADOW_FLOOR = 85
const CRACK_MIN_HZ = 1000
const CRACK_STEP_HZ = 2200
const CRACK_SECONDS = 0.05
const REFLECTIONS: ReadonlyArray<{ delay: number; gain: number; pan: number }> = [
  { delay: 0.19, gain: 0.58, pan: -0.55 },
  { delay: 0.47, gain: 0.36, pan: 0.62 },
  { delay: 0.89, gain: 0.22, pan: -0.35 },
]

export class ThunderChannel implements InstrumentChannel {
  readonly output: GainNode

  private readonly noise: AudioBuffer
  private readonly live = new Set<AudioBufferSourceNode>()
  private level = 0
  private peak = 1

  constructor(private readonly ctx: AudioContext) {
    this.output = ctx.createGain()
    this.output.gain.value = 0
    this.noise = createNoiseBuffer(ctx, 7)
  }

  update(target: unknown, tau: number): void {
    this.level = (target as ThunderTarget).level
    this.output.gain.setTargetAtTime(this.level * this.peak, this.ctx.currentTime, tau)
  }

  fire(event: AudioEvent): void {
    if (event.type !== 'thunder-crack') return
    const strength = clamp(event.strength, 0, 1)
    this.peak = 0.4 + 0.6 * strength
    // Ensure manual spark triggers are audible even on clear-sky locations
    const effective = Math.max(this.level, 0.85) * this.peak
    this.output.gain.setTargetAtTime(effective, this.ctx.currentTime, 0.04)
    this.rumble(strength)
    this.crack(strength, 0.02)
    // Branched lightning leader micro-crackles on strong strikes
    if (strength > 0.45) {
      this.crack(strength * 0.65, 0.075)
      this.crack(strength * 0.4, 0.14)
    }
  }

  private rumble(strength: number): void {
    const ctx = this.ctx
    const now = ctx.currentTime
    const distance = 1 - strength
    const duration = RUMBLE_MIN + (RUMBLE_MAX - RUMBLE_MIN) * strength
    const nodes: AudioNode[] = []

    const source = ctx.createBufferSource()
    source.buffer = this.noise

    // Distance rolls the highs off the direct path.
    const lowpass = ctx.createBiquadFilter()
    lowpass.type = 'lowpass'
    lowpass.Q.value = 1.1
    lowpass.frequency.setValueAtTime(RUMBLE_TOP - 60 * distance, now)
    lowpass.frequency.exponentialRampToValueAtTime(
      RUMBLE_FLOOR * (1 - 0.5 * distance),
      now + duration,
    )

    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(0.0001, now)
    envelope.gain.linearRampToValueAtTime(strength * 1.15, now + 0.16)
    envelope.gain.exponentialRampToValueAtTime(0.0001, now + duration)

    source.connect(lowpass)
    lowpass.connect(envelope)
    envelope.connect(this.output)
    nodes.push(lowpass, envelope)

    // Stereo terrain reflections roll thunder across the horizon.
    const sideFlip = Math.random() > 0.5 ? 1 : -1
    for (const reflection of REFLECTIONS) {
      const delay = ctx.createDelay(2)
      delay.delayTime.value = reflection.delay + Math.random() * 0.22
      const shade = ctx.createBiquadFilter()
      shade.type = 'lowpass'
      shade.frequency.value = SHADOW_TOP - (SHADOW_TOP - SHADOW_FLOOR) * distance
      shade.Q.value = 0.8
      const gain = ctx.createGain()
      gain.gain.value = reflection.gain * (1 - 0.35 * distance)
      const panner = ctx.createStereoPanner()
      panner.pan.value = reflection.pan * sideFlip

      source.connect(delay)
      delay.connect(shade)
      shade.connect(gain)
      gain.connect(panner)
      panner.connect(this.output)
      nodes.push(delay, shade, gain, panner)
    }

    this.track(source, () => {
      for (const node of nodes) node.disconnect()
    })
    source.start(now)
    source.stop(now + duration)
  }

  private crack(strength: number, leadDelay: number): void {
    const ctx = this.ctx
    const at = ctx.currentTime + leadDelay
    const distance = 1 - strength

    const source = ctx.createBufferSource()
    source.buffer = this.noise

    const highpass = ctx.createBiquadFilter()
    highpass.type = 'highpass'
    highpass.frequency.value = (CRACK_MIN_HZ + CRACK_STEP_HZ * strength) * (1 - 0.5 * distance)

    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(0.0001, at)
    envelope.gain.linearRampToValueAtTime(strength * 0.85, at + 0.002)
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + CRACK_SECONDS * (0.6 + 0.4 * strength))

    const panner = ctx.createStereoPanner()
    panner.pan.value = (Math.random() - 0.5) * 0.6

    source.connect(highpass)
    highpass.connect(envelope)
    envelope.connect(panner)
    panner.connect(this.output)

    this.track(source, () => {
      highpass.disconnect()
      envelope.disconnect()
      panner.disconnect()
    })
    source.start(at, Math.random() * 2, CRACK_SECONDS)
    source.stop(at + CRACK_SECONDS)
  }

  private track(source: AudioBufferSourceNode, cleanup: () => void): void {
    this.live.add(source)
    source.onended = () => {
      this.live.delete(source)
      source.disconnect()
      cleanup()
    }
  }

  dispose(): void {
    for (const source of this.live) {
      try {
        source.stop()
      } catch {
        /* already stopped */
      }
      source.disconnect()
    }
    this.live.clear()
    this.output.disconnect()
  }
}
