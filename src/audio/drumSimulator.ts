import type { DrumType } from '../storage/tunerStore.ts';

export type SnareWireTension = 'loose' | 'medium' | 'tight';

export interface DrumHitSimParams {
  batterHz: number;
  resoHz: number | null;
  drumType: DrumType;
  snareWires: boolean;
  wireTension?: SnareWireTension;
}

export interface CoupledDrumAcoustics {
  coupledFundamentalHz: number;
  sustainSec: number;
  pitchBendRatio: number;
  headIntervalSemitones: number | null;
}

export interface SimAudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  cancelScheduledValues(cancelTime: number): unknown;
}

export interface SimAudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}

export interface SimGainNodeLike extends SimAudioNodeLike {
  readonly gain: SimAudioParamLike;
}

export interface SimOscillatorNodeLike extends SimAudioNodeLike {
  type: OscillatorType;
  readonly frequency: SimAudioParamLike;
  onended: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface SimBiquadFilterNodeLike extends SimAudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: SimAudioParamLike;
  readonly Q: SimAudioParamLike;
}

export interface SimAudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  getChannelData(channel: number): Float32Array;
}

export interface SimAudioBufferSourceNodeLike extends SimAudioNodeLike {
  buffer: SimAudioBufferLike | null;
  onended: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface SimAudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state: AudioContextState;
  readonly destination: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): SimOscillatorNodeLike;
  createGain(): SimGainNodeLike;
  createBiquadFilter(): SimBiquadFilterNodeLike;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): SimAudioBufferLike;
  createBufferSource(): SimAudioBufferSourceNodeLike;
}

export interface DrumSoundSimulatorOptions {
  createAudioContext?: () => SimAudioContextLike | null;
  masterGain?: number;
}

interface StoppableSource {
  onended: (() => void) | null;
  stop(when?: number): void;
}

