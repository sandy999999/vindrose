import type { AudioEvent } from '../../domain/events'
import type { InstrumentChannel } from '../engine'
import { createNoiseBuffer } from '../noise'

const MAX_VOICES = 24
const SWEEP_START = 1900
const SWEEP_END = 260
const MIN_BURST = 0.35
const MAX_BURST = 0.95
const THUMP_LOW = 40
const THUMP_SPAN = 50
const THUMP_LEVEL = 0.35

export class GustChannel implements InstrumentChannel {
  readonly output: GainNode

  private readonly noise: AudioBuffer
  private active = 0
  private level = 0

  constructor(private readonly ctx: AudioContext) {
    this.output = ctx.createGain()
    this.output.gain.value = 0
    this.noise = createNoiseBuffer(ctx, 1.4)
  }

  fire(event: AudioEvent): void {
    if (event.type !== 'gust-burst') return
    const count = 3 + Math.round(event.strength * 9)
    const now = this.ctx.currentTime

    for (let i = 0; i < count; i += 1) {
      if (this.active >= MAX_VOICES) return
      const at = now + (i / count) * 0.65 + Math.random() * 0.02
      this.burst(at, event.strength * (0.6 + Math.random() * 0.4))
    }
  }

  // Autonomous gust turbulence so windy places breathe dynamically between weather polls
  onBar(time: number, bar: number): void {
    if (this.level < 0.14) return
    const chance = Math.min(0.65, this.level * 0.55)
    const roll = Math.abs(Math.sin((bar + 1) * 12.9898) * 43758.5453) % 1
    if (roll > chance) return
    const count = 1 + Math.round(this.level * 3)
    for (let i = 0; i < count; i += 1) {
      if (this.active >= MAX_VOICES) return
      const at = time + i * 0.32 + Math.random() * 0.18
      this.burst(at, this.level * (0.45 + Math.random() * 0.45))
    }
  }

  update(target: unknown, tau: number): void {
    const gust = target as { level: number }
    this.level = gust.level
    this.output.gain.setTargetAtTime(gust.level, this.ctx.currentTime, tau)
  }

  private burst(at: number, strength: number): void {
    const ctx = this.ctx
    const duration = MIN_BURST + Math.random() * (MAX_BURST - MIN_BURST)

    const source = ctx.createBufferSource()
    source.buffer = this.noise

    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.Q.value = 1.6
    filter.frequency.setValueAtTime(SWEEP_START * (0.75 + Math.random() * 0.5), at)
    filter.frequency.exponentialRampToValueAtTime(SWEEP_END, at + duration)

    // Mid-air swirl formant passing across the stereo field
    const whoosh = ctx.createBiquadFilter()
    whoosh.type = 'bandpass'
    whoosh.Q.value = 2.8
    whoosh.frequency.setValueAtTime(420 + Math.random() * 520, at)
    whoosh.frequency.exponentialRampToValueAtTime(180 + Math.random() * 160, at + duration)

    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(0.0001, at)
    envelope.gain.linearRampToValueAtTime(strength, at + duration * 0.32)
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration)

    const whooshGain = ctx.createGain()
    whooshGain.gain.value = 0.45

    const startPan = Math.random() * 1.6 - 0.8
    const endPan = Math.max(-0.9, Math.min(0.9, startPan + (Math.random() > 0.5 ? 0.55 : -0.55)))
    const panner = ctx.createStereoPanner()
    panner.pan.setValueAtTime(startPan, at)
    panner.pan.linearRampToValueAtTime(endPan, at + duration)

    const thumpHz = THUMP_LOW + Math.random() * THUMP_SPAN
    const thump = ctx.createOscillator()
    thump.type = 'sine'
    thump.frequency.setValueAtTime(thumpHz, at)
    thump.frequency.exponentialRampToValueAtTime(thumpHz * 0.65, at + 0.22)

    const thumpGain = ctx.createGain()
    thumpGain.gain.setValueAtTime(0.0001, at)
    thumpGain.gain.linearRampToValueAtTime(strength * THUMP_LEVEL, at + 0.015)
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28)

    source.connect(filter)
    filter.connect(envelope)
    source.connect(whoosh)
    whoosh.connect(whooshGain)
    whooshGain.connect(envelope)
    envelope.connect(panner)
    thump.connect(thumpGain)
    thumpGain.connect(panner)
    panner.connect(this.output)

    this.active += 1
    source.onended = () => {
      this.active -= 1
      source.disconnect()
      filter.disconnect()
      whoosh.disconnect()
      whooshGain.disconnect()
      envelope.disconnect()
      thump.disconnect()
      thumpGain.disconnect()
      panner.disconnect()
    }

    source.start(at)
    source.stop(at + duration)
    thump.start(at)
    thump.stop(at + 0.3)
  }

  dispose(): void {
    this.output.disconnect()
  }
}
