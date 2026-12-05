import { describe, it, expect } from 'vitest'
import { WindChannel } from '../src/lib/audio/channels/wind'
import { RainChannel } from '../src/lib/audio/channels/rain'
import { GustChannel } from '../src/lib/audio/channels/gust'
import { PressureChannel } from '../src/lib/audio/channels/pressure'
import { ThunderChannel } from '../src/lib/audio/channels/thunder'
import { PadChannel } from '../src/lib/audio/channels/pad'
import { MotifChannel } from '../src/lib/audio/channels/motif'
import { placeProfile } from '../src/lib/domain/place'
import { FakeAudioContext, asCtx } from './fakeAudio'

describe('WindChannel', () => {
  it('tunes two resonances and a noise bed from the wind target', () => {
    const fake = new FakeAudioContext()
    const channel = new WindChannel(asCtx(fake))
    channel.update({ level: 0.8, freq: 500, q: 26, pan: 0.3, breath: 0.5 }, 0)
    const [band, harmonic, bed] = fake.created.biquads
    expect(band!.frequency.value).toBe(500)
    expect(band!.Q.value).toBe(26)
    expect(harmonic!.frequency.value).toBeCloseTo(1350)
    expect(bed!.frequency.value).toBeCloseTo(600)
    expect(bed!.type).toBe('lowpass')
    expect(fake.created.panners[0]!.pan.value).toBeCloseTo(0.3)
  })

  it('keeps the breath bed out of the direction pan', () => {
    const fake = new FakeAudioContext()
    const channel = new WindChannel(asCtx(fake))
    channel.update({ level: 0.6, freq: 500, q: 20, pan: -0.7, breath: 0.4 }, 0)
    const panner = fake.created.panners[0]!
    const bed = fake.created.gains.find((gain) => gain.gain.value === 0.3)!
    expect(bed.connections).not.toContain(panner)
    expect(bed.connections).toContain(channel.output)
  })
})

describe('RainChannel', () => {
  it('tunes four resonances to the material ratios', () => {
    const fake = new FakeAudioContext()
    const channel = new RainChannel(asCtx(fake), 'glass')
    channel.update({ level: 0.5, density: 0.5, basePitch: 1000 }, 0)
    const freqs = fake.created.biquads.map((f) => f.frequency.value)
    expect(freqs.slice(0, 4)).toEqual([1000, 2760, 5400, 8930])
    expect(fake.created.biquads.slice(0, 4).every((f) => f.Q.value === 40)).toBe(true)
  })

  it('draws more drops in heavier rain', () => {
    const drizzle = new FakeAudioContext()
    new RainChannel(asCtx(drizzle)).update(
      { level: 0.2, density: 0.02, rate: 0.2, basePitch: 220 },
      0,
    )
    const downpour = new FakeAudioContext()
    new RainChannel(asCtx(downpour)).update(
      { level: 1, density: 1, rate: 10, basePitch: 220 },
      0,
    )
    expect(downpour.created.sources.length).toBeGreaterThan(drizzle.created.sources.length)
  })

  it('gives drops a size dependent impact band through the surface', () => {
    const fake = new FakeAudioContext()
    const channel = new RainChannel(asCtx(fake), 'wood')
    channel.update({ level: 0.6, density: 0.4, rate: 4, basePitch: 220 }, 0)
    const bands = fake.created.biquads.filter(
      (f) => f.type === 'bandpass' && f.Q.value < 10,
    )
    expect(bands.length).toBeGreaterThan(0)
    for (const band of bands) {
      expect(band.frequency.value).toBeGreaterThanOrEqual(300)
      expect(band.frequency.value).toBeLessThanOrEqual(9000)
    }
  })
})

describe('GustChannel', () => {
  it('follows the masked level of its strip', () => {
    const fake = new FakeAudioContext()
    const gust = new GustChannel(asCtx(fake))
    gust.update({ level: 0.6 }, 0)
    expect(gust.output.gain.value).toBeCloseTo(0.6)
    gust.update({ level: 0 }, 0)
    expect(gust.output.gain.value).toBe(0)
  })
})

describe('PressureChannel', () => {
  it('tunes the pressure loop to the target frequency', () => {
    const fake = new FakeAudioContext()
    const channel = new PressureChannel(asCtx(fake))
    channel.update({ level: 0.35, targetHz: 80 }, 0)
    expect(fake.created.delays[0]!.delayTime.value).toBeCloseTo(1 / 80)
    expect(fake.created.gains[0]!.gain.value).toBeCloseTo(0.93)
  })

  it('opens its output so the pipe can sound', () => {
    const fake = new FakeAudioContext()
    const channel = new PressureChannel(asCtx(fake))
    channel.update({ level: 0.35, targetHz: 80 }, 0)
    expect(channel.output.gain.value).toBe(1)
    expect(fake.created.gains[2]!.gain.value).toBeCloseTo(0.35)
  })
})

