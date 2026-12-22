import { describe, expect, it } from 'vitest';
import {
  BiquadFilter,
  CascadedBandpassFilter,
  DrumHitAnalyzer,
  NOTE_NAMES,
  analyzeDrumAudio,
  computeBandpassRange,
  detectDrumPitch,
  evaluateTuning,
  frequencyToNote,
  getValidOctavesForNote,
  linearToDb,
  noteToFrequency,
  parseNoteInput,
  resolveNoteToTargetHz,
  type DrumHitResult,
} from '../index.ts';

const SAMPLE_RATE = 48000;
const FRAME_SIZE = 1024;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function generateNoise(length: number, amplitude: number, seed = 42): Float32Array {
  const rand = createSeededRandom(seed);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = (rand() * 2 - 1) * amplitude;
  }
  return out;
}

function generateSine(
  freqHz: number,
  length: number,
  sampleRate = SAMPLE_RATE,
  amplitude = 0.6,
): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

/**
 * Synthesizes a realistic drum hit:
 * - brief 5 ms broadband stick attack click
 * - exponentially decaying fundamental
 * - circular membrane inharmonic overtones at 1.59x and 2.14x
 */
function synthesizeDrumHit(options: {
  fundamentalHz: number;
  sampleRate?: number;
  durationSec?: number;
  amplitude?: number;
  decaySec?: number;
  overtone1Ratio?: number;
  overtone2Ratio?: number;
  clickAmplitude?: number;
  seed?: number;
}): Float32Array {
  const sampleRate = options.sampleRate ?? SAMPLE_RATE;
  const durationSec = options.durationSec ?? 0.35;
  const amplitude = options.amplitude ?? 0.55;
  const decaySec = options.decaySec ?? 0.18;
  const overtone1Ratio = options.overtone1Ratio ?? 0.42;
  const overtone2Ratio = options.overtone2Ratio ?? 0.24;
  const clickAmplitude = options.clickAmplitude ?? 0.25;

  const totalSamples = Math.round(durationSec * sampleRate);
  const out = new Float32Array(totalSamples);
  const rand = createSeededRandom(options.seed ?? 1337);
  const clickSamples = Math.round(0.005 * sampleRate);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const envFund = Math.exp(-t / decaySec);
    const envOver1 = Math.exp(-t / (decaySec * 0.55));
    const envOver2 = Math.exp(-t / (decaySec * 0.35));

    const fundamental = Math.sin(2 * Math.PI * options.fundamentalHz * t) * envFund;
    const overtone1 =
      overtone1Ratio * Math.sin(2 * Math.PI * options.fundamentalHz * 1.59 * t) * envOver1;
    const overtone2 =
      overtone2Ratio * Math.sin(2 * Math.PI * options.fundamentalHz * 2.14 * t) * envOver2;

    let click = 0;
    if (i < clickSamples) {
      click = (rand() * 2 - 1) * clickAmplitude * (1 - i / clickSamples);
    }

    out[i] = amplitude * (fundamental + overtone1 + overtone2) + click;
  }

  return out;
}

function feedSignalInFrames(
  analyzer: DrumHitAnalyzer,
  signal: Float32Array,
  startTimestamp = 1000,
  sampleRate = SAMPLE_RATE,
): {
  hits: DrumHitResult[];
  calibrationResults: Array<{ noiseFloorDb: number; recommendedGateThresholdDb: number }>;
} {
  const hits: DrumHitResult[] = [];
  const calibrationResults: Array<{ noiseFloorDb: number; recommendedGateThresholdDb: number }> =
    [];

  for (let offset = 0; offset < signal.length; offset += FRAME_SIZE) {
    const frame = signal.subarray(offset, Math.min(signal.length, offset + FRAME_SIZE));
    const frameTime = startTimestamp + Math.round((offset / sampleRate) * 1000);
    const res = analyzer.processFrame(frame, frameTime);
    if (res.calibrationResult) {
      calibrationResults.push(res.calibrationResult);
    }
    if (res.hit) {
      hits.push(res.hit);
    }
  }

  return { hits, calibrationResults };
}

describe('note & tuning evaluation', () => {
  it('converts reference frequencies to musical notes accurately', () => {
    expect(frequencyToNote(220)).toEqual({
      name: 'A',
      octave: 3,
      label: 'A3',
      cents: 0,
    });
    expect(frequencyToNote(440)).toEqual({
      name: 'A',
      octave: 4,
      label: 'A4',
      cents: 0,
    });
  });

  it('evaluates low, in-tune, and high states with normalized gauge offset', () => {
    const low = evaluateTuning(96.5, 100, 1.0);
    expect(low.status).toBe('low');
    expect(low.deltaHz).toBeCloseTo(-3.5, 5);
    expect(low.normalizedOffset).toBeLessThan(0);

    const exactTolerance = evaluateTuning(101.0, 100, 1.0);
    expect(exactTolerance.status).toBe('in-tune');
    expect(exactTolerance.deltaHz).toBeCloseTo(1.0, 5);

    const high = evaluateTuning(104.2, 100, 1.0);
    expect(high.status).toBe('high');
    expect(high.deltaHz).toBeCloseTo(4.2, 5);
    expect(high.normalizedOffset).toBeGreaterThan(0);
    expect(high.targetNote.label).toBe('G2');
  });

  it('converts note names and octaves to A4=440 equal-tempered frequencies', () => {
    expect(NOTE_NAMES).toHaveLength(12);
    expect(noteToFrequency('A', 4)).toBe(440);
    expect(noteToFrequency('C#', 3)).toBe(138.6);
    expect(noteToFrequency('A', 2)).toBe(110);
    expect(noteToFrequency('B', 0)).toBe(30.9);
    expect(noteToFrequency('D', 5)).toBe(587.3);
  });

  it('computes valid octaves and resolves preferred octaves within [30, 600] Hz boundaries', () => {
    expect(getValidOctavesForNote('B')).toEqual([0, 1, 2, 3, 4]);
    expect(getValidOctavesForNote('C')).toEqual([1, 2, 3, 4, 5]);
    expect(getValidOctavesForNote('D')).toEqual([1, 2, 3, 4, 5]);
    expect(getValidOctavesForNote('D#')).toEqual([1, 2, 3, 4]);
    expect(getValidOctavesForNote('A#')).toEqual([1, 2, 3, 4]);

    for (const note of NOTE_NAMES) {
      const octaves = getValidOctavesForNote(note);
      expect(octaves.length).toBeGreaterThan(0);
      for (const oct of octaves) {
        const hz = noteToFrequency(note, oct);
        expect(hz).toBeGreaterThanOrEqual(30);
        expect(hz).toBeLessThanOrEqual(600);
      }
    }

    expect(resolveNoteToTargetHz('C#', 3)).toEqual({
      name: 'C#',
      octave: 3,
      label: 'C#3',
      frequencyHz: 138.6,
    });
    expect(resolveNoteToTargetHz('C#', 0)).toEqual({
      name: 'C#',
      octave: 1,
      label: 'C#1',
      frequencyHz: 34.6,
    });
    expect(resolveNoteToTargetHz('D#', 6)).toEqual({
      name: 'D#',
      octave: 4,
      label: 'D#4',
      frequencyHz: 311.1,
    });
  });

  it('parses note input with enharmonics, case/space tolerance, default octave, and range validation', () => {
    expect(parseNoteInput('C#')).toEqual({
      name: 'C#',
      octave: 3,
      label: 'C#3',
      frequencyHz: 138.6,
    });
    expect(parseNoteInput('c#3')).toEqual({
      name: 'C#',
      octave: 3,
      label: 'C#3',
      frequencyHz: 138.6,
    });
    expect(parseNoteInput('  Db 3 ')).toEqual({
      name: 'C#',
      octave: 3,
      label: 'C#3',
      frequencyHz: 138.6,
    });
    expect(parseNoteInput('Bb2')).toEqual({
      name: 'A#',
      octave: 2,
      label: 'A#2',
      frequencyHz: 116.5,
    });
    expect(parseNoteInput('b♭2')).toEqual({
      name: 'A#',
      octave: 2,
      label: 'A#2',
      frequencyHz: 116.5,
    });

    // Enharmonic boundary octaves
    expect(parseNoteInput('Cb4')).toEqual({
      name: 'B',
      octave: 3,
      label: 'B3',
      frequencyHz: 246.9,
    });
    expect(parseNoteInput('B#2')).toEqual({
      name: 'C',
      octave: 3,
      label: 'C3',
      frequencyHz: 130.8,
    });
    expect(parseNoteInput('E#3')).toEqual({
      name: 'F',
      octave: 3,
      label: 'F3',
      frequencyHz: 174.6,
    });

    // Out-of-range explicit octaves return null
    expect(parseNoteInput('C#0')).toBeNull();
    expect(parseNoteInput('C#6')).toBeNull();
    expect(parseNoteInput('A#0')).toBeNull();
    expect(parseNoteInput('D#5')).toBeNull();

    // Unrecognized strings return null
    expect(parseNoteInput('')).toBeNull();
    expect(parseNoteInput('   ')).toBeNull();
    expect(parseNoteInput('H3')).toBeNull();
    expect(parseNoteInput('C##3')).toBeNull();
    expect(parseNoteInput('120')).toBeNull();
    expect(parseNoteInput('C3.5')).toBeNull();
  });
});

