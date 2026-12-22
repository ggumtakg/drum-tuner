export interface ToneAudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues(cancelTime: number): unknown;
}

export interface ToneAudioNodeLike {
  connect(destination: unknown): unknown;
  disconnect(): void;
}

export interface ToneGainNodeLike extends ToneAudioNodeLike {
  readonly gain: ToneAudioParamLike;
}

export interface ToneOscillatorNodeLike extends ToneAudioNodeLike {
  type: OscillatorType;
  readonly frequency: ToneAudioParamLike;
  onended: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface ToneAudioContextLike {
  readonly currentTime: number;
  readonly state: AudioContextState;
  readonly destination: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): ToneOscillatorNodeLike;
  createGain(): ToneGainNodeLike;
}

export interface TonePlayerOptions {
  createAudioContext?: () => ToneAudioContextLike | null;
  masterGain?: number;
}

export interface HarmonicGains {
  fundamental: number;
  harmonic2: number;
  harmonic3: number;
}

const DEFAULT_MASTER_GAIN = 0.35;
const FADE_IN_SEC = 0.025;
const FADE_OUT_SEC = 0.025;
const STOP_MARGIN_SEC = 0.005;
const FREQ_GLIDE_TIME_CONSTANT_SEC = 0.015;
const LOW_FREQ_BOOST_THRESHOLD_HZ = 160;
const LOW_FREQ_BOOST_FLOOR_HZ = 30;

interface ActiveVoice {
  fundamentalOsc: ToneOscillatorNodeLike;
  harmonic2Osc: ToneOscillatorNodeLike;
  harmonic3Osc: ToneOscillatorNodeLike;
  fundamentalGain: ToneGainNodeLike;
  harmonic2Gain: ToneGainNodeLike;
  harmonic3Gain: ToneGainNodeLike;
  masterGain: ToneGainNodeLike;
  cleanedUp: boolean;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

type AudioContextConstructor = typeof AudioContext;

function defaultCreateAudioContext(): ToneAudioContextLike | null {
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
    return new Ctor({ latencyHint: 'interactive' }) as unknown as ToneAudioContextLike;
  } catch {
    return new Ctor() as unknown as ToneAudioContextLike;
  }
}

/**
 * Computes normalized harmonic gains so low drum frequencies (< 160 Hz) remain clearly audible
 * on small mobile phone speakers while keeping peak sum strictly <= 1.0 (no clipping).
 */
export function computeHarmonicGains(frequencyHz: number): HarmonicGains {
  if (!Number.isFinite(frequencyHz) || frequencyHz >= LOW_FREQ_BOOST_THRESHOLD_HZ) {
    return { fundamental: 1, harmonic2: 0, harmonic3: 0 };
  }

  const ratio = Math.min(
    1,
    Math.max(
      0,
      (LOW_FREQ_BOOST_THRESHOLD_HZ - frequencyHz) /
        (LOW_FREQ_BOOST_THRESHOLD_HZ - LOW_FREQ_BOOST_FLOOR_HZ),
    ),
  );
  const boost = Math.pow(ratio, 0.85);
  const raw2 = 0.45 * boost;
  const raw3 = 0.25 * boost;
  const total = 1 + raw2 + raw3;

  return {
    fundamental: 1 / total,
    harmonic2: raw2 / total,
    harmonic3: raw3 / total,
  };
}

function safeDisconnect(node: ToneAudioNodeLike): void {
  try {
    node.disconnect();
  } catch {
    // Ignore disconnect errors during cleanup
  }
}

function safeStopOsc(osc: ToneOscillatorNodeLike, when?: number): void {
  try {
    if (when !== undefined) {
      osc.stop(when);
    } else {
      osc.stop();
    }
  } catch {
    // Ignore stop errors if oscillator already stopped
  }
}

function isSuspendedOrInterrupted(state: AudioContextState): boolean {
  return state === 'suspended' || (state as string) === 'interrupted';
}

export class TonePlayer {
  private readonly createAudioContext: () => ToneAudioContextLike | null;
  private readonly masterGainLevel: number;

  private audioContext: ToneAudioContextLike | null = null;
  private voice: ActiveVoice | null = null;
  private readonly fadingVoices = new Set<ActiveVoice>();
  private playing = false;
  private currentFrequencyHz: number | null = null;
  private disposed = false;
  private sessionToken = 0;
  private startPromise: Promise<boolean> | null = null;
  private pendingFrequencyHz: number | null = null;

