import type { AudioEvent } from '../../domain/events'
import type { InstrumentChannel } from '../engine'
import { createNoiseBuffer } from '../noise'

interface WindTarget {
  level: number
  freq: number
  q: number
  pan: number
  breath: number
}

const HARMONIC_RATIO = 2.7
const BED_LOW = 300
const BED_SPAN = 600
const BAND_LEVEL = 1
const HARMONIC_LEVEL = 0.5
const BED_LEVEL = 0.3

export class WindChannel implements InstrumentChannel {
  readonly output: GainNode

  private readonly band: BiquadFilterNode
  private readonly harmonic: BiquadFilterNode
  private readonly bed: BiquadFilterNode
  private readonly bandGain: GainNode
  private readonly harmonicGain: GainNode
  private readonly bedGain: GainNode
  private readonly panner: StereoPannerNode
  private readonly source: AudioBufferSourceNode
  private readonly sweepNoise: AudioBuffer
  private freq = 500
  private q = 8
  private pan = 0
  private breath = 0.5
  private level = 0

  constructor(private readonly ctx: AudioContext) {
    this.output = ctx.createGain()
    this.output.gain.value = 0

    this.band = ctx.createBiquadFilter()
    this.band.type = 'bandpass'
    this.band.frequency.value = this.freq
    this.band.Q.value = this.q

    this.harmonic = ctx.createBiquadFilter()
    this.harmonic.type = 'bandpass'
    this.harmonic.frequency.value = this.freq * HARMONIC_RATIO
    this.harmonic.Q.value = this.q

    this.bed = ctx.createBiquadFilter()
    this.bed.type = 'lowpass'
    this.bed.frequency.value = BED_LOW + BED_SPAN
    this.bed.Q.value = 0.7

    this.bandGain = ctx.createGain()
    this.bandGain.gain.value = BAND_LEVEL
    this.harmonicGain = ctx.createGain()
    this.harmonicGain.gain.value = HARMONIC_LEVEL
    this.bedGain = ctx.createGain()
    this.bedGain.gain.value = BED_LEVEL

    this.panner = ctx.createStereoPanner()

    this.source = ctx.createBufferSource()
    this.source.buffer = createNoiseBuffer(ctx, 6)
    this.source.loop = true

    this.sweepNoise = createNoiseBuffer(ctx, 1.8)

    this.source.connect(this.band)
    this.source.connect(this.harmonic)
    this.source.connect(this.bed)
    this.band.connect(this.bandGain)
    this.harmonic.connect(this.harmonicGain)
    this.bed.connect(this.bedGain)
    this.bandGain.connect(this.panner)
    this.harmonicGain.connect(this.panner)
    // Breath is the diffuse roar of the air itself: low frequency, bending
    // around the head, so it stays centred while the resonances take the pan.
    this.bedGain.connect(this.output)
    this.panner.connect(this.output)
    this.source.start()
  }

  update(target: unknown, tau: number): void {
    const wind = target as WindTarget
    const now = this.ctx.currentTime
    this.level = wind.level
    this.freq = wind.freq
    this.q = wind.q
    this.pan = wind.pan
    this.breath = wind.breath
    this.output.gain.setTargetAtTime(wind.level, now, tau)
    this.band.frequency.setTargetAtTime(wind.freq, now, tau)
    this.band.Q.setTargetAtTime(wind.q, now, tau)
    this.harmonic.frequency.setTargetAtTime(wind.freq * HARMONIC_RATIO, now, tau)
    this.harmonic.Q.setTargetAtTime(wind.q, now, tau)
    this.bed.frequency.setTargetAtTime(BED_LOW + BED_SPAN * wind.breath, now, tau)
    this.panner.pan.setTargetAtTime(wind.pan, now, tau)
  }

  // Living turbulent air: gently drifts the Strouhal resonances, breath bed,
  // and stereo eddy angle every bar so wind breathes instead of sitting static.
  onBar(time: number, bar: number): void {
    if (this.level <= 0.02) return
    const sway = Math.sin(bar * 0.73) * 0.6 + Math.sin(bar * 1.61) * 0.4
    const eddy = Math.cos(bar * 1.17)
    const driftFreq = Math.max(70, Math.min(2400, this.freq * (1 + 0.13 * sway)))
    const driftBed = Math.max(180, (BED_LOW + BED_SPAN * this.breath) * (1 + 0.22 * eddy))
    const driftPan = Math.max(-0.95, Math.min(0.95, this.pan + 0.2 * eddy))
    const swell = 0.86 + 0.24 * (0.5 + 0.5 * sway)

    this.band.frequency.setTargetAtTime(driftFreq, time, 1.4)
    this.harmonic.frequency.setTargetAtTime(driftFreq * HARMONIC_RATIO, time, 1.5)
    this.bed.frequency.setTargetAtTime(driftBed, time, 1.8)
    this.panner.pan.setTargetAtTime(driftPan, time, 1.6)
    this.bandGain.gain.setTargetAtTime(BAND_LEVEL * swell, time, 1.2)
  }

  fire(event: AudioEvent): void {
    if (event.type !== 'direction-sweep') return
    const ctx = this.ctx
    const now = ctx.currentTime

    const source = ctx.createBufferSource()
    source.buffer = this.sweepNoise

    const band = ctx.createBiquadFilter()
    band.type = 'bandpass'
    band.Q.value = Math.max(2.5, this.q * 0.65)
    band.frequency.setValueAtTime(Math.max(120, this.freq * 1.15), now)
    band.frequency.exponentialRampToValueAtTime(Math.min(3600, this.freq * 2.1), now + 0.55)
    band.frequency.exponentialRampToValueAtTime(Math.max(100, this.freq * 0.9), now + 1.55)

    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.linearRampToValueAtTime(0.16, now + 0.35)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.65)

    const panner = ctx.createStereoPanner()
    panner.pan.setValueAtTime(-event.pan, now)
    panner.pan.linearRampToValueAtTime(event.pan, now + 1.25)

    source.connect(band)
    band.connect(gain)
    gain.connect(panner)
    panner.connect(this.output)

    source.onended = () => {
      source.disconnect()
      band.disconnect()
      gain.disconnect()
      panner.disconnect()
    }

    source.start(now)
    source.stop(now + 1.7)
  }

  dispose(): void {
    try {
      this.source.stop()
    } catch {
      /* already stopped */
    }
    this.source.disconnect()
    this.band.disconnect()
    this.harmonic.disconnect()
    this.bed.disconnect()
    this.bandGain.disconnect()
    this.harmonicGain.disconnect()
    this.bedGain.disconnect()
    this.panner.disconnect()
    this.output.disconnect()
  }
}