describe('biquad & cascaded bandpass filter', () => {
  it('computes default and target-focused ranges with guaranteed minimum bandwidth', () => {
    expect(
      computeBandpassRange({ targetHz: 100, targetFilterEnabled: false }),
    ).toEqual({ lowHz: 30, highHz: 600 });

    expect(
      computeBandpassRange({
        targetHz: 100,
        targetFilterEnabled: true,
        targetFilterSpanPct: 40,
      }),
    ).toEqual({ lowHz: 60, highHz: 140 });

    // Near lower clamp, ensure at least 25 Hz span
    const narrowLow = computeBandpassRange({
      targetHz: 32,
      targetFilterEnabled: true,
      targetFilterSpanPct: 15,
    });
    expect(narrowLow.lowHz).toBeGreaterThanOrEqual(30);
    expect(narrowLow.highHz - narrowLow.lowHz).toBeGreaterThanOrEqual(25);
  });

  it('passes target fundamental while attenuating out-of-band frequencies', () => {
    const filter = new CascadedBandpassFilter(SAMPLE_RATE, 70, 130);
    const inBand = filter.processBlock(generateSine(100, 8192, SAMPLE_RATE, 0.5));
    filter.reset();
    const outBand = filter.processBlock(generateSine(800, 8192, SAMPLE_RATE, 0.5));

    const rms = (buf: Float32Array) => {
      let sum = 0;
      // Measure steady-state second half
      for (let i = 4096; i < buf.length; i++) {
        sum += buf[i] * buf[i];
      }
      return Math.sqrt(sum / 4096);
    };

    expect(rms(inBand)).toBeGreaterThan(0.25);
    expect(rms(outBand)).toBeLessThan(0.01);
  });

  it('produces strictly finite outputs without NaN divergence at ultra-low sampleRate = 15', () => {
    const lp = BiquadFilter.createLowpass(15, 600);
    const hp = BiquadFilter.createHighpass(15, 30);
    const bp = new CascadedBandpassFilter(15, 30, 600);

    const input = new Float32Array(256);
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin((2 * Math.PI * 2 * i) / 15) + (i % 2 === 0 ? 0.25 : -0.25);
    }

    const lpOut = lp.processBlock(input);
    const hpOut = hp.processBlock(input);
    const bpOut = bp.processBlock(input);

    for (let i = 0; i < input.length; i++) {
      expect(Number.isFinite(lpOut[i])).toBe(true);
      expect(Number.isFinite(hpOut[i])).toBe(true);
      expect(Number.isFinite(bpOut[i])).toBe(true);
    }
  });
});

describe('detectDrumPitch (YIN)', () => {
  it.each([60, 100, 150, 220, 340])(
    'measures pure %d Hz sine within <= 0.5 Hz',
    (freqHz) => {
      const sine = generateSine(freqHz, 4096, SAMPLE_RATE, 0.6);
      const result = detectDrumPitch(sine, SAMPLE_RATE);

      expect(result).not.toBeNull();
      expect(Math.abs(result!.frequencyHz - freqHz)).toBeLessThanOrEqual(0.5);
      expect(result!.confidence).toBeGreaterThan(0.95);
    },
  );

  it('preserves 60 Hz fundamental without octave jump under strong 2x / 2.14x overtone and promotes true fundamental over 50 Hz beat subharmonic', () => {
    const n = 6720; // 140ms analysis window at 48 kHz

    // 1. Strong 2nd harmonic (60 Hz amp 1.0 + 120 Hz amp 2.2) simulating smartphone mic low-end rolloff
    const strongHarmonic2 = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      strongHarmonic2[i] =
        1.0 * Math.sin(2 * Math.PI * 60 * t) + 2.2 * Math.sin(2 * Math.PI * 120 * t);
    }
    const resHarmonic2 = detectDrumPitch(strongHarmonic2, SAMPLE_RATE);
    expect(resHarmonic2).not.toBeNull();
    expect(Math.abs(resHarmonic2!.frequencyHz - 60)).toBeLessThanOrEqual(1.0);
    expect(resHarmonic2!.confidence).toBeGreaterThanOrEqual(0.8);

    // 2. Strong 2.14x circular-membrane overtone (60 Hz amp 1.0 + 128.4 Hz amp 2.2 with realistic drum decay)
    const strongInharmonic = synthesizeDrumHit({
      fundamentalHz: 60,
      sampleRate: SAMPLE_RATE,
      durationSec: 0.16,
      amplitude: 0.4,
      decaySec: 0.18,
      overtone1Ratio: 0.35,
      overtone2Ratio: 2.2,
      clickAmplitude: 0,
    }).subarray(Math.round(0.02 * SAMPLE_RATE));
    const resInharmonic = detectDrumPitch(strongInharmonic, SAMPLE_RATE);
    expect(resInharmonic).not.toBeNull();
    expect(Math.abs(resInharmonic!.frequencyHz - 60)).toBeLessThanOrEqual(1.5);
    expect(resInharmonic!.confidence).toBeGreaterThanOrEqual(0.8);

    // 3. Phantom 50 Hz beat subharmonic (100 Hz fundamental + 150 Hz 1.5x overtone creates 50 Hz beat period)
    const phantomBeat = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SAMPLE_RATE;
      phantomBeat[i] =
        1.0 * Math.sin(2 * Math.PI * 100 * t) + 0.45 * Math.sin(2 * Math.PI * 150 * t);
    }
    const resPhantom = detectDrumPitch(phantomBeat, SAMPLE_RATE);
    expect(resPhantom).not.toBeNull();
    expect(Math.abs(resPhantom!.frequencyHz - 100)).toBeLessThanOrEqual(1.0);
  });
});

