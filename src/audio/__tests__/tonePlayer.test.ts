import { describe, expect, it, vi } from 'vitest';
import {
  TonePlayer,
  computeHarmonicGains,
  type ToneAudioContextLike,
  type ToneAudioParamLike,
  type ToneGainNodeLike,
  type ToneOscillatorNodeLike,
} from '../tonePlayer.ts';

class MockAudioParam implements ToneAudioParamLike {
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

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    this.value = target;
    this.calls.push({ method: 'setTargetAtTime', args: [target, startTime, timeConstant] });
    return this;
  }

  cancelScheduledValues(cancelTime: number): this {
    this.calls.push({ method: 'cancelScheduledValues', args: [cancelTime] });
    return this;
  }
}

class MockGainNode implements ToneGainNodeLike {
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

class MockOscillatorNode implements ToneOscillatorNodeLike {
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

class MockAudioContext implements ToneAudioContextLike {
  currentTime = 1.0;
  state: AudioContextState = 'suspended';
  readonly destination = { kind: 'destination' };
  readonly oscillators: MockOscillatorNode[] = [];
  readonly gains: MockGainNode[] = [];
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
}

describe('TonePlayer', () => {
  it('computes clip-free harmonic gains with low-frequency (< 160 Hz) reinforcement', () => {
    const low = computeHarmonicGains(60);
    expect(low.harmonic2).toBeGreaterThan(0.15);
    expect(low.harmonic3).toBeGreaterThan(0.08);
    expect(low.fundamental + low.harmonic2 + low.harmonic3).toBeCloseTo(1, 6);

    const midLow = computeHarmonicGains(138.6);
    expect(midLow.harmonic2).toBeGreaterThan(0);
    expect(midLow.harmonic2).toBeLessThan(low.harmonic2);
    expect(midLow.fundamental + midLow.harmonic2 + midLow.harmonic3).toBeCloseTo(1, 6);

    const high = computeHarmonicGains(160);
    expect(high).toEqual({ fundamental: 1, harmonic2: 0, harmonic3: 0 });
    expect(computeHarmonicGains(220)).toEqual({ fundamental: 1, harmonic2: 0, harmonic3: 0 });
  });

  it('starts continuously, updates frequency live, stops with node cleanup, restarts, and disposes cleanly', async () => {
    const ctx = new MockAudioContext();
    const player = new TonePlayer({ createAudioContext: () => ctx });

    expect(player.isPlaying()).toBe(false);
    expect(player.getFrequency()).toBeNull();

    // 1. Start at 138.6 Hz (C#3, below 160 Hz so harmonics are active)
    const started = await player.start(138.6);
    expect(started).toBe(true);
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('running');
    expect(player.isPlaying()).toBe(true);
    expect(player.getFrequency()).toBe(138.6);

    // 3 oscillators (fundamental + 2nd + 3rd harmonic) started with NO auto-stop scheduled
    expect(ctx.oscillators).toHaveLength(3);
    const [osc1, osc2, osc3] = ctx.oscillators;
    expect(osc1.frequency.value).toBeCloseTo(138.6, 5);
    expect(osc2.frequency.value).toBeCloseTo(138.6 * 2, 5);
    expect(osc3.frequency.value).toBeCloseTo(138.6 * 3, 5);
    expect(osc1.startedAt).toBe(1.0);
    expect(osc1.stoppedAt).toBeNull();
    expect(osc2.stoppedAt).toBeNull();
    expect(osc3.stoppedAt).toBeNull();

    // Master gain ramps smoothly from 0 to ~0.35
    const [masterGain, g1, g2, g3] = ctx.gains;
    expect(masterGain.gain.calls[0]).toEqual({ method: 'setValueAtTime', args: [0, 1.0] });
    expect(masterGain.gain.calls[1].method).toBe('linearRampToValueAtTime');
    expect(masterGain.gain.calls[1].args[0]).toBeCloseTo(0.35, 3);
    expect(g2.gain.value).toBeGreaterThan(0);
    expect(g3.gain.value).toBeGreaterThan(0);

    // 2. Live frequency update while playing -> glides smoothly via setTargetAtTime
    ctx.currentTime = 2.5;
    player.setFrequency(220);
    expect(player.isPlaying()).toBe(true);
    expect(player.getFrequency()).toBe(220);
    expect(osc1.frequency.calls.at(-1)?.method).toBe('setTargetAtTime');
    expect(osc1.frequency.value).toBe(220);
    expect(osc2.frequency.value).toBe(440);
    expect(osc3.frequency.value).toBe(660);
    // Above 160 Hz, harmonic gains glide down to 0 and fundamental to 1
    expect(g1.gain.value).toBe(1);
    expect(g2.gain.value).toBe(0);
    expect(g3.gain.value).toBe(0);

    // 3. Stop -> fades out, schedules stop on all oscillators, cleans up nodes on ended
    ctx.currentTime = 4.0;
    player.stop();
    expect(player.isPlaying()).toBe(false);
    expect(player.getFrequency()).toBeNull();
    expect(osc1.stoppedAt).toBeGreaterThan(4.0);
    expect(osc2.stoppedAt).toBeGreaterThan(4.0);
    expect(osc3.stoppedAt).toBeGreaterThan(4.0);
    expect(masterGain.gain.calls.some((c) => c.method === 'cancelScheduledValues')).toBe(true);
    expect(masterGain.gain.value).toBe(0);

    // Simulate oscillator end event -> all voice nodes disconnected
    osc1.triggerEnded();
    expect(osc1.disconnected).toBe(true);
    expect(osc2.disconnected).toBe(true);
    expect(osc3.disconnected).toBe(true);
    expect(g1.disconnected).toBe(true);
    expect(g2.disconnected).toBe(true);
    expect(g3.disconnected).toBe(true);
    expect(masterGain.disconnected).toBe(true);

    // 4. Restart cleanly after stop
    ctx.currentTime = 5.0;
    const restarted = await player.start(60);
    expect(restarted).toBe(true);
    expect(player.isPlaying()).toBe(true);
    expect(player.getFrequency()).toBe(60);
    expect(ctx.oscillators).toHaveLength(6);

    // 5. Dispose immediately stops, disconnects active nodes, closes context, and prevents restart
    player.dispose();
    expect(player.isPlaying()).toBe(false);
    expect(player.getFrequency()).toBeNull();
    expect(ctx.closeCalls).toBe(1);
    expect(ctx.state).toBe('closed');
    expect(ctx.oscillators[3].disconnected).toBe(true);
    expect(ctx.gains[4].disconnected).toBe(true);

    expect(await player.start(110)).toBe(false);
  });

  it('cleans up nodes via fallback timer if onended does not fire', async () => {
    vi.useFakeTimers();
    try {
      const ctx = new MockAudioContext();
      const player = new TonePlayer({ createAudioContext: () => ctx });

      await player.start(100);
      player.stop();
      expect(ctx.oscillators[0].disconnected).toBe(false);

      vi.advanceTimersByTime(100);
      expect(ctx.oscillators[0].disconnected).toBe(true);
      expect(ctx.gains[0].disconnected).toBe(true);

      player.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces concurrent start() calls during delayed resume() into a single oscillator set and stops cleanly', async () => {
    let resolveResume!: () => void;
    class DelayedResumeAudioContext extends MockAudioContext {
      override state: AudioContextState = 'interrupted' as AudioContextState;
      override resume(): Promise<void> {
        this.resumeCalls++;
        return new Promise<void>((resolve) => {
          resolveResume = () => {
            this.state = 'running';
            resolve();
          };
        });
      }
    }

    const ctx = new DelayedResumeAudioContext();
    const player = new TonePlayer({ createAudioContext: () => ctx });

    const p1 = player.start(110);
    const p2 = player.start(185);

    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.oscillators).toHaveLength(0);

    resolveResume();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(ctx.oscillators).toHaveLength(3);
    expect(player.isPlaying()).toBe(true);
    expect(player.getFrequency()).toBe(185);
    expect(ctx.oscillators[0].frequency.value).toBeCloseTo(185, 5);

    // Immediate stop() cleanly stops the single active voice
    ctx.currentTime = 2.0;
    player.stop();
    expect(player.isPlaying()).toBe(false);
    expect(player.getFrequency()).toBeNull();
    expect(ctx.oscillators[0].stoppedAt).toBeGreaterThan(2.0);
    expect(ctx.oscillators[1].stoppedAt).toBeGreaterThan(2.0);
    expect(ctx.oscillators[2].stoppedAt).toBeGreaterThan(2.0);

    // If stop() is called while resume() is still pending, returns false and creates zero new oscillators
    ctx.state = 'suspended';
    const pCancelled1 = player.start(130);
    const pCancelled2 = player.start(150);
    player.stop();
    resolveResume();
    expect(await Promise.all([pCancelled1, pCancelled2])).toEqual([false, false]);
    expect(ctx.oscillators).toHaveLength(3);
    expect(player.isPlaying()).toBe(false);

    player.dispose();
  });
});
