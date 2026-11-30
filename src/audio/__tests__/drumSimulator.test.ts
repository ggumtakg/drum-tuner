import { describe, expect, it } from 'vitest';
import {
  DrumSoundSimulator,
  computeCoupledAcoustics,
  type SimAudioBufferLike,
  type SimAudioBufferSourceNodeLike,
  type SimAudioContextLike,
  type SimAudioParamLike,
  type SimBiquadFilterNodeLike,
  type SimGainNodeLike,
  type SimOscillatorNodeLike,
} from '../drumSimulator.ts';

class MockAudioParam implements SimAudioParamLike {
  value: number;
  readonly calls: Array<{ method: string; args: number[] }> = [];

  constructor(initialValue = 0) {
    this.value = initialValue;
  }

  setValueAtTime(value: number, startTime: number): this {
    this.value = value;
    this.calls.push({ method: 'setValueAtTime', args: [value, startTime] });
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    this.value = value;
    this.calls.push({ method: 'linearRampToValueAtTime', args: [value, endTime] });
    return this;
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    this.value = value;
    this.calls.push({ method: 'exponentialRampToValueAtTime', args: [value, endTime] });
    return this;
  }

  cancelScheduledValues(cancelTime: number): this {
    this.calls.push({ method: 'cancelScheduledValues', args: [cancelTime] });
    return this;
  }
}

class MockGainNode implements SimGainNodeLike {
  readonly gain = new MockAudioParam(1);
  connectedTo: unknown[] = [];
  disconnected = false;

  connect(destination: unknown): unknown {
    this.connectedTo.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class MockOscillatorNode implements SimOscillatorNodeLike {
  type: OscillatorType = 'sine';
  readonly frequency = new MockAudioParam(440);
  onended: (() => void) | null = null;
  connectedTo: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  disconnected = false;

  connect(destination: unknown): unknown {
    this.connectedTo.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when = 0): void {
    this.stoppedAt = when;
  }

  triggerEnded(): void {
    this.onended?.();
  }
}

class MockBiquadFilterNode implements SimBiquadFilterNodeLike {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new MockAudioParam(1000);
  readonly Q = new MockAudioParam(1);
  connectedTo: unknown[] = [];
  disconnected = false;

  connect(destination: unknown): unknown {
    this.connectedTo.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class MockAudioBuffer implements SimAudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel];
  }
}

class MockAudioBufferSourceNode implements SimAudioBufferSourceNodeLike {
  buffer: SimAudioBufferLike | null = null;
  onended: (() => void) | null = null;
  connectedTo: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  disconnected = false;

  connect(destination: unknown): unknown {
    this.connectedTo.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when = 0): void {
    this.stoppedAt = when;
  }

  triggerEnded(): void {
    this.onended?.();
  }
}

class MockSimAudioContext implements SimAudioContextLike {
  currentTime = 1.0;
  sampleRate = 48000;
  state: AudioContextState = 'suspended';
  readonly destination = { kind: 'destination' };
  readonly oscillators: MockOscillatorNode[] = [];
  readonly gains: MockGainNode[] = [];
  readonly filters: MockBiquadFilterNode[] = [];
  readonly buffers: MockAudioBuffer[] = [];
  readonly bufferSources: MockAudioBufferSourceNode[] = [];
  resumeCalls = 0;
  closeCalls = 0;

  async resume(): Promise<void> {
    this.resumeCalls++;
    this.state = 'running';
  }

  async close(): Promise<void> {
    this.closeCalls++;
    this.state = 'closed';
  }

  createOscillator(): MockOscillatorNode {
    const osc = new MockOscillatorNode();
    this.oscillators.push(osc);
    return osc;
  }

  createGain(): MockGainNode {
    const gain = new MockGainNode();
    this.gains.push(gain);
    return gain;
  }

  createBiquadFilter(): MockBiquadFilterNode {
    const filter = new MockBiquadFilterNode();
    this.filters.push(filter);
    return filter;
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): MockAudioBuffer {
    const buf = new MockAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buf);
    return buf;
  }

  createBufferSource(): MockAudioBufferSourceNode {
    const src = new MockAudioBufferSourceNode();
    this.bufferSources.push(src);
    return src;
  }
}

describe('computeCoupledAcoustics', () => {
  it('returns uncoupled batter pitch for single-head mode', () => {
    const single = computeCoupledAcoustics(135, null, 'tom');
    expect(single.coupledFundamentalHz).toBe(135);
    expect(single.headIntervalSemitones).toBeNull();
    expect(single.pitchBendRatio).toBe(1);
    expect(single.sustainSec).toBeGreaterThan(0.3);
  });

  it('produces lower coupled fundamental, maximum sustain at unison, and pitch bend direction by head interval', () => {
    const unisonTom = computeCoupledAcoustics(150, 150, 'tom');
    const lowerResoTom = computeCoupledAcoustics(150, 125, 'tom');
    const higherResoTom = computeCoupledAcoustics(150, 195, 'tom');
    const snare = computeCoupledAcoustics(230, 340, 'snare');

    // Coupled fundamental is strictly lower than both individual head pitches
    expect(unisonTom.coupledFundamentalHz).toBeLessThan(150);
    expect(snare.coupledFundamentalHz).toBeLessThan(230);
    expect(snare.coupledFundamentalHz).toBeLessThan(340);

    // Unison yields longest sustain; wider intervals shorten sustain
    expect(unisonTom.headIntervalSemitones).toBe(0);
    expect(unisonTom.sustainSec).toBeGreaterThan(lowerResoTom.sustainSec);
    expect(unisonTom.sustainSec).toBeGreaterThan(higherResoTom.sustainSec);

    // reso < batter -> downward pitch bend (< 1); unison -> flat (1); reso > batter -> tighter/upward (> 1)
    expect(lowerResoTom.headIntervalSemitones!).toBeLessThan(0);
    expect(lowerResoTom.pitchBendRatio).toBeLessThan(1);
    expect(unisonTom.pitchBendRatio).toBe(1);
    expect(higherResoTom.headIntervalSemitones!).toBeGreaterThan(0);
    expect(higherResoTom.pitchBendRatio).toBeGreaterThan(1);
  });
});