describe('DrumHitAnalyzer', () => {
  it('accurately tracks decaying drum hits with inharmonic overtones and attack click', () => {
    for (const targetHz of [60, 110, 200]) {
      const analyzer = new DrumHitAnalyzer({
        sampleRate: SAMPLE_RATE,
        targetHz,
        gateThresholdDb: -36,
        targetFilterEnabled: false,
        targetFilterSpanPct: 40,
      });

      const preRoll = new Float32Array(Math.round(0.1 * SAMPLE_RATE));
      const hitSignal = synthesizeDrumHit({ fundamentalHz: targetHz, amplitude: 0.45 });
      const combined = new Float32Array(preRoll.length + hitSignal.length);
      combined.set(preRoll, 0);
      combined.set(hitSignal, preRoll.length);

      const { hits } = feedSignalInFrames(analyzer, combined);

      expect(hits).toHaveLength(1);
      expect(hits[0].status).toBe('valid');
      expect(hits[0].measuredHz).not.toBeNull();
      expect(Math.abs(hits[0].measuredHz! - targetHz)).toBeLessThanOrEqual(0.5);
    }
  });

  it('produces zero false triggers on continuous broadband ambient noise', () => {
    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 100,
      gateThresholdDb: -36,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    // Moderate continuous broadband noise for 2.5 seconds
    const noiseModerate = generateNoise(Math.round(2.5 * SAMPLE_RATE), 0.04, 101);
    const moderateResult = feedSignalInFrames(analyzer, noiseModerate);
    expect(moderateResult.hits).toHaveLength(0);

    // Even louder continuous broadband noise exceeding gate level should be blocked by transient ratio
    const loudAnalyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 100,
      gateThresholdDb: -36,
      targetFilterEnabled: false,
      targetFilterSpanPct: 40,
    });
    const noiseLoud = generateNoise(Math.round(2.5 * SAMPLE_RATE), 0.15, 202);
    const loudResult = feedSignalInFrames(loudAnalyzer, noiseLoud);
    expect(loudResult.hits).toHaveLength(0);
  });

  it('calibrates ambient noise, captures drum hits in noise with target filter, and evaluates low/in-tune/high', () => {
    const targetHz = 100;
    const toleranceHz = 1.0;

    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz,
      gateThresholdDb: -48,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    // Step 1: 1.5s noise calibration on ambient room noise
    const calibrationNoise = generateNoise(Math.round(1.6 * SAMPLE_RATE), 0.08, 303);
    analyzer.startCalibration(1500);
    const calRun = feedSignalInFrames(analyzer, calibrationNoise);

    expect(calRun.calibrationResults).toHaveLength(1);
    expect(calRun.hits).toHaveLength(0);
    expect(calRun.calibrationResults[0].recommendedGateThresholdDb).toBeGreaterThan(
      calRun.calibrationResults[0].noiseFloorDb,
    );

    // Step 2: Mix three sequential drum hits (low 96 Hz, in-tune 100.3 Hz, high 104.5 Hz) into continuous broadband noise
    const testCases: Array<{ hz: number; expectedStatus: 'low' | 'in-tune' | 'high' }> = [
      { hz: 96.0, expectedStatus: 'low' },
      { hz: 100.3, expectedStatus: 'in-tune' },
      { hz: 104.5, expectedStatus: 'high' },
    ];

    const totalSec = 2.4;
    const mixed = generateNoise(Math.round(totalSec * SAMPLE_RATE), 0.08, 404);
    const hitOffsetsSec = [0.25, 1.0, 1.75];

    testCases.forEach((tc, idx) => {
      const drum = synthesizeDrumHit({
        fundamentalHz: tc.hz,
        amplitude: 0.45,
        seed: 500 + idx,
      });
      const startSample = Math.round(hitOffsetsSec[idx] * SAMPLE_RATE);
      for (let i = 0; i < drum.length && startSample + i < mixed.length; i++) {
        mixed[startSample + i] += drum[i];
      }
    });

    const run = feedSignalInFrames(analyzer, mixed);
    expect(run.hits).toHaveLength(3);

    testCases.forEach((tc, idx) => {
      const hit = run.hits[idx];
      expect(hit.status).toBe('valid');
      expect(hit.measuredHz).not.toBeNull();
      expect(Math.abs(hit.measuredHz! - tc.hz)).toBeLessThanOrEqual(0.5);

      const evaluation = evaluateTuning(hit.measuredHz!, targetHz, toleranceHz);
      expect(evaluation.status).toBe(tc.expectedStatus);
    });
  });

  it('flags sustained resonance clipping and rejects random broadband noise spikes as low-confidence', () => {
    // Sustained resonance clipping test (saturates >= 0.5% of the 140ms capturing window)
    const clipAnalyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 120,
      gateThresholdDb: -36,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    const preRoll = new Float32Array(Math.round(0.1 * SAMPLE_RATE));
    const clippedHit = synthesizeDrumHit({
      fundamentalHz: 120,
      amplitude: 1.0,
      decaySec: 0.28,
    });
    for (let i = 0; i < clippedHit.length; i++) {
      clippedHit[i] = Math.max(-1, Math.min(1, clippedHit[i] * 2.2));
    }
    const clipBuffer = new Float32Array(preRoll.length + clippedHit.length);
    clipBuffer.set(preRoll, 0);
    clipBuffer.set(clippedHit, preRoll.length);

    const clipRun = feedSignalInFrames(clipAnalyzer, clipBuffer);
    expect(clipRun.hits).toHaveLength(1);
    expect(clipRun.hits[0].status).toBe('clipped');
    expect(clipRun.hits[0].measuredHz).toBeNull();
    expect(clipRun.hits[0].peak).toBeGreaterThanOrEqual(0.985);

    // Random noise spike test (broadband unpitched burst, not a drum tone)
    const spikeAnalyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 150,
      gateThresholdDb: -36,
      targetFilterEnabled: false,
      targetFilterSpanPct: 40,
    });

    const spikeBuffer = new Float32Array(Math.round(0.5 * SAMPLE_RATE));
    const spikeStart = Math.round(0.1 * SAMPLE_RATE);
    const spikeBurst = generateNoise(Math.round(0.15 * SAMPLE_RATE), 0.35, 999);
    spikeBuffer.set(spikeBurst, spikeStart);

    const spikeRun = feedSignalInFrames(spikeAnalyzer, spikeBuffer);
    expect(spikeRun.hits).toHaveLength(1);
    expect(spikeRun.hits[0].status).toBe('low-confidence');
  });

  it('does not falsely flag clipping when only the initial 5ms stick attack clips to 1.0', () => {
    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 135,
      gateThresholdDb: -36,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    const preRoll = new Float32Array(Math.round(0.1 * SAMPLE_RATE));
    const hit = synthesizeDrumHit({
      fundamentalHz: 135,
      amplitude: 0.42,
      clickAmplitude: 0.15,
    });
    // Saturate ONLY the initial 5ms stick attack to ±1.0 while the resonance body stays clean
    const attackClipSamples = Math.round(0.005 * SAMPLE_RATE);
    for (let i = 0; i < attackClipSamples; i++) {
      hit[i] = i % 2 === 0 ? 1.0 : -1.0;
    }

    const combined = new Float32Array(preRoll.length + hit.length);
    combined.set(preRoll, 0);
    combined.set(hit, preRoll.length);

    const { hits } = feedSignalInFrames(analyzer, combined);
    expect(hits).toHaveLength(1);
    expect(hits[0].status).toBe('valid');
    expect(hits[0].measuredHz).not.toBeNull();
    expect(Math.abs(hits[0].measuredHz! - 135)).toBeLessThanOrEqual(0.8);
    expect(hits[0].peak).toBeLessThan(0.985);
  });

  it('calibrates with P95 on intermittent speech bursts and blocks conversational false triggers', () => {
    const targetHz = 150;
    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz,
      gateThresholdDb: -48,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    // 2.1s of intermittent speech syllables (85~240 Hz varying pitch + formants) with silent pauses
    const calSpeech = synthesizeIntermittentSpeech(2.1, 0.09, 701);

    // Measure what overall average filtered RMS would have been over the 2.0s calibration window
    const band = computeBandpassRange({
      targetHz,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });
    const refFilter = new CascadedBandpassFilter(SAMPLE_RATE, band.lowHz, band.highHz);
    const calSamples = Math.round(2.0 * SAMPLE_RATE);
    const filteredCal = refFilter.processBlock(calSpeech.subarray(0, calSamples));
    let sumSq = 0;
    for (let i = 0; i < filteredCal.length; i++) {
      sumSq += filteredCal[i] * filteredCal[i];
    }
    const avgFilteredDb = linearToDb(Math.sqrt(sumSq / filteredCal.length));

    // Default calibration duration (2000ms)
    analyzer.startCalibration();
    const calRun = feedSignalInFrames(analyzer, calSpeech);

    expect(calRun.calibrationResults).toHaveLength(1);
    expect(calRun.hits).toHaveLength(0);

    const cal = calRun.calibrationResults[0];
    // P95 noise floor must sit meaningfully above the pause-diluted average RMS
    expect(cal.noiseFloorDb).toBeGreaterThan(avgFilteredDb + 2.5);
    expect(cal.recommendedGateThresholdDb).toBeGreaterThan(Math.round(avgFilteredDb + 10));

    // Subsequent intermittent speech bursts must produce zero valid drum hits
    const followUpSpeech = synthesizeIntermittentSpeech(2.5, 0.09, 702);
    const speechRun = feedSignalInFrames(analyzer, followUpSpeech, 4000);
    const validSpeechHits = speechRun.hits.filter((h) => h.status === 'valid');
    expect(validSpeechHits).toHaveLength(0);
  });

  it('rejects band (bass + guitar chords) + speech background and accurately measures close-mic drum hits', () => {
    const targetHz = 120;
    const toleranceHz = 1.0;

    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz,
      gateThresholdDb: -48,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    // Step 1: 2s P95 calibration on rehearsal room band (bass + guitar chords) + speech
    const calBackground = synthesizeBandAndSpeechBackground(2.1, 801);
    analyzer.startCalibration(2000);
    const calRun = feedSignalInFrames(analyzer, calBackground);
    expect(calRun.calibrationResults).toHaveLength(1);
    expect(calRun.hits).toHaveLength(0);

    // Step 2: Background only (bass + guitar chords + speech) must trigger zero valid hits
    const backgroundOnly = synthesizeBandAndSpeechBackground(2.5, 802);
    const bgRun = feedSignalInFrames(analyzer, backgroundOnly, 4000);
    expect(bgRun.hits.filter((h) => h.status === 'valid')).toHaveLength(0);

    // Step 3: Close-mic drum hits (low, in-tune, high) layered over the same band + speech background
    const testCases: Array<{ hz: number; expectedStatus: 'low' | 'in-tune' | 'high' }> = [
      { hz: 115.5, expectedStatus: 'low' },
      { hz: 120.2, expectedStatus: 'in-tune' },
      { hz: 124.8, expectedStatus: 'high' },
    ];

    const mixed = synthesizeBandAndSpeechBackground(2.6, 803);
    const hitOffsetsSec = [0.3, 1.1, 1.9];

    testCases.forEach((tc, idx) => {
      const drum = synthesizeDrumHit({
        fundamentalHz: tc.hz,
        amplitude: 0.45,
        seed: 850 + idx,
      });
      const startSample = Math.round(hitOffsetsSec[idx] * SAMPLE_RATE);
      for (let i = 0; i < drum.length && startSample + i < mixed.length; i++) {
        mixed[startSample + i] += drum[i];
      }
    });

    const mixedRun = feedSignalInFrames(analyzer, mixed, 8000);
    expect(mixedRun.hits.map((h) => h.status)).toEqual(['valid', 'valid', 'valid']);
    const validHits = mixedRun.hits;

    testCases.forEach((tc, idx) => {
      const hit = validHits[idx];
      expect(hit.measuredHz).not.toBeNull();
      expect(Math.abs(hit.measuredHz! - tc.hz)).toBeLessThanOrEqual(0.5);

      const evaluation = evaluateTuning(hit.measuredHz!, targetHz, toleranceHz);
      expect(evaluation.status).toBe(tc.expectedStatus);
    });
  });

  it('rejects close-mic speech intonation glides exceeding the gate as low-confidence via pitch stability', () => {
    const glideCases: Array<{ startHz: number; endHz: number; seed: number }> = [
      { startHz: 115, endHz: 185, seed: 901 },
      { startHz: 185, endHz: 115, seed: 902 },
    ];

    for (const glide of glideCases) {
      const analyzer = new DrumHitAnalyzer({
        sampleRate: SAMPLE_RATE,
        targetHz: 150,
        gateThresholdDb: -36,
        targetFilterEnabled: true,
        targetFilterSpanPct: 40,
      });

      const buffer = new Float32Array(Math.round(0.6 * SAMPLE_RATE));
      const syllable = synthesizeSpeechSyllable({
        startHz: glide.startHz,
        endHz: glide.endHz,
        durationSec: 0.14,
        amplitude: 0.35,
        abruptOnset: true,
        seed: glide.seed,
      });
      buffer.set(syllable, Math.round(0.12 * SAMPLE_RATE));

      const run = feedSignalInFrames(analyzer, buffer);
      expect(run.hits).toHaveLength(1);
      expect(run.hits[0].status).toBe('low-confidence');
      expect(run.hits.filter((h) => h.status === 'valid')).toHaveLength(0);
    }
  });

  it('accurately measures 30.0 Hz lower-bound drum hits at 48 kHz with target filter both ON and OFF', () => {
    for (const targetFilterEnabled of [false, true]) {
      const analyzer = new DrumHitAnalyzer({
        sampleRate: SAMPLE_RATE,
        targetHz: 30,
        gateThresholdDb: -36,
        targetFilterEnabled,
        targetFilterSpanPct: 40,
      });

      const preRoll = new Float32Array(Math.round(0.1 * SAMPLE_RATE));
      const hitSignal = synthesizeDrumHit({
        fundamentalHz: 30.0,
        sampleRate: SAMPLE_RATE,
        durationSec: 0.45,
        decaySec: 0.25,
        amplitude: 0.5,
      });
      const combined = new Float32Array(preRoll.length + hitSignal.length);
      combined.set(preRoll, 0);
      combined.set(hitSignal, preRoll.length);

      const { hits } = feedSignalInFrames(analyzer, combined, 1000, SAMPLE_RATE);

      expect(hits).toHaveLength(1);
      expect(hits[0].status).toBe('valid');
      expect(hits[0].measuredHz).not.toBeNull();
      expect(Math.abs(hits[0].measuredHz! - 30.0)).toBeLessThanOrEqual(0.5);
    }
  });

  it('accurately measures 60.0 Hz kick drum hits at high sample rate (96 kHz)', () => {
    const highSampleRate = 96000;
    const analyzer = new DrumHitAnalyzer({
      sampleRate: highSampleRate,
      targetHz: 60,
      gateThresholdDb: -36,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    const preRoll = new Float32Array(Math.round(0.1 * highSampleRate));
    const hitSignal = synthesizeDrumHit({
      fundamentalHz: 60.0,
      sampleRate: highSampleRate,
      durationSec: 0.4,
      decaySec: 0.22,
      amplitude: 0.5,
    });
    const combined = new Float32Array(preRoll.length + hitSignal.length);
    combined.set(preRoll, 0);
    combined.set(hitSignal, preRoll.length);

    const { hits } = feedSignalInFrames(analyzer, combined, 1000, highSampleRate);

    expect(hits).toHaveLength(1);
    expect(hits[0].status).toBe('valid');
    expect(hits[0].measuredHz).not.toBeNull();
    expect(Math.abs(hits[0].measuredHz! - 60.0)).toBeLessThanOrEqual(0.5);
  });

  it('preserves calibrated noiseFloorDb and in-progress calibration when clearCapture() is called', () => {
    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 120,
      gateThresholdDb: -48,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });

    // 1. Start calibration and call clearCapture() halfway through — calibration must continue and complete
    analyzer.startCalibration(2000);
    const firstHalfNoise = generateNoise(Math.round(1.0 * SAMPLE_RATE), 0.12, 1101);
    const firstHalf = feedSignalInFrames(analyzer, firstHalfNoise, 1000);
    expect(firstHalf.calibrationResults).toHaveLength(0);

    analyzer.clearCapture();

    const probeMid = analyzer.processFrame(new Float32Array(0), 2000);
    expect(probeMid.isCalibrating).toBe(true);
    expect(probeMid.calibrationProgress).toBeGreaterThan(0.4);
    expect(probeMid.calibrationProgress).toBeLessThan(0.7);

    const secondHalfNoise = generateNoise(Math.round(1.1 * SAMPLE_RATE), 0.12, 1102);
    const secondHalf = feedSignalInFrames(analyzer, secondHalfNoise, 2000);
    expect(secondHalf.calibrationResults).toHaveLength(1);

    const calibratedNoiseDb = secondHalf.calibrationResults[0].noiseFloorDb;
    const calibratedGateDb = secondHalf.calibrationResults[0].recommendedGateThresholdDb;
    expect(calibratedNoiseDb).toBeGreaterThan(-45);

    // 2. Call clearCapture() after calibration completes — noise floor & gate must be preserved
    const beforeClear = analyzer.processFrame(new Float32Array(0), 3150);
    analyzer.clearCapture();
    const afterClear = analyzer.processFrame(new Float32Array(0), 3200);
    expect(afterClear.isCalibrating).toBe(false);
    expect(afterClear.noiseFloorDb).toBeCloseTo(beforeClear.noiseFloorDb, 5);
    expect(afterClear.noiseFloorDb).toBeGreaterThan(-46);
    expect(afterClear.gateThresholdDb).toBe(calibratedGateDb);
  });
});