  constructor(options: TonePlayerOptions = {}) {
    this.createAudioContext = options.createAudioContext ?? defaultCreateAudioContext;
    const requestedGain = options.masterGain ?? DEFAULT_MASTER_GAIN;
    this.masterGainLevel = Number.isFinite(requestedGain)
      ? Math.max(0.05, Math.min(0.6, requestedGain))
      : DEFAULT_MASTER_GAIN;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getFrequency(): number | null {
    return this.currentFrequencyHz;
  }

  start(frequencyHz: number): Promise<boolean> {
    if (this.disposed || !Number.isFinite(frequencyHz) || frequencyHz <= 0) {
      return Promise.resolve(false);
    }

    if (this.startPromise !== null) {
      this.pendingFrequencyHz = frequencyHz;
      return this.startPromise;
    }

    if (this.playing && this.voice && this.audioContext && this.audioContext.state !== 'closed') {
      if (!isSuspendedOrInterrupted(this.audioContext.state)) {
        this.setFrequency(frequencyHz);
        return Promise.resolve(true);
      }

      this.pendingFrequencyHz = frequencyHz;
      const token = ++this.sessionToken;
      const ctx = this.audioContext;
      const resumePromise = (async (): Promise<boolean> => {
        try {
          await ctx.resume();
        } catch {
          return false;
        }
        if (this.disposed || token !== this.sessionToken || !this.playing || !this.voice) {
          return false;
        }
        this.setFrequency(this.pendingFrequencyHz ?? frequencyHz);
        return true;
      })().finally(() => {
        if (this.startPromise === resumePromise) {
          this.startPromise = null;
          this.pendingFrequencyHz = null;
        }
      });

      this.startPromise = resumePromise;
      return resumePromise;
    }

    this.pendingFrequencyHz = frequencyHz;
    const token = ++this.sessionToken;
    const startupPromise = this.performColdStart(token, frequencyHz).finally(() => {
      if (this.startPromise === startupPromise) {
        this.startPromise = null;
        this.pendingFrequencyHz = null;
      }
    });
    this.startPromise = startupPromise;
    return startupPromise;
  }

  private async performColdStart(token: number, fallbackHz: number): Promise<boolean> {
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

    if (isSuspendedOrInterrupted(ctx.state)) {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }

    if (this.disposed || token !== this.sessionToken || ctx.state === 'closed') {
      return false;
    }

    const targetHz = this.pendingFrequencyHz ?? fallbackHz;
    const now = ctx.currentTime;
    const gains = computeHarmonicGains(targetHz);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0, now);
    masterGain.gain.linearRampToValueAtTime(this.masterGainLevel, now + FADE_IN_SEC);
    masterGain.connect(ctx.destination);

    const fundamentalOsc = ctx.createOscillator();
    fundamentalOsc.type = 'sine';
    fundamentalOsc.frequency.setValueAtTime(targetHz, now);

    const fundamentalGain = ctx.createGain();
    fundamentalGain.gain.setValueAtTime(gains.fundamental, now);

    const harmonic2Osc = ctx.createOscillator();
    harmonic2Osc.type = 'sine';
    harmonic2Osc.frequency.setValueAtTime(targetHz * 2, now);

    const harmonic2Gain = ctx.createGain();
    harmonic2Gain.gain.setValueAtTime(gains.harmonic2, now);

    const harmonic3Osc = ctx.createOscillator();
    harmonic3Osc.type = 'sine';
    harmonic3Osc.frequency.setValueAtTime(targetHz * 3, now);

    const harmonic3Gain = ctx.createGain();
    harmonic3Gain.gain.setValueAtTime(gains.harmonic3, now);

    fundamentalOsc.connect(fundamentalGain);
    fundamentalGain.connect(masterGain);

    harmonic2Osc.connect(harmonic2Gain);
    harmonic2Gain.connect(masterGain);

    harmonic3Osc.connect(harmonic3Gain);
    harmonic3Gain.connect(masterGain);

    fundamentalOsc.start(now);
    harmonic2Osc.start(now);
    harmonic3Osc.start(now);

    this.voice = {
      fundamentalOsc,
      harmonic2Osc,
      harmonic3Osc,
      fundamentalGain,
      harmonic2Gain,
      harmonic3Gain,
      masterGain,
      cleanedUp: false,
      cleanupTimer: null,
    };
    this.playing = true;
    this.currentFrequencyHz = targetHz;
    return true;
  }

