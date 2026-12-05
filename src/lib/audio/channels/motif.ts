import { midiToHz, ROOT_MIDI, scaleNote } from '../../domain/harmony'
import type { Mode, PlaceProfile } from '../../domain/place'
import { mulberry32 } from '../../domain/random'
import type { AudioEvent } from '../../domain/events'
import type { InstrumentChannel } from '../engine'
import { BARS_PER_PHRASE, BEATS_PER_BAR, barDuration } from '../scheduler'
import type { TimbreName } from '../timbres'

interface MotifTarget {
  level: number
  register: number
}

interface Profile {
  type: OscillatorType
  partials: number[]
  level: number
  attack: number
  decay: number
  filterPeakHz: number
  filterRestHz: number
  filterQ: number
  echoSend: number
}

const SHIMMER: Profile = {
  type: 'sine',
  partials: [0, 1, 0.35, 0.18, 0.12, 0.08],
  level: 0.11,
  attack: 0.018,
  decay: 2.3,
  filterPeakHz: 4200,
  filterRestHz: 900,
  filterQ: 2.0,
  echoSend: 0.55,
}

const BELL: Profile = {
  type: 'triangle',
  partials: [0, 1, 0.25, 0.55, 0.1, 0.28, 0.14],
  level: 0.1,
  attack: 0.008,
  decay: 2.9,
  filterPeakHz: 5800,
  filterRestHz: 1400,
  filterQ: 3.2,
  echoSend: 0.65,
}

const AIR: Profile = {
  type: 'sine',
  partials: [0, 1, 0.48, 0.08, 0.04],
  level: 0.09,
  attack: 0.06,
  decay: 2.6,
  filterPeakHz: 2400,
  filterRestHz: 650,
  filterQ: 1.2,
  echoSend: 0.48,
}

const PROFILES: Record<string, Profile> = { shimmer: SHIMMER, bell: BELL, air: AIR }

// Six generative melodic phrase archetypes for rich, non-repetitive contours
const ARCHETYPES: ReadonlyArray<number[]> = [
  [2, 2, -1, 1, -2],     // ascending arpeggio turn
  [-2, 1, 2, 0, -1],     // lyrical dip & climb
  [4, -2, 1, -1, 2],     // wide fifth leap & settle
  [1, 2, -2, 2, 1],      // pentatonic bounce
  [-1, -2, 2, -1, 3],    // raindrop cascade
  [2, 0, 3, -2, -1],     // suspended ostinato
]

const EIGHTHS = BEATS_PER_BAR * 2
const REGISTER_SPAN = 7
const DEFAULT_REGISTER = 60

export class MotifChannel implements InstrumentChannel {
  readonly output: GainNode

  private readonly profile: Profile
  private readonly wave: PeriodicWave | null
  private readonly delayIn: GainNode
  private readonly delayL: DelayNode
  private readonly delayR: DelayNode
  private readonly delayTone: BiquadFilterNode
  private readonly delayFb: GainNode
  private readonly delayPanL: StereoPannerNode
  private readonly delayPanR: StereoPannerNode
  private readonly delayWet: GainNode
  private readonly live = new Set<OscillatorNode>()
  private mode: Mode = 'dorian'
  private seed = 0
  private tempo = 56
  private level = 1
  private register = DEFAULT_REGISTER
  private pieceBar = 0

  constructor(
    private readonly ctx: AudioContext,
    timbre: TimbreName = 'shimmer',
  ) {
    this.profile = PROFILES[timbre] ?? SHIMMER
    this.wave = this.buildWave()
    this.output = ctx.createGain()
    this.output.gain.value = 1

    // Tempo-synced stereo ping-pong dub/ambient echo for cascading melodic trails
    this.delayIn = ctx.createGain()
    this.delayIn.gain.value = this.profile.echoSend

    this.delayL = ctx.createDelay(2)
    this.delayR = ctx.createDelay(2)
    this.delayTone = ctx.createBiquadFilter()
    this.delayTone.type = 'lowpass'
    this.delayTone.frequency.value = 2300
    this.delayTone.Q.value = 0.7

    this.delayFb = ctx.createGain()
    this.delayFb.gain.value = 0.42

    this.delayPanL = ctx.createStereoPanner()
    this.delayPanL.pan.value = -0.62
    this.delayPanR = ctx.createStereoPanner()
    this.delayPanR.pan.value = 0.62

    this.delayWet = ctx.createGain()
    this.delayWet.gain.value = 0.68

    this.delayIn.connect(this.delayL)
    this.delayL.connect(this.delayTone)
    this.delayTone.connect(this.delayR)
    this.delayR.connect(this.delayFb)
    this.delayFb.connect(this.delayL)

    this.delayL.connect(this.delayPanL)
    this.delayR.connect(this.delayPanR)
    this.delayPanL.connect(this.delayWet)
    this.delayPanR.connect(this.delayWet)
    this.delayWet.connect(this.output)

    this.syncDelayTimes()
  }

  private buildWave(): PeriodicWave | null {
    if (typeof this.ctx.createPeriodicWave !== 'function') return null
    const imag = new Float32Array(this.profile.partials)
    const real = new Float32Array(imag.length)
    return this.ctx.createPeriodicWave(real, imag)
  }