function synthesizeSnareWithWires(options: {
  fundamentalHz: number;
  amplitude?: number;
  wireAmplitude?: number;
  seed?: number;
}): Float32Array {
  const body = synthesizeDrumHit({
    fundamentalHz: options.fundamentalHz,
    amplitude: options.amplitude ?? 0.45,
    decaySec: 0.14,
    durationSec: 0.3,
    seed: options.seed ?? 3001,
  });
  const wireFilter = new CascadedBandpassFilter(SAMPLE_RATE, 2200, 6800);
  const rawNoise = generateNoise(body.length, options.wireAmplitude ?? 0.35, (options.seed ?? 3001) + 7);
  const wireNoise = wireFilter.processBlock(rawNoise);

  const out = new Float32Array(body.length);
  for (let i = 0; i < body.length; i++) {
    const t = i / SAMPLE_RATE;
    const wireEnv = Math.exp(-t / 0.11);
    out[i] = body[i] + wireNoise[i] * wireEnv;
  }
  return out;
}

function synthesizeCymbalHit(options: {
  kind: 'hihat' | 'ride' | 'crash';
  amplitude?: number;
  seed?: number;
}): Float32Array {
  const seed = options.seed ?? 4001;
  const spec =
    options.kind === 'hihat'
      ? {
          durationSec: 0.14,
          decaySec: 0.04,
          lowHz: 5500,
          highHz: 14000,
          partials: [3410, 5120, 7480, 9830],
          lowShimmerAmp: 0,
        }
      : options.kind === 'ride'
        ? {
            durationSec: 0.35,
            decaySec: 0.14,
            lowHz: 3500,
            highHz: 13500,
            partials: [2450, 3890, 5710, 8240],
            lowShimmerAmp: 0.02,
          }
        : {
            durationSec: 0.5,
            decaySec: 0.22,
            lowHz: 1800,
            highHz: 14000,
            partials: [1920, 3140, 4870, 7120, 9650],
            lowShimmerAmp: 0.05,
          };

  const amplitude = options.amplitude ?? 0.45;
  const totalSamples = Math.round(spec.durationSec * SAMPLE_RATE);
  const rawNoise = generateNoise(totalSamples, amplitude, seed);
  const filter = new CascadedBandpassFilter(SAMPLE_RATE, spec.lowHz, spec.highHz);
  const metalNoise = filter.processBlock(rawNoise);

  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / spec.decaySec);
    let partialsSum = 0;
    for (let p = 0; p < spec.partials.length; p++) {
      partialsSum += Math.sin(2 * Math.PI * spec.partials[p] * t);
    }
    const partials = (amplitude * 0.22 * partialsSum) / spec.partials.length;
    const lowShimmer =
      spec.lowShimmerAmp > 0
        ? amplitude *
          spec.lowShimmerAmp *
          Math.sin(2 * Math.PI * 310 * t) *
          Math.exp(-t / (spec.decaySec * 0.6))
        : 0;
    out[i] = (metalNoise[i] * 1.4 + partials) * env + lowShimmer;
  }
  return out;
}