  setFrequency(frequencyHz: number): void {
    if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) {
      return;
    }
    if (this.startPromise !== null) {
      this.pendingFrequencyHz = frequencyHz;
    }
    if (!this.playing || !this.voice || !this.audioContext) {
      return;
    }

    const now = this.audioContext.currentTime;
    const gains = computeHarmonicGains(frequencyHz);

    this.voice.fundamentalOsc.frequency.setTargetAtTime(
      frequencyHz,
      now,
      FREQ_GLIDE_TIME_CONSTANT_SEC,
    );
    this.voice.harmonic2Osc.frequency.setTargetAtTime(
      frequencyHz * 2,
      now,
      FREQ_GLIDE_TIME_CONSTANT_SEC,
    );
    this.voice.harmonic3Osc.frequency.setTargetAtTime(
      frequencyHz * 3,
      now,
      FREQ_GLIDE_TIME_CONSTANT_SEC,
    );

    this.voice.fundamentalGain.gain.setTargetAtTime(
      gains.fundamental,
      now,
      FREQ_GLIDE_TIME_CONSTANT_SEC,
    );
    this.voice.harmonic2Gain.gain.setTargetAtTime(
      gains.harmonic2,
      now,
      FREQ_GLIDE_TIME_CONSTANT_SEC,
    );
    this.voice.harmonic3Gain.gain.setTargetAtTime(
      gains.harmonic3,
      now,
      FREQ_GLIDE_TIME_CONSTANT_SEC,
    );

    this.currentFrequencyHz = frequencyHz;
  }

  stop(): void {
    this.sessionToken++;
    this.startPromise = null;
    this.pendingFrequencyHz = null;
    this.playing = false;
    this.currentFrequencyHz = null;

    const voice = this.voice;
    this.voice = null;
    if (!voice) {
      return;
    }

    const ctx = this.audioContext;
    if (!ctx || ctx.state === 'closed') {
      this.cleanupVoice(voice, true);
      return;
    }

    this.fadingVoices.add(voice);
    const now = ctx.currentTime;
    const stopAt = now + FADE_OUT_SEC + STOP_MARGIN_SEC;

    voice.masterGain.gain.cancelScheduledValues(now);
    voice.masterGain.gain.setValueAtTime(voice.masterGain.gain.value, now);
    voice.masterGain.gain.linearRampToValueAtTime(0, now + FADE_OUT_SEC);

    voice.fundamentalOsc.onended = () => {
      this.cleanupVoice(voice, false);
    };

    safeStopOsc(voice.fundamentalOsc, stopAt);
    safeStopOsc(voice.harmonic2Osc, stopAt);
    safeStopOsc(voice.harmonic3Osc, stopAt);

    voice.cleanupTimer = setTimeout(() => {
      this.cleanupVoice(voice, false);
    }, Math.ceil((FADE_OUT_SEC + STOP_MARGIN_SEC + 0.04) * 1000));
  }

  dispose(): void {
    this.disposed = true;
    this.sessionToken++;
    this.startPromise = null;
    this.pendingFrequencyHz = null;
    this.playing = false;
    this.currentFrequencyHz = null;

    if (this.voice) {
      const active = this.voice;
      this.voice = null;
      this.cleanupVoice(active, true);
    }

    for (const fading of Array.from(this.fadingVoices)) {
      this.cleanupVoice(fading, true);
    }
    this.fadingVoices.clear();

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    }
  }

  private cleanupVoice(voice: ActiveVoice, forceStop: boolean): void {
    if (voice.cleanedUp) {
      return;
    }
    voice.cleanedUp = true;
    this.fadingVoices.delete(voice);

    if (voice.cleanupTimer !== null) {
      clearTimeout(voice.cleanupTimer);
      voice.cleanupTimer = null;
    }

    voice.fundamentalOsc.onended = null;

    if (forceStop) {
      safeStopOsc(voice.fundamentalOsc);
      safeStopOsc(voice.harmonic2Osc);
      safeStopOsc(voice.harmonic3Osc);
    }

    safeDisconnect(voice.fundamentalOsc);
    safeDisconnect(voice.harmonic2Osc);
    safeDisconnect(voice.harmonic3Osc);
    safeDisconnect(voice.fundamentalGain);
    safeDisconnect(voice.harmonic2Gain);
    safeDisconnect(voice.harmonic3Gain);
    safeDisconnect(voice.masterGain);
  }
}