describe('ThunderChannel', () => {
  it('fires a low rumble with a bright crack', () => {
    const fake = new FakeAudioContext()
    const channel = new ThunderChannel(asCtx(fake))
    channel.fire({ type: 'thunder-crack', strength: 0.8 })
    const freqs = fake.created.biquads.map((f) => f.frequency.value)
    expect(freqs.some((f) => f >= 60 && f <= 180)).toBe(true)
    expect(freqs.some((f) => f > 1000)).toBe(true)
    expect(fake.created.sources.length).toBeGreaterThanOrEqual(2)
  })

  it('rolls the rumble through two ground reflections', () => {
    const fake = new FakeAudioContext()
    const channel = new ThunderChannel(asCtx(fake))
    channel.fire({ type: 'thunder-crack', strength: 0.6 })
    expect(fake.created.delays.length).toBeGreaterThanOrEqual(2)
  })

  it('shadows a distant strike more than a close one', () => {
    const near = new FakeAudioContext()
    new ThunderChannel(asCtx(near)).fire({ type: 'thunder-crack', strength: 1 })
    const far = new FakeAudioContext()
    new ThunderChannel(asCtx(far)).fire({ type: 'thunder-crack', strength: 0.1 })
    const nearTop = near.created.biquads[0]!.frequency.value
    const farTop = far.created.biquads[0]!.frequency.value
    expect(farTop).toBeLessThan(nearTop)
  })
})

describe('PadChannel', () => {
  it('moves the pad through the chord cycle', () => {
    const fake = new FakeAudioContext()
    const pad = new PadChannel(asCtx(fake), 'pad')
    pad.setProfile(placeProfile(58, 11))
    pad.update({ level: 0.5, cutoff: 900, degree: 0 }, 0)
    const degree0 = fake.created.oscs.map((o) => o.frequency.value)
    pad.update({ level: 0.5, cutoff: 900, degree: 2 }, 0)
    const degree2 = fake.created.oscs.map((o) => o.frequency.value)
    expect(degree0).toHaveLength(3)
    expect(degree2).not.toEqual(degree0)
  })
})

describe('MotifChannel', () => {
  it('schedules a phrase of two to five notes on the bar grid', () => {
    const fake = new FakeAudioContext()
    const motif = new MotifChannel(asCtx(fake))
    motif.setProfile(placeProfile(58, 11))
    motif.onBar(10, 0)
    const notes = fake.created.oscs
    expect(notes.length).toBeGreaterThanOrEqual(2)
    expect(notes.length).toBeLessThanOrEqual(5)
    expect(notes[0]?.startedAt).toBe(10)
  })

  it('keeps its phrase clock when the scheduler restarts its bars', () => {
    const fake = new FakeAudioContext()
    const motif = new MotifChannel(asCtx(fake))
    motif.setProfile(placeProfile(58, 11))
    for (let bar = 0; bar < 4; bar += 1) motif.onBar(bar, bar)
    const afterPhrase = fake.created.oscs.length
    expect(afterPhrase).toBeGreaterThanOrEqual(2)

    motif.onBar(4, 0) // a resumed scheduler reports bar 0 again
    expect(fake.created.oscs.length).toBe(afterPhrase)
  })

  it('begins a fresh voice set at the first phrase, whatever bar it is told', () => {
    const fake = new FakeAudioContext()
    const motif = new MotifChannel(asCtx(fake))
    motif.setProfile(placeProfile(58, 11))

    motif.onBar(10, 300)
    expect(fake.created.oscs.length).toBeGreaterThanOrEqual(2)
  })

  it('wires a tempo-synced stereo ping-pong echo delay and responds to sparks', () => {
    const fake = new FakeAudioContext()
    const motif = new MotifChannel(asCtx(fake))
    motif.setProfile(placeProfile(58, 11))
    expect(fake.created.delays.length).toBeGreaterThanOrEqual(2)
    motif.fire({ type: 'temperature-note', note: 64 })
    expect(fake.created.oscs.length).toBeGreaterThanOrEqual(2)
  })
})

describe('Upgraded physical & musical dynamics', () => {
  it('breathes wind resonance organically across bars', () => {
    const fake = new FakeAudioContext()
    const wind = new WindChannel(asCtx(fake))
    wind.update({ level: 0.7, freq: 500, q: 20, pan: 0, breath: 0.5 }, 0)
    wind.onBar(4, 1)
    expect(fake.created.biquads[0]!.frequency.value).not.toBe(500)
  })

  it('rings a harmonic bell chime on PadChannel bell events', () => {
    const fake = new FakeAudioContext()
    const pad = new PadChannel(asCtx(fake), 'pad')
    const baseOscs = fake.created.oscs.length
    pad.fire({ type: 'bell' })
    expect(fake.created.oscs.length).toBeGreaterThan(baseOscs)
  })

  it('produces branched thunder reflections in stereo', () => {
    const fake = new FakeAudioContext()
    const thunder = new ThunderChannel(asCtx(fake))
    thunder.fire({ type: 'thunder-crack', strength: 0.9 })
    expect(fake.created.delays.length).toBeGreaterThanOrEqual(3)
    expect(fake.created.panners.length).toBeGreaterThanOrEqual(3)
  })
})