interface ActiveHitVoice {
  nodes: SimAudioNodeLike[];
  sources: StoppableSource[];
  primarySource: StoppableSource;
  cleanedUp: boolean;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_MASTER_GAIN = 0.65;
const MIN_EXP_GAIN = 0.0005;
const STICK_ATTACK_SEC = 0.005;

const COUPLING_FACTORS: Record<DrumType, number> = {
  snare: 0.66,
  tom: 0.63,
  kick: 0.68,
  generic: 0.64,
};

const SINGLE_HEAD_SUSTAIN_SEC: Record<DrumType, number> = {
  kick: 0.42,
  tom: 0.58,
  snare: 0.34,
  generic: 0.48,
};

const DUAL_UNISON_SUSTAIN_SEC: Record<DrumType, number> = {
  kick: 0.58,
  tom: 0.92,
  snare: 0.48,
  generic: 0.76,
};

const STICK_ATTACK_CENTER_HZ: Record<DrumType, number> = {
  kick: 1300,
  tom: 2200,
  snare: 3000,
  generic: 2500,
};

type AudioContextConstructor = typeof AudioContext;

function defaultCreateAudioContext(): SimAudioContextLike | null {
  if (typeof window === 'undefined' && typeof globalThis.AudioContext === 'undefined') {
    return null;
  }
  const win = (typeof window !== 'undefined' ? window : globalThis) as {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  const Ctor = globalThis.AudioContext ?? win.AudioContext ?? win.webkitAudioContext ?? null;
  if (!Ctor) {
    return null;
  }
  try {
    return new Ctor({ latencyHint: 'interactive' }) as unknown as SimAudioContextLike;
  } catch {
    return new Ctor() as unknown as SimAudioContextLike;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundToThreeDecimals(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function safeDisconnect(node: SimAudioNodeLike): void {
  try {
    node.disconnect();
  } catch {
    // Ignore disconnect errors during cleanup
  }
}

function safeStopSource(source: StoppableSource, when?: number): void {
  try {
    if (when !== undefined) {
      source.stop(when);
    } else {
      source.stop();
    }
  } catch {
    // Ignore stop errors if source already stopped
  }
}

function fillWhiteNoise(buffer: SimAudioBufferLike, seed: number): void {
  const data = buffer.getChannelData(0);
  let state = (seed >>> 0) || 1;
  for (let i = 0; i < data.length; i++) {
    state = (1664525 * state + 1013904223) >>> 0;
    data[i] = (state / 0xffffffff) * 2 - 1;
  }
}

/**
 * Pure acoustic coupling calculator for single-head and open dual-head drums.
 *
 * - Single head (`resoHz === null`): fundamental equals batterHz with natural base sustain.
 * - Dual head (`resoHz !== null`): coupled shell air-column lowers the audible fundamental
 *   below the individual head pitches; unison tuning maximizes sustain; reso < batter yields
 *   a downward pitch bend (`pitchBendRatio < 1`); reso > batter yields a tighter upward/focused
 *   attack (`pitchBendRatio > 1`).
 */
export function computeCoupledAcoustics(
  batterHz: number,
  resoHz: number | null,
  drumType: DrumType,
): CoupledDrumAcoustics {
  const safeBatter = Number.isFinite(batterHz) && batterHz > 0 ? clamp(batterHz, 20, 800) : 100;
  const safeReso =
    resoHz !== null && Number.isFinite(resoHz) && resoHz > 0 ? clamp(resoHz, 20, 800) : null;

  if (safeReso === null) {
    return {
      coupledFundamentalHz: roundToOneDecimal(safeBatter),
      sustainSec: SINGLE_HEAD_SUSTAIN_SEC[drumType] ?? SINGLE_HEAD_SUSTAIN_SEC.generic,
      pitchBendRatio: 1,
      headIntervalSemitones: null,
    };
  }

  const ratio = safeReso / safeBatter;
  const headIntervalSemitones = Math.round(12 * Math.log2(ratio) * 100) / 100;
  const couplingFactor = COUPLING_FACTORS[drumType] ?? COUPLING_FACTORS.generic;
  const coupledFundamentalHz = Math.max(
    28,
    roundToOneDecimal(Math.sqrt(safeBatter * safeReso) * couplingFactor),
  );

  // Sustain peaks at unison (0 semitones) and shortens into punchier decay as head interval widens
  const baseUnisonSustain = DUAL_UNISON_SUSTAIN_SEC[drumType] ?? DUAL_UNISON_SUSTAIN_SEC.generic;
  const absSemitones = Math.abs(headIntervalSemitones);
  const sustainFactor = 0.4 + 0.6 * Math.exp(-Math.pow(absSemitones / 5.5, 1.35));
  const sustainSec = roundToThreeDecimals(baseUnisonSustain * sustainFactor);

  // Pitch bend: reso < batter bends downward (< 1), reso > batter tightens/lifts (> 1), unison is stable (1)
  let pitchBendRatio = 1;
  if (ratio < 0.94) {
    const bendDepth = Math.min(0.12, (0.94 - ratio) * 0.35 + 0.025);
    pitchBendRatio = roundToThreeDecimals(1 - bendDepth);
  } else if (ratio > 1.06) {
    const bendLift = Math.min(0.08, (ratio - 1.06) * 0.16 + 0.015);
    pitchBendRatio = roundToThreeDecimals(1 + bendLift);
  }

  return {
    coupledFundamentalHz,
    sustainSec,
    pitchBendRatio,
    headIntervalSemitones,
  };
}

interface SnareWireProfile {
  snapHz: number;
  sizzleHz: number;
  decaySec: number;
  snapGain: number;
  sizzleGain: number;
}

function computeSnareWireProfile(
  resoHz: number | null,
  tension: SnareWireTension,
): SnareWireProfile {
  // Higher reso head tension -> tighter, brighter snare wire response; lower -> looser, longer buzz
  const resoNorm = resoHz !== null && Number.isFinite(resoHz) ? clamp((resoHz - 220) / 220, 0, 1) : 0.5;

  if (tension === 'loose') {
    return {
      snapHz: Math.round(2000 + 300 * resoNorm),
      sizzleHz: Math.round(4500 + 900 * resoNorm),
      decaySec: roundToThreeDecimals(0.36 - 0.1 * resoNorm),
      snapGain: 0.25,
      sizzleGain: 0.28,
    };
  }
  if (tension === 'tight') {
    return {
      snapHz: Math.round(2500 + 300 * resoNorm),
      sizzleHz: Math.round(6200 + 1300 * resoNorm),
      decaySec: roundToThreeDecimals(0.15 - 0.04 * resoNorm),
      snapGain: 0.2,
      sizzleGain: 0.24,
    };
  }
  return {
    snapHz: Math.round(2250 + 350 * resoNorm),
    sizzleHz: Math.round(5400 + 1100 * resoNorm),
    decaySec: roundToThreeDecimals(0.24 - 0.07 * resoNorm),
    snapGain: 0.23,
    sizzleGain: 0.26,
  };
}

/**
 * Physical-inspired Web Audio synthesizer for single-head, open dual-head coupled drums,
 * and snare wire strand response.
 */
export class DrumSoundSimulator {
  private readonly createAudioContext: () => SimAudioContextLike | null;
  private readonly masterGainLevel: number;

  private audioContext: SimAudioContextLike | null = null;
  private readonly activeVoices = new Set<ActiveHitVoice>();
  private disposed = false;
  private noiseSeed = 0x51a7e123;

  constructor(options: DrumSoundSimulatorOptions = {}) {
    this.createAudioContext = options.createAudioContext ?? defaultCreateAudioContext;
    const requestedGain = options.masterGain ?? DEFAULT_MASTER_GAIN;
    this.masterGainLevel = Number.isFinite(requestedGain)
      ? clamp(requestedGain, 0.05, 0.85)
      : DEFAULT_MASTER_GAIN;
  }

  async playHit(params: DrumHitSimParams): Promise<boolean> {
    if (this.disposed || !Number.isFinite(params.batterHz) || params.batterHz <= 0) {
      return false;
    }

    let ctx = this.audioContext;
    if (!ctx || ctx.state === 'closed') {
      try {
        ctx = this.createAudioContext();
      } catch {
        ctx = null;
      }
      if (!ctx) {
        return false;
      }
      this.audioContext = ctx;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }

    if (this.disposed || ctx.state === 'closed') {
      return false;
    }

    const now = ctx.currentTime;
    const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
    const acoustics = computeCoupledAcoustics(params.batterHz, params.resoHz, params.drumType);
    const wireTension: SnareWireTension = params.wireTension ?? 'medium';
    const wireProfile = params.snareWires
      ? computeSnareWireProfile(params.resoHz, wireTension)
      : null;

    const nodes: SimAudioNodeLike[] = [];
    const sources: StoppableSource[] = [];

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(this.masterGainLevel, now);
    masterGain.connect(ctx.destination);
    nodes.push(masterGain);

    const addDecayingSine = (
      startHz: number,
      endHz: number,
      bendDurationSec: number,
      peakGain: number,
      decaySec: number,
    ): SimOscillatorNodeLike => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const safeStartHz = clamp(startHz, 20, sampleRate * 0.45);
      const safeEndHz = clamp(endHz, 20, sampleRate * 0.45);
      osc.frequency.setValueAtTime(safeStartHz, now);
      if (Math.abs(safeEndHz - safeStartHz) > 0.05) {
        osc.frequency.exponentialRampToValueAtTime(safeEndHz, now + Math.max(0.015, bendDurationSec));
      }

      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(MIN_EXP_GAIN, now);
      gainNode.gain.linearRampToValueAtTime(peakGain, now + 0.002);
      gainNode.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + Math.max(0.03, decaySec));

      osc.connect(gainNode);
      gainNode.connect(masterGain);

      const stopAt = now + Math.max(0.04, decaySec) + 0.02;
      osc.start(now);
      osc.stop(stopAt);

      nodes.push(osc, gainNode);
      sources.push(osc);
      return osc;
    };

    // 1. Coupled fundamental body tone with head-coupling pitch bend
    const bodyEndHz = Math.max(20, acoustics.coupledFundamentalHz * acoustics.pitchBendRatio);
    const bodyBendDuration = Math.min(0.16, acoustics.sustainSec * 0.42);
    const bodyOsc = addDecayingSine(
      acoustics.coupledFundamentalHz,
      bodyEndHz,
      bodyBendDuration,
      params.resoHz !== null ? 0.52 : 0.56,
      acoustics.sustainSec,
    );

    // 2. Batter head & (if dual-head) reso head resonance modes
    addDecayingSine(
      params.batterHz,
      params.batterHz,
      0.04,
      params.resoHz !== null ? 0.16 : 0.1,
      acoustics.sustainSec * 0.55,
    );

    if (params.resoHz !== null && Number.isFinite(params.resoHz) && params.resoHz > 0) {
      addDecayingSine(
        params.resoHz,
        params.resoHz,
        0.04,
        0.14,
        acoustics.sustainSec * 0.72,
      );
    }

    // 3. Circular membrane inharmonic overtones (1.59x and 2.14x, fast decay)
    addDecayingSine(
      acoustics.coupledFundamentalHz * 1.59,
      acoustics.coupledFundamentalHz * 1.59,
      0.03,
      0.15,
      acoustics.sustainSec * 0.34,
    );
    addDecayingSine(
      acoustics.coupledFundamentalHz * 2.14,
      acoustics.coupledFundamentalHz * 2.14,
      0.03,
      0.08,
      acoustics.sustainSec * 0.22,
    );

    // 4. 5ms bandpass stick attack noise burst
    const attackSamples = Math.max(64, Math.round(sampleRate * (STICK_ATTACK_SEC + 0.008)));
    const attackBuffer = ctx.createBuffer(1, attackSamples, sampleRate);
    fillWhiteNoise(attackBuffer, ++this.noiseSeed);

    const attackSource = ctx.createBufferSource();
    attackSource.buffer = attackBuffer;

    const attackFilter = ctx.createBiquadFilter();
    attackFilter.type = 'bandpass';
    attackFilter.frequency.setValueAtTime(
      STICK_ATTACK_CENTER_HZ[params.drumType] ?? STICK_ATTACK_CENTER_HZ.generic,
      now,
    );
    attackFilter.Q.setValueAtTime(1.4, now);

    const attackGain = ctx.createGain();
    attackGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
    attackGain.gain.linearRampToValueAtTime(0.3, now + 0.001);
    attackGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + STICK_ATTACK_SEC + 0.002);

    attackSource.connect(attackFilter);
    attackFilter.connect(attackGain);
    attackGain.connect(masterGain);

    attackSource.start(now);
    attackSource.stop(now + STICK_ATTACK_SEC + 0.01);
    nodes.push(attackSource, attackFilter, attackGain);
    sources.push(attackSource);

    // 5. Snare wire strands (2 parallel filtered noise paths: body snap + wire sizzle)
    let primarySource: StoppableSource = bodyOsc;
    let totalDurationSec = acoustics.sustainSec + 0.03;

    if (wireProfile) {
      const wireDurationSec = wireProfile.decaySec + 0.03;
      const wireSamples = Math.max(256, Math.round(sampleRate * wireDurationSec));
      const wireBuffer = ctx.createBuffer(1, wireSamples, sampleRate);
      fillWhiteNoise(wireBuffer, ++this.noiseSeed);

      const wireSource = ctx.createBufferSource();
      wireSource.buffer = wireBuffer;

      // Path A: mid-high body snap bandpass (~2.0~2.8 kHz)
      const snapFilter = ctx.createBiquadFilter();
      snapFilter.type = 'bandpass';
      snapFilter.frequency.setValueAtTime(wireProfile.snapHz, now);
      snapFilter.Q.setValueAtTime(1.7, now);

      const snapGain = ctx.createGain();
      snapGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      snapGain.gain.linearRampToValueAtTime(wireProfile.snapGain, now + 0.002);
      snapGain.gain.exponentialRampToValueAtTime(
        MIN_EXP_GAIN,
        now + Math.max(0.04, wireProfile.decaySec * 0.78),
      );

      wireSource.connect(snapFilter);
      snapFilter.connect(snapGain);
      snapGain.connect(masterGain);

      // Path B: high wire sizzle highpass (~4.5~7.5 kHz)
      const sizzleFilter = ctx.createBiquadFilter();
      sizzleFilter.type = 'highpass';
      sizzleFilter.frequency.setValueAtTime(wireProfile.sizzleHz, now);
      sizzleFilter.Q.setValueAtTime(0.85, now);

      const sizzleGain = ctx.createGain();
      sizzleGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      sizzleGain.gain.linearRampToValueAtTime(wireProfile.sizzleGain, now + 0.003);
      sizzleGain.gain.exponentialRampToValueAtTime(
        MIN_EXP_GAIN,
        now + Math.max(0.05, wireProfile.decaySec),
      );

      wireSource.connect(sizzleFilter);
      sizzleFilter.connect(sizzleGain);
      sizzleGain.connect(masterGain);

      wireSource.start(now);
      wireSource.stop(now + wireDurationSec);

      nodes.push(wireSource, snapFilter, snapGain, sizzleFilter, sizzleGain);
      sources.push(wireSource);

      if (wireDurationSec > totalDurationSec) {
        totalDurationSec = wireDurationSec;
        primarySource = wireSource;
      }
    }

    const voice: ActiveHitVoice = {
      nodes,
      sources,
      primarySource,
      cleanedUp: false,
      cleanupTimer: null,
    };

    this.activeVoices.add(voice);

    primarySource.onended = () => {
      this.cleanupVoice(voice, false);
    };

    voice.cleanupTimer = setTimeout(() => {
      this.cleanupVoice(voice, false);
    }, Math.ceil((totalDurationSec + 0.06) * 1000));

    return true;
  }

  dispose(): void {
    this.disposed = true;
    for (const voice of Array.from(this.activeVoices)) {
      this.cleanupVoice(voice, true);
    }
    this.activeVoices.clear();

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    }
  }

  private cleanupVoice(voice: ActiveHitVoice, forceStop: boolean): void {
    if (voice.cleanedUp) {
      return;
    }
    voice.cleanedUp = true;
    this.activeVoices.delete(voice);

    if (voice.cleanupTimer !== null) {
      clearTimeout(voice.cleanupTimer);
      voice.cleanupTimer = null;
    }

    voice.primarySource.onended = null;

    if (forceStop) {
      for (const source of voice.sources) {
        safeStopSource(source);
      }
    }

    for (const node of voice.nodes) {
      safeDisconnect(node);
    }
  }
}