describe('analyzeDrumAudio', () => {
  it('detects and clusters kick (60 Hz), tom (120 Hz), and snare (200 Hz + wires) accurately', () => {
    const totalSec = 5.2;
    const track = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const events: Array<{ timeSec: number; signal: Float32Array }> = [
      { timeSec: 0.3, signal: synthesizeDrumHit({ fundamentalHz: 60, amplitude: 0.55, decaySec: 0.2, seed: 11 }) },
      { timeSec: 0.9, signal: synthesizeSnareWithWires({ fundamentalHz: 200, seed: 21 }) },
      { timeSec: 1.5, signal: synthesizeDrumHit({ fundamentalHz: 120, amplitude: 0.5, decaySec: 0.18, seed: 31 }) },
      { timeSec: 2.1, signal: synthesizeDrumHit({ fundamentalHz: 60.2, amplitude: 0.55, decaySec: 0.2, seed: 12 }) },
      { timeSec: 2.7, signal: synthesizeSnareWithWires({ fundamentalHz: 199.5, seed: 22 }) },
      { timeSec: 3.3, signal: synthesizeDrumHit({ fundamentalHz: 120.4, amplitude: 0.5, decaySec: 0.18, seed: 32 }) },
      { timeSec: 3.9, signal: synthesizeDrumHit({ fundamentalHz: 59.8, amplitude: 0.55, decaySec: 0.2, seed: 13 }) },
      { timeSec: 4.5, signal: synthesizeSnareWithWires({ fundamentalHz: 200.5, seed: 23 }) },
    ];

    for (const ev of events) {
      const start = Math.round(ev.timeSec * SAMPLE_RATE);
      for (let i = 0; i < ev.signal.length && start + i < track.length; i++) {
        track[start + i] += ev.signal[i];
      }
    }

    const result = analyzeDrumAudio(track, SAMPLE_RATE);

    expect(result.hasStrongAccompaniment).toBe(false);
    expect(result.accompanimentNotice).toBeNull();
    expect(result.totalOnsets).toBe(8);
    expect(result.validHitCount).toBe(8);
    expect(result.candidates).toHaveLength(3);

    const kick = result.candidates.find((c) => c.drumType === 'kick');
    const tom = result.candidates.find((c) => c.drumType === 'tom');
    const snare = result.candidates.find((c) => c.drumType === 'snare');

    expect(kick).toBeDefined();
    expect(tom).toBeDefined();
    expect(snare).toBeDefined();

    expect(Math.abs(kick!.estimatedHz - 60)).toBeLessThanOrEqual(1.0);
    expect(kick!.hitCount).toBe(3);

    expect(Math.abs(tom!.estimatedHz - 120)).toBeLessThanOrEqual(1.0);
    expect(tom!.hitCount).toBe(2);

    expect(Math.abs(snare!.estimatedHz - 200)).toBeLessThanOrEqual(1.5);
    expect(snare!.hitCount).toBe(3);
    expect(snare!.suggestedBatterHz).toBeGreaterThanOrEqual(240);
    expect(snare!.suggestedResoHz).toBeGreaterThan(snare!.suggestedBatterHz!);
  });

  it('flags hasStrongAccompaniment with honest notice when continuous band accompaniment is present', () => {
    const totalSec = 4.0;
    const accompaniment = synthesizeBandAndSpeechBackground(totalSec, 999);
    const mixed = new Float32Array(accompaniment.length);
    for (let i = 0; i < accompaniment.length; i++) {
      mixed[i] = accompaniment[i] * 2.2;
    }

    const hits: Array<{ timeSec: number; signal: Float32Array }> = [
      { timeSec: 0.4, signal: synthesizeDrumHit({ fundamentalHz: 60, amplitude: 0.6, seed: 41 }) },
      { timeSec: 1.3, signal: synthesizeSnareWithWires({ fundamentalHz: 200, amplitude: 0.55, seed: 42 }) },
      { timeSec: 2.2, signal: synthesizeDrumHit({ fundamentalHz: 60, amplitude: 0.6, seed: 43 }) },
      { timeSec: 3.1, signal: synthesizeSnareWithWires({ fundamentalHz: 200, amplitude: 0.55, seed: 44 }) },
    ];

    for (const h of hits) {
      const start = Math.round(h.timeSec * SAMPLE_RATE);
      for (let i = 0; i < h.signal.length && start + i < mixed.length; i++) {
        mixed[start + i] += h.signal[i];
      }
    }

    const result = analyzeDrumAudio(mixed, SAMPLE_RATE);

    expect(result.hasStrongAccompaniment).toBe(true);
    expect(result.accompanimentNotice).toContain('반주 또는 배경 소음이 강해');
    expect(result.validHitCount).toBeGreaterThanOrEqual(2);
    expect(result.candidates.length).toBeGreaterThanOrEqual(1);
  });

  it('rejects solo cymbal sequences (hi-hat, ride, crash) with zero snare false positives', () => {
    const totalSec = 4.6;
    const track = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const cymbalEvents: Array<{ timeSec: number; signal: Float32Array }> = [
      { timeSec: 0.25, signal: synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.48, seed: 5001 }) },
      { timeSec: 0.65, signal: synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.52, seed: 5002 }) },
      { timeSec: 1.15, signal: synthesizeCymbalHit({ kind: 'ride', amplitude: 0.5, seed: 5003 }) },
      { timeSec: 1.75, signal: synthesizeCymbalHit({ kind: 'crash', amplitude: 0.55, seed: 5004 }) },
      { timeSec: 2.55, signal: synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.45, seed: 5005 }) },
      { timeSec: 3.05, signal: synthesizeCymbalHit({ kind: 'ride', amplitude: 0.52, seed: 5006 }) },
      { timeSec: 3.7, signal: synthesizeCymbalHit({ kind: 'crash', amplitude: 0.58, seed: 5007 }) },
    ];

    for (const ev of cymbalEvents) {
      const start = Math.round(ev.timeSec * SAMPLE_RATE);
      for (let i = 0; i < ev.signal.length && start + i < track.length; i++) {
        track[start + i] += ev.signal[i];
      }
    }

    const result = analyzeDrumAudio(track, SAMPLE_RATE);
    const snareCandidates = result.candidates.filter((c) => c.drumType === 'snare');
    expect(snareCandidates).toHaveLength(0);
    expect(result.candidates).toHaveLength(0);
  });

  it('clusters realistic drum groove (dynamic kick, snare+cymbals, solo hi-hats, rack tom) into 1 kick, 1 snare, 1 tom', () => {
    const totalSec = 5.4;
    const track = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const mixAt = (timeSec: number, signal: Float32Array) => {
      const start = Math.round(timeSec * SAMPLE_RATE);
      for (let i = 0; i < signal.length && start + i < track.length; i++) {
        track[start + i] += signal[i];
      }
    };

    // 4 kicks with realistic dynamic pitch drift (57.5~62.5 Hz)
    mixAt(0.25, synthesizeDrumHit({ fundamentalHz: 57.5, amplitude: 0.52, decaySec: 0.2, seed: 6001 }));
    mixAt(0.25, synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.22, seed: 6101 }));

    mixAt(1.25, synthesizeDrumHit({ fundamentalHz: 62.5, amplitude: 0.62, decaySec: 0.2, seed: 6002 }));

    mixAt(2.25, synthesizeDrumHit({ fundamentalHz: 60.0, amplitude: 0.56, decaySec: 0.2, seed: 6003 }));
    mixAt(2.25, synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.22, seed: 6102 }));

    mixAt(3.25, synthesizeDrumHit({ fundamentalHz: 59.2, amplitude: 0.58, decaySec: 0.2, seed: 6004 }));

    // 4 snares (194~206 Hz + wires), with hi-hat / crash mixed into some hits
    mixAt(0.75, synthesizeSnareWithWires({ fundamentalHz: 194.0, amplitude: 0.48, wireAmplitude: 0.34, seed: 6011 }));
    mixAt(0.75, synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.22, seed: 6111 }));

    mixAt(1.75, synthesizeSnareWithWires({ fundamentalHz: 206.0, amplitude: 0.52, wireAmplitude: 0.36, seed: 6012 }));
    mixAt(1.75, synthesizeCymbalHit({ kind: 'crash', amplitude: 0.22, seed: 6112 }));

    mixAt(2.75, synthesizeSnareWithWires({ fundamentalHz: 198.5, amplitude: 0.48, wireAmplitude: 0.34, seed: 6013 }));
    mixAt(2.75, synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.22, seed: 6113 }));

    mixAt(3.75, synthesizeSnareWithWires({ fundamentalHz: 201.5, amplitude: 0.5, wireAmplitude: 0.35, seed: 6014 }));

    // 6 standalone hi-hats interspersed in the groove
    const soloHihatTimes = [0.5, 1.0, 1.5, 2.5, 3.0, 3.5];
    soloHihatTimes.forEach((timeSec, idx) => {
      mixAt(timeSec, synthesizeCymbalHit({ kind: 'hihat', amplitude: 0.36, seed: 6200 + idx }));
    });

    // 2 rack tom hits (~125 Hz)
    mixAt(4.3, synthesizeDrumHit({ fundamentalHz: 125.0, amplitude: 0.52, decaySec: 0.18, seed: 6021 }));
    mixAt(4.85, synthesizeDrumHit({ fundamentalHz: 125.6, amplitude: 0.5, decaySec: 0.18, seed: 6022 }));

    const result = analyzeDrumAudio(track, SAMPLE_RATE);

    const kicks = result.candidates.filter((c) => c.drumType === 'kick');
    const snares = result.candidates.filter((c) => c.drumType === 'snare');
    const toms = result.candidates.filter((c) => c.drumType === 'tom');

    expect(kicks).toHaveLength(1);
    expect(snares).toHaveLength(1);
    expect(toms).toHaveLength(1);
    expect(result.candidates).toHaveLength(3);

    expect(Math.abs(kicks[0].estimatedHz - 60)).toBeLessThanOrEqual(3.0);
    expect(kicks[0].hitCount).toBe(4);

    expect(Math.abs(snares[0].estimatedHz - 200)).toBeLessThanOrEqual(5.0);
    expect(snares[0].hitCount).toBe(4);

    expect(Math.abs(toms[0].estimatedHz - 125)).toBeLessThanOrEqual(2.0);
    expect(toms[0].hitCount).toBe(2);
  });

  it('detects simultaneous kick (60 Hz) + crash cymbal strikes as 1 kick (4 hits) with zero snare false positives', () => {
    const totalSec = 4.6;
    const track = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const mixAt = (timeSec: number, signal: Float32Array) => {
      const start = Math.round(timeSec * SAMPLE_RATE);
      for (let i = 0; i < signal.length && start + i < track.length; i++) {
        track[start + i] += signal[i];
      }
    };

    const hitTimes = [0.3, 1.3, 2.3, 3.3];
    hitTimes.forEach((timeSec, idx) => {
      mixAt(
        timeSec,
        synthesizeDrumHit({
          fundamentalHz: 60,
          amplitude: 0.55,
          decaySec: 0.18,
          seed: 7001 + idx,
        }),
      );
      mixAt(
        timeSec,
        synthesizeCymbalHit({
          kind: 'crash',
          amplitude: 0.52,
          seed: 7101 + idx,
        }),
      );
    });

    const result = analyzeDrumAudio(track, SAMPLE_RATE);
    const kicks = result.candidates.filter((c) => c.drumType === 'kick');
    const snares = result.candidates.filter((c) => c.drumType === 'snare');

    expect(kicks).toHaveLength(1);
    expect(Math.abs(kicks[0].estimatedHz - 60)).toBeLessThanOrEqual(2.0);
    expect(kicks[0].hitCount).toBe(4);
    expect(snares).toHaveLength(0);
    expect(result.candidates).toHaveLength(1);
  });

  it('detects simultaneous kick (60 Hz) + snare (200 Hz + wires) strikes as both 1 kick and 1 snare', () => {
    const totalSec = 3.6;
    const track = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const mixAt = (timeSec: number, signal: Float32Array) => {
      const start = Math.round(timeSec * SAMPLE_RATE);
      for (let i = 0; i < signal.length && start + i < track.length; i++) {
        track[start + i] += signal[i];
      }
    };

    const hitTimes = [0.35, 1.35, 2.35];
    hitTimes.forEach((timeSec, idx) => {
      mixAt(
        timeSec,
        synthesizeDrumHit({
          fundamentalHz: 60,
          amplitude: 0.55,
          decaySec: 0.2,
          seed: 7201 + idx,
        }),
      );
      mixAt(
        timeSec,
        synthesizeSnareWithWires({
          fundamentalHz: 200,
          amplitude: 0.48,
          wireAmplitude: 0.35,
          seed: 7301 + idx,
        }),
      );
    });

    const result = analyzeDrumAudio(track, SAMPLE_RATE);
    const kicks = result.candidates.filter((c) => c.drumType === 'kick');
    const snares = result.candidates.filter((c) => c.drumType === 'snare');

    expect(result.totalOnsets).toBe(3);
    expect(kicks).toHaveLength(1);
    expect(snares).toHaveLength(1);
    expect(result.candidates).toHaveLength(2);

    expect(Math.abs(kicks[0].estimatedHz - 60)).toBeLessThanOrEqual(2.0);
    expect(kicks[0].hitCount).toBe(3);

    expect(Math.abs(snares[0].estimatedHz - 200)).toBeLessThanOrEqual(3.0);
    expect(snares[0].hitCount).toBe(3);
  });

  it('detects short muted rock kicks (decaySec=0.065s, 68 Hz -> 58 Hz pitch drop) accurately', () => {
    const totalSec = 3.2;
    const track = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const hitTimes = [0.35, 1.25, 2.15];
    hitTimes.forEach((timeSec, idx) => {
      const hit = synthesizePitchDropKick({
        startHz: 68,
        endHz: 58,
        decaySec: 0.065,
        durationSec: 0.24,
        amplitude: 0.58,
        seed: 7401 + idx,
      });
      const start = Math.round(timeSec * SAMPLE_RATE);
      for (let i = 0; i < hit.length && start + i < track.length; i++) {
        track[start + i] += hit[i];
      }
    });

    const result = analyzeDrumAudio(track, SAMPLE_RATE);
    const kicks = result.candidates.filter((c) => c.drumType === 'kick');

    expect(kicks).toHaveLength(1);
    expect(kicks[0].estimatedHz).toBeGreaterThanOrEqual(55);
    expect(kicks[0].estimatedHz).toBeLessThanOrEqual(66);
    expect(kicks[0].hitCount).toBe(3);
    expect(result.candidates).toHaveLength(1);
  });

  it('auto-normalizes ultra-low volume (-50 dB, scale=0.003) kick (60 Hz) + snare (200 Hz) groove identically to normal volume', () => {
    const totalSec = 4.2;
    const normalTrack = new Float32Array(Math.round(totalSec * SAMPLE_RATE));

    const events: Array<{ timeSec: number; signal: Float32Array }> = [
      { timeSec: 0.3, signal: synthesizeDrumHit({ fundamentalHz: 60, amplitude: 0.55, decaySec: 0.2, seed: 8101 }) },
      { timeSec: 0.9, signal: synthesizeSnareWithWires({ fundamentalHz: 200, amplitude: 0.48, wireAmplitude: 0.35, seed: 8201 }) },
      { timeSec: 1.5, signal: synthesizeDrumHit({ fundamentalHz: 60.1, amplitude: 0.55, decaySec: 0.2, seed: 8102 }) },
      { timeSec: 2.1, signal: synthesizeSnareWithWires({ fundamentalHz: 199.8, amplitude: 0.48, wireAmplitude: 0.35, seed: 8202 }) },
      { timeSec: 2.7, signal: synthesizeDrumHit({ fundamentalHz: 59.9, amplitude: 0.55, decaySec: 0.2, seed: 8103 }) },
      { timeSec: 3.3, signal: synthesizeSnareWithWires({ fundamentalHz: 200.2, amplitude: 0.48, wireAmplitude: 0.35, seed: 8203 }) },
    ];

    for (const ev of events) {
      const start = Math.round(ev.timeSec * SAMPLE_RATE);
      for (let i = 0; i < ev.signal.length && start + i < normalTrack.length; i++) {
        normalTrack[start + i] += ev.signal[i];
      }
    }

    const scale = 0.003; // ~-50 dB (Android 1-step media volume level)
    const lowVolumeTrack = new Float32Array(normalTrack.length);
    for (let i = 0; i < normalTrack.length; i++) {
      lowVolumeTrack[i] = normalTrack[i] * scale;
    }

    const normalResult = analyzeDrumAudio(normalTrack, SAMPLE_RATE);
    const lowResult = analyzeDrumAudio(lowVolumeTrack, SAMPLE_RATE);

    const normalKicks = normalResult.candidates.filter((c) => c.drumType === 'kick');
    const normalSnares = normalResult.candidates.filter((c) => c.drumType === 'snare');
    const lowKicks = lowResult.candidates.filter((c) => c.drumType === 'kick');
    const lowSnares = lowResult.candidates.filter((c) => c.drumType === 'snare');

    expect(normalResult.candidates).toHaveLength(2);
    expect(lowResult.candidates).toHaveLength(2);
    expect(lowKicks).toHaveLength(1);
    expect(lowSnares).toHaveLength(1);

    expect(lowResult.validHitCount).toBe(normalResult.validHitCount);
    expect(lowKicks[0].hitCount).toBe(3);
    expect(lowSnares[0].hitCount).toBe(3);
    expect(Math.abs(lowKicks[0].estimatedHz - 60)).toBeLessThanOrEqual(1.0);
    expect(Math.abs(lowSnares[0].estimatedHz - 200)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(lowKicks[0].estimatedHz - normalKicks[0].estimatedHz)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(lowSnares[0].estimatedHz - normalSnares[0].estimatedHz)).toBeLessThanOrEqual(0.5);
  });

  it('returns empty candidates without amplifying digital silence or ultra-low floor noise (peak < 0.0001)', () => {
    const silence = new Float32Array(Math.round(3.0 * SAMPLE_RATE));
    const silenceResult = analyzeDrumAudio(silence, SAMPLE_RATE);
    expect(silenceResult.candidates).toEqual([]);
    expect(silenceResult.validHitCount).toBe(0);
    expect(silenceResult.totalOnsets).toBe(0);
    expect(silenceResult.hasStrongAccompaniment).toBe(false);
    expect(silenceResult.accompanimentNotice).toBeNull();

    const floorNoise = generateNoise(Math.round(3.0 * SAMPLE_RATE), 0.00008, 8801);
    const noiseResult = analyzeDrumAudio(floorNoise, SAMPLE_RATE);
    expect(noiseResult.candidates).toEqual([]);
    expect(noiseResult.validHitCount).toBe(0);
    expect(noiseResult.totalOnsets).toBe(0);
    expect(noiseResult.hasStrongAccompaniment).toBe(false);
    expect(noiseResult.accompanimentNotice).toBeNull();
  });
});

