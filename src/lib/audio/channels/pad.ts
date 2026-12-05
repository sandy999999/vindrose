import { midiToHz, scaleNote } from '../../domain/harmony'
import type { AudioEvent } from '../../domain/events'
import type { Mode, PlaceProfile } from '../../domain/place'
import type { InstrumentChannel } from '../engine'
import type { TimbreName } from '../timbres'

interface PadTarget {
  level: number
  cutoff: number
  degree: number
}

interface Profile {
  type: OscillatorType
  detunes: [number, number, number]
  pans: [number, number, number]
  partials: number[]
  octave: number
  q: number
  cutoffScale: number
  level: number
}

const PAD: Profile = {
  type: 'triangle',
  detunes: [-8, 0, 8],
  pans: [-0.55, 0, 0.55],
  partials: [0, 1, 0.42, 0.22, 0.14, 0.08, 0.04],
  octave: 0,
  q: 0.9,
  cutoffScale: 1,
  level: 0.24,
}

const CHOIR: Profile = {
  type: 'sine',
  detunes: [-14, 0, 14],
  pans: [-0.65, 0, 0.65],
  partials: [0, 1, 0.65, 0.35, 0.12, 0.26, 0.08, 0.04],
  octave: 0,
  q: 1.4,
  cutoffScale: 1.8,
  level: 0.32,
}

const GLASS: Profile = {
  type: 'sine',
  detunes: [-26, 0, 26],
  pans: [-0.72, 0, 0.72],
  partials: [0, 1, 0.18, 0.52, 0.06, 0.24, 0.15, 0.09],
  octave: 12,
  q: 4.5,
  cutoffScale: 3.0,
  level: 0.17,
}

const PROFILES: Record<string, Profile> = { pad: PAD, choir: CHOIR, glass: GLASS }

// Evolving harmonic voicings: triad -> open 7th -> shell 7th -> lush open 9th
const VOICINGS: ReadonlyArray<[number, number, number]> = [
  [0, 2, 4],
  [0, 4, 6],
  [0, 2, 6],
  [0, 4, 8],
]
const PAD_OCTAVE = 1
const DEFAULT_MODE: Mode = 'dorian'

export class PadChannel implements InstrumentChannel {
  readonly output: GainNode

  private readonly filter: BiquadFilterNode
  private readonly gain: GainNode
  private readonly voices: OscillatorNode[]
  private readonly panners: StereoPannerNode[]
  private readonly profile: Profile
  private readonly bells = new Set<OscillatorNode>()
  private mode: Mode = DEFAULT_MODE
  private degree = 0
  private voicingIdx = 0
  private baseCutoff = 800

  constructor(
    private readonly ctx: AudioContext,
    timbre: TimbreName = 'pad',
  ) {
    this.profile = PROFILES[timbre] ?? PAD
    this.output = ctx.createGain()
    this.gain = ctx.createGain()
    this.gain.gain.value = 0

    this.filter = ctx.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.frequency.value = this.baseCutoff * this.profile.cutoffScale
    this.filter.Q.value = this.profile.q

    const wave = this.buildWave()

    this.panners = []
    this.voices = this.profile.detunes.map((detune, index) => {
      const voice = ctx.createOscillator()
      if (wave) {
        voice.setPeriodicWave(wave)
      } else {
        voice.type = this.profile.type
      }
      voice.detune.value = detune

      const panner = ctx.createStereoPanner()
      panner.pan.value = this.profile.pans[index] ?? 0
      voice.connect(panner)
      panner.connect(this.filter)
      this.panners.push(panner)
      voice.start()
      return voice
    })

    this.filter.connect(this.gain)
    this.gain.connect(this.output)
    this.applyChord(6)
  }

  private buildWave(): PeriodicWave | null {
    if (typeof this.ctx.createPeriodicWave !== 'function') return null
    const imag = new Float32Array(this.profile.partials)
    const real = new Float32Array(imag.length)
    return this.ctx.createPeriodicWave(real, imag)
  }

  setProfile(profile: PlaceProfile): void {
    this.mode = profile.mode
    this.applyChord(2)
  }

  update(target: unknown, tau: number): void {
    const pad = target as PadTarget
    const now = this.ctx.currentTime
    this.baseCutoff = pad.cutoff
    this.gain.gain.setTargetAtTime(pad.level * this.profile.level, now, Math.min(tau, 2))
    this.filter.frequency.setTargetAtTime(pad.cutoff * this.profile.cutoffScale, now, tau)
    this.degree = pad.degree
    this.applyChord(Math.min(tau, 3))
  }

  // Slow filter breathing + phrase-level harmonic voicing evolution
  onBar(time: number, bar: number): void {
    const breath = 0.8 + 0.32 * (0.5 + 0.5 * Math.sin(bar * 0.78))
    const cutoff = Math.max(180, Math.min(8000, this.baseCutoff * this.profile.cutoffScale * breath))
    this.filter.frequency.setTargetAtTime(cutoff, time, 1.8)

    if (bar > 0 && bar % 4 === 0) {
      this.voicingIdx = (this.voicingIdx + 1) % VOICINGS.length
      this.applyChord(2.4)
    }
  }

  // Resonant shimmer chime on section transitions or manual spark
  fire(event: AudioEvent): void {
    if (event.type !== 'bell') return
    const now = this.ctx.currentTime
    const tones = [0, 4, 8]
    for (let i = 0; i < tones.length; i += 1) {
      const midi = scaleNote(this.mode, this.degree + (tones[i] ?? 0), PAD_OCTAVE + 2)
      const osc = this.ctx.createOscillator()
      osc.type = i === 0 ? 'triangle' : 'sine'
      osc.frequency.setValueAtTime(midiToHz(midi), now + i * 0.09)

      const env = this.ctx.createGain()
      const at = now + i * 0.09
      const peak = 0.09 / (1 + i * 0.35)
      env.gain.setValueAtTime(0.0001, at)
      env.gain.linearRampToValueAtTime(peak, at + 0.018)
      env.gain.exponentialRampToValueAtTime(0.0001, at + 4.2)

      const pan = this.ctx.createStereoPanner()
      pan.pan.value = (i - 1) * 0.45

      osc.connect(env)
      env.connect(pan)
      pan.connect(this.output)

      this.bells.add(osc)
      osc.onended = () => {
        this.bells.delete(osc)
        osc.disconnect()
        env.disconnect()
        pan.disconnect()
      }
      osc.start(at)
      osc.stop(at + 4.3)
    }
  }

  private applyChord(tau: number): void {
    const now = this.ctx.currentTime
    const voicing = VOICINGS[this.voicingIdx] ?? VOICINGS[0]!
    for (let i = 0; i < this.voices.length; i += 1) {
      const offset = voicing[i] ?? 0
      const note = scaleNote(this.mode, this.degree + offset, PAD_OCTAVE) + this.profile.octave
      this.voices[i]?.frequency.setTargetAtTime(midiToHz(note), now, tau)
    }
  }

  dispose(): void {
    for (const voice of this.voices) {
      try {
        voice.stop()
      } catch {
        /* already stopped */
      }
      voice.disconnect()
    }
    for (const bell of this.bells) {
      try {
        bell.stop()
      } catch {
        /* already stopped */
      }
      bell.disconnect()
    }
    this.bells.clear()
    for (const panner of this.panners) panner.disconnect()
    this.filter.disconnect()
    this.gain.disconnect()
    this.output.disconnect()
  }
}