  private syncDelayTimes(): void {
    const beat = 60 / Math.max(30, this.tempo)
    this.delayL.delayTime.value = Math.min(1.8, beat * 0.75) // dotted eighth
    this.delayR.delayTime.value = Math.min(1.8, beat * 0.5)  // quarter-beat ping-pong offset
  }

  setProfile(profile: PlaceProfile): void {
    this.mode = profile.mode
    this.seed = profile.seed
    this.tempo = profile.tempo
    this.syncDelayTimes()
  }

  update(target: unknown, tau: number): void {
    const motif = target as MotifTarget
    this.level = motif.level
    this.register = motif.register
    // The level rides each note's peak so a phrase never steps mid-decay.
    void tau
  }

  // The scheduler's bar counter restarts whenever the engine resumes, so the
  // voice keeps its own piece bar: one per bar it is told about.
  onBar(time: number, _bar: number): void {
    const bar = this.pieceBar
    this.pieceBar += 1
    if (bar % BARS_PER_PHRASE !== 0) return

    const phraseIndex = Math.floor(bar / BARS_PER_PHRASE)
    const shape = phraseIndex % 4
    const rand = mulberry32((this.seed + bar * 7919) >>> 0)

    const count = 2 + Math.floor(rand() * 4) // 2..5 notes per phrase
    const positions = [0]
    while (positions.length < count) {
      const position = 1 + Math.floor(rand() * (EIGHTHS - 1))
      if (!positions.includes(position)) positions.push(position)
    }
    positions.sort((a, b) => a - b)

    const archetypeIdx = (phraseIndex + Math.floor(rand() * ARCHETYPES.length)) % ARCHETYPES.length
    const contour = ARCHETYPES[archetypeIdx] ?? ARCHETYPES[0]!
    const eighth = barDuration(this.tempo) / EIGHTHS
    const baseDegree = this.baseDegree()
    const octave = this.baseOctave()
    let degree = baseDegree

    for (let i = 0; i < positions.length; i += 1) {
      if (i > 0) degree += contour[(i - 1) % contour.length] ?? 0
      const raise = shape === 3 && i === positions.length - 1 ? 1 : 0
      const pos = positions[i] ?? 0
      const swing = pos % 2 === 1 ? eighth * 0.08 : 0
      const at = time + pos * eighth + swing
      const accent = i === 0 ? 1.15 : 0.72 + rand() * 0.35
      this.note(this.pitch(degree, octave, raise), at, accent)
    }
  }

  fire(event: AudioEvent): void {
    if (event.type !== 'temperature-note') return
    const now = this.ctx.currentTime
    this.note(event.note, now, 1.1)
    // Gentle fifth reply spark slightly after for playful sparkle
    this.note(Math.min(96, event.note + 7), now + 0.28, 0.7)
  }

  private pitch(degree: number, octave: number, raise: number): number {
    const note = scaleNote(this.mode, degree + raise, octave)
    if (Math.abs(note - this.register) <= REGISTER_SPAN) return note
    return scaleNote(this.mode, degree, octave)
  }

  private baseDegree(): number {
    const remainder = (((this.register - ROOT_MIDI) % 12) + 12) % 12
    return Math.round((remainder * 7) / 12)
  }

  private baseOctave(): number {
    return Math.floor((this.register - ROOT_MIDI) / 12)
  }

  private note(midi: number, at: number, velocity = 1): void {
    const ctx = this.ctx
    const voice = ctx.createOscillator()
    if (this.wave) {
      voice.setPeriodicWave(this.wave)
    } else {
      voice.type = this.profile.type
    }
    voice.frequency.setValueAtTime(midiToHz(midi), at)

    // Expressive pluck/shimmer lowpass sweep per note
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.Q.value = this.profile.filterQ
    filter.frequency.setValueAtTime(this.profile.filterPeakHz, at)
    filter.frequency.exponentialRampToValueAtTime(
      this.profile.filterRestHz,
      at + this.profile.decay * 0.65,
    )

    const gain = ctx.createGain()
    const peak = Math.max(0.025, this.level * this.profile.level * velocity)
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.linearRampToValueAtTime(peak, at + this.profile.attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + this.profile.decay)

    const panner = ctx.createStereoPanner()
    const pan = Math.max(-0.7, Math.min(0.7, ((midi - this.register) / 12) * 0.65))
    panner.pan.value = pan

    voice.connect(filter)
    filter.connect(gain)
    gain.connect(panner)
    panner.connect(this.output)
    gain.connect(this.delayIn)

    this.live.add(voice)
    voice.onended = () => {
      this.live.delete(voice)
      voice.disconnect()
      filter.disconnect()
      gain.disconnect()
      panner.disconnect()
    }

    voice.start(at)
    voice.stop(at + this.profile.decay + 0.12)
  }

  dispose(): void {
    for (const voice of this.live) {
      try {
        voice.stop()
      } catch {
        /* already stopped */
      }
      voice.disconnect()
    }
    this.live.clear()
    this.delayIn.disconnect()
    this.delayL.disconnect()
    this.delayR.disconnect()
    this.delayTone.disconnect()
    this.delayFb.disconnect()
    this.delayPanL.disconnect()
    this.delayPanR.disconnect()
    this.delayWet.disconnect()
    this.output.disconnect()
  }
}