function synthesizePitchDropKick(options: {
  startHz: number;
  endHz: number;
  decaySec: number;
  durationSec?: number;
  amplitude?: number;
  seed?: number;
}): Float32Array {
  const durationSec = options.durationSec ?? 0.24;
  const amplitude = options.amplitude ?? 0.58;
  const totalSamples = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(totalSamples);
  const rand = createSeededRandom(options.seed ?? 7400);
  const clickSamples = Math.round(0.005 * SAMPLE_RATE);

  let phaseFund = 0;
  let phaseOver1 = 0;
  let phaseOver2 = 0;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const freqHz = options.endHz + (options.startHz - options.endHz) * Math.exp(-t / 0.04);
    phaseFund += (2 * Math.PI * freqHz) / SAMPLE_RATE;
    phaseOver1 += (2 * Math.PI * freqHz * 1.59) / SAMPLE_RATE;
    phaseOver2 += (2 * Math.PI * freqHz * 2.14) / SAMPLE_RATE;

    const envFund = Math.exp(-t / options.decaySec);
    const envOver1 = Math.exp(-t / (options.decaySec * 0.55));
    const envOver2 = Math.exp(-t / (options.decaySec * 0.35));

    const body =
      Math.sin(phaseFund) * envFund +
      0.38 * Math.sin(phaseOver1) * envOver1 +
      0.2 * Math.sin(phaseOver2) * envOver2;

    let click = 0;
    if (i < clickSamples) {
      click = (rand() * 2 - 1) * 0.28 * (1 - i / clickSamples);
    }

    out[i] = amplitude * body + click;
  }

  return out;
}