describe('DrumSoundSimulator', () => {
  it('synthesizes single-head and dual-head tom hits and disconnects all nodes on completion', async () => {
    const ctx = new MockSimAudioContext();
    const sim = new DrumSoundSimulator({ createAudioContext: () => ctx });

    // Single-head tom: 4 oscillators (body + batter + 2 overtones) + 1 stick attack noise source/filter
    const ok1 = await sim.playHit({
      batterHz: 135,
      resoHz: null,
      drumType: 'tom',
      snareWires: false,
    });
    expect(ok1).toBe(true);
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.oscillators).toHaveLength(4);
    expect(ctx.bufferSources).toHaveLength(1);
    expect(ctx.filters).toHaveLength(1);
    expect(ctx.gains[0].gain.value).toBeCloseTo(0.65, 3);

    // Trigger end on body oscillator -> all nodes disconnected
    ctx.oscillators[0].triggerEnded();
    expect(ctx.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctx.gains.every((g) => g.disconnected)).toBe(true);
    expect(ctx.filters.every((f) => f.disconnected)).toBe(true);
    expect(ctx.bufferSources.every((s) => s.disconnected)).toBe(true);

    // Dual-head tom with reso < batter -> adds reso oscillator (5 oscillators total) and downward pitch bend
    const prevOscCount = ctx.oscillators.length;
    const ok2 = await sim.playHit({
      batterHz: 150,
      resoHz: 120,
      drumType: 'tom',
      snareWires: false,
    });
    expect(ok2).toBe(true);
    expect(ctx.oscillators.length - prevOscCount).toBe(5);
    const bodyOsc = ctx.oscillators[prevOscCount];
    const freqRamp = bodyOsc.frequency.calls.find(
      (c) => c.method === 'exponentialRampToValueAtTime',
    );
    expect(freqRamp).toBeDefined();
    expect(freqRamp!.args[0]).toBeLessThan(bodyOsc.frequency.calls[0].args[0]);

    sim.dispose();
  });

  it('adds parallel snare wire filters when snareWires=true, responds to tension & resoHz, and cleans up on dispose()', async () => {
    // 1. Snare with wires OFF
    const ctxOff = new MockSimAudioContext();
    const simOff = new DrumSoundSimulator({ createAudioContext: () => ctxOff });
    await simOff.playHit({
      batterHz: 230,
      resoHz: 340,
      drumType: 'snare',
      snareWires: false,
    });
    expect(ctxOff.bufferSources).toHaveLength(1); // Only stick attack
    expect(ctxOff.filters).toHaveLength(1);
    simOff.dispose();

    // 2. Snare with wires ON (loose vs tight tension)
    const ctxLoose = new MockSimAudioContext();
    const simLoose = new DrumSoundSimulator({ createAudioContext: () => ctxLoose });
    await simLoose.playHit({
      batterHz: 230,
      resoHz: 280,
      drumType: 'snare',
      snareWires: true,
      wireTension: 'loose',
    });

    const ctxTight = new MockSimAudioContext();
    const simTight = new DrumSoundSimulator({ createAudioContext: () => ctxTight });
    await simTight.playHit({
      batterHz: 230,
      resoHz: 400,
      drumType: 'snare',
      snareWires: true,
      wireTension: 'tight',
    });

    // Stick attack (1) + snare wire source (1) = 2 buffer sources; stick filter (1) + snap bandpass + sizzle highpass = 3 filters
    expect(ctxLoose.bufferSources).toHaveLength(2);
    expect(ctxLoose.filters).toHaveLength(3);
    expect(ctxTight.bufferSources).toHaveLength(2);
    expect(ctxTight.filters).toHaveLength(3);

    const looseSnap = ctxLoose.filters[1];
    const looseSizzle = ctxLoose.filters[2];
    const tightSnap = ctxTight.filters[1];
    const tightSizzle = ctxTight.filters[2];

    expect(looseSnap.type).toBe('bandpass');
    expect(looseSizzle.type).toBe('highpass');
    expect(tightSnap.frequency.value).toBeGreaterThan(looseSnap.frequency.value);
    expect(tightSizzle.frequency.value).toBeGreaterThan(looseSizzle.frequency.value);

    // Loose wire buzz lasts longer than tight wire snap
    expect(ctxLoose.bufferSources[1].stoppedAt!).toBeGreaterThan(
      ctxTight.bufferSources[1].stoppedAt!,
    );

    // Dispose cleans up all active nodes, closes context, and prevents further playback
    simLoose.dispose();
    expect(ctxLoose.closeCalls).toBe(1);
    expect(ctxLoose.state).toBe('closed');
    expect(ctxLoose.oscillators.every((o) => o.disconnected)).toBe(true);
    expect(ctxLoose.filters.every((f) => f.disconnected)).toBe(true);
    expect(ctxLoose.bufferSources.every((s) => s.disconnected)).toBe(true);
    expect(
      await simLoose.playHit({
        batterHz: 230,
        resoHz: 340,
        drumType: 'snare',
        snareWires: true,
      }),
    ).toBe(false);

    simTight.dispose();
  });
});