function synthesizeSpeechSyllable(options: {
  startHz: number;
  endHz: number;
  durationSec: number;
  amplitude: number;
  abruptOnset?: boolean;
  seed?: number;
}): Float32Array {
  const totalSamples = Math.round(options.durationSec * SAMPLE_RATE);
  const out = new Float32Array(totalSamples);
  const rand = createSeededRandom(options.seed ?? 777);
  const attackSec = options.abruptOnset ? 0.008 : 0.024;
  const releaseSec = 0.028;

  let phase1 = 0;
  let phase2 = 0;
  let phase3 = 0;
  let formantPhase = 0;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const progress = totalSamples > 1 ? i / (totalSamples - 1) : 0;
    const f0 = options.startHz + (options.endHz - options.startHz) * progress;

    phase1 += (2 * Math.PI * f0) / SAMPLE_RATE;
    phase2 += (2 * Math.PI * f0 * 2) / SAMPLE_RATE;
    phase3 += (2 * Math.PI * f0 * 3) / SAMPLE_RATE;
    formantPhase += (2 * Math.PI * (520 + 260 * progress)) / SAMPLE_RATE;

    let env = 1;
    if (t < attackSec) {
      env = t / attackSec;
    } else if (t > options.durationSec - releaseSec) {
      env = Math.max(0, (options.durationSec - t) / releaseSec);
    }

    const voiced =
      0.62 * Math.sin(phase1) +
      0.28 * Math.sin(phase2) +
      0.14 * Math.sin(phase3) +
      0.18 * Math.sin(formantPhase);
    const breath = (rand() * 2 - 1) * 0.04;

    out[i] = options.amplitude * env * (voiced + breath);
  }

  return out;
}

function synthesizeIntermittentSpeech(
  durationSec: number,
  amplitude: number,
  seed: number,
): Float32Array {
  const totalSamples = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(totalSamples);
  const rand = createSeededRandom(seed);

  // Subtle room floor during pauses
  for (let i = 0; i < totalSamples; i++) {
    out[i] = (rand() * 2 - 1) * (amplitude * 0.03);
  }

  const contours: Array<[number, number, number]> = [
    [105, 150, 0.16],
    [195, 130, 0.18],
    [90, 135, 0.15],
    [225, 165, 0.17],
    [125, 185, 0.16],
    [165, 100, 0.18],
  ];

  // Place syllables with generous silence pauses (~30% active speech duty cycle)
  let cursorSec = 0.15;
  let idx = 0;
  while (cursorSec + 0.18 < durationSec) {
    const [startHz, endHz, sylDur] = contours[idx % contours.length];
    const syllable = synthesizeSpeechSyllable({
      startHz,
      endHz,
      durationSec: sylDur,
      amplitude: amplitude * (0.85 + 0.25 * rand()),
      seed: seed + idx * 17,
    });

    const startSample = Math.round(cursorSec * SAMPLE_RATE);
    for (let i = 0; i < syllable.length && startSample + i < totalSamples; i++) {
      out[startSample + i] += syllable[i];
    }

    cursorSec += sylDur + 0.34 + 0.12 * rand();
    idx++;
  }

  return out;
}

function synthesizeBandAndSpeechBackground(durationSec: number, seed: number): Float32Array {
  const totalSamples = Math.round(durationSec * SAMPLE_RATE);
  const out = new Float32Array(totalSamples);
  const rand = createSeededRandom(seed);

  // 1. Bass guitar line (49~82.4 Hz with 2nd & 3rd harmonics overlapping drum range)
  const bassNotes = [55.0, 65.4, 73.4, 82.4, 49.0];
  const bassStepSec = 0.45;
  for (let n = 0; n * bassStepSec < durationSec; n++) {
    const noteHz = bassNotes[n % bassNotes.length];
    const startSample = Math.round(n * bassStepSec * SAMPLE_RATE);
    const noteSamples = Math.round(bassStepSec * SAMPLE_RATE);

    for (let i = 0; i < noteSamples && startSample + i < totalSamples; i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.min(1, t / 0.015) * Math.exp(-t / 0.32);
      const bass =
        0.65 * Math.sin(2 * Math.PI * noteHz * t) +
        0.3 * Math.sin(2 * Math.PI * noteHz * 2 * t) +
        0.15 * Math.sin(2 * Math.PI * noteHz * 3 * t);
      out[startSample + i] += 0.055 * env * bass;
    }
  }

  // 2. Polyphonic guitar chords (strums across 110~440 Hz)
  const guitarChords = [
    [110.0, 164.8, 220.0, 261.6, 329.6],
    [98.0, 146.8, 196.0, 246.9, 392.0],
    [146.8, 220.0, 293.7, 370.0, 440.0],
  ];
  const chordStepSec = 0.55;
  for (let c = 0; c * chordStepSec < durationSec; c++) {
    const chord = guitarChords[c % guitarChords.length];
    const startSample = Math.round(c * chordStepSec * SAMPLE_RATE);
    const chordSamples = Math.round(chordStepSec * SAMPLE_RATE);

    for (let i = 0; i < chordSamples && startSample + i < totalSamples; i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.min(1, t / 0.012) * Math.exp(-t / 0.42);
      let sum = 0;
      for (let s = 0; s < chord.length; s++) {
        sum += Math.sin(2 * Math.PI * chord[s] * t) + 0.35 * Math.sin(2 * Math.PI * chord[s] * 2 * t);
      }
      out[startSample + i] += (0.04 / chord.length) * env * sum;
    }
  }

  // 3. Intermittent rehearsal speech syllables
  const speech = synthesizeIntermittentSpeech(durationSec, 0.06, seed + 55);
  for (let i = 0; i < totalSamples; i++) {
    out[i] += speech[i] + (rand() * 2 - 1) * 0.012;
  }

  return out;
}
