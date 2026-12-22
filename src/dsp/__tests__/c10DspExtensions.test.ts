import { describe, expect, it } from 'vitest';
import {
  DRUM_SIZE_RECOMMENDATIONS,
  DrumHitAnalyzer,
  KIT_TEMPLATES,
  LUG_COUNTS,
  LUG_DRUM_BAND,
  calculateDrumKitPlan,
  computeLugBandpassRange,
  evaluateChromaticTuning,
  evaluateLugMeasurements,
  extractSpectralPeaks,
  frequencyToNote,
  getNextStarLug,
  getStarPatternOrder,
  noteToFrequency,
  type DrumHitResult,
} from '../index.ts';

const SAMPLE_RATE = 48000;
const FRAME_SIZE = 1024;

function synthesizeLugOrDrumTone(options: {
  fundamentalHz: number;
  overtones?: ReadonlyArray<{ ratio: number; amplitudeRatio: number; decayRatio?: number }>;
  durationSec?: number;
  decaySec?: number;
  amplitude?: number;
  sampleRate?: number;
}): Float32Array {
  const sampleRate = options.sampleRate ?? SAMPLE_RATE;
  const durationSec = options.durationSec ?? 0.32;
  const decaySec = options.decaySec ?? 0.18;
  const amplitude = options.amplitude ?? 0.48;
  const overtones = options.overtones ?? [];

  const totalSamples = Math.round(durationSec * sampleRate);
  const out = new Float32Array(totalSamples);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    let sample = Math.sin(2 * Math.PI * options.fundamentalHz * t) * Math.exp(-t / decaySec);
    for (const ov of overtones) {
      const ovDecay = decaySec * (ov.decayRatio ?? 0.75);
      sample +=
        ov.amplitudeRatio *
        Math.sin(2 * Math.PI * options.fundamentalHz * ov.ratio * t) *
        Math.exp(-t / ovDecay);
    }
    out[i] = amplitude * sample;
  }

  return out;
}

function feedHitToAnalyzer(analyzer: DrumHitAnalyzer, hitSignal: Float32Array): DrumHitResult[] {
  const preRoll = new Float32Array(Math.round(0.1 * SAMPLE_RATE));
  const combined = new Float32Array(preRoll.length + hitSignal.length);
  combined.set(preRoll, 0);
  combined.set(hitSignal, preRoll.length);

  const hits: DrumHitResult[] = [];
  for (let offset = 0; offset < combined.length; offset += FRAME_SIZE) {
    const frame = combined.subarray(offset, Math.min(combined.length, offset + FRAME_SIZE));
    const res = analyzer.processFrame(frame, 1000 + Math.round((offset / SAMPLE_RATE) * 1000));
    if (res.hit) {
      hits.push(res.hit);
    }
  }
  return hits;
}

describe('C10 DSP extensions: lug band (45~850 Hz), overtone snapshot, and chromatic tuning', () => {
  it('computes lug bandpass ranges with 45~850 Hz bounds and >= 30 Hz minimum bandwidth', () => {
    expect(computeLugBandpassRange()).toEqual({ lowHz: 45, highHz: 850 });
    expect(computeLugBandpassRange(null)).toEqual({ lowHz: 45, highHz: 850 });

    const focused300 = computeLugBandpassRange(300, 35);
    expect(focused300.lowHz).toBeCloseTo(195, 5);
    expect(focused300.highHz).toBeCloseTo(405, 5);

    const nearLowEdge = computeLugBandpassRange(46, 10);
    expect(nearLowEdge.lowHz).toBeGreaterThanOrEqual(45);
    expect(nearLowEdge.highHz - nearLowEdge.lowHz).toBeGreaterThanOrEqual(30);

    const nearHighEdge = computeLugBandpassRange(848, 5);
    expect(nearHighEdge.highHz).toBeLessThanOrEqual(850);
    expect(nearHighEdge.highHz - nearHighEdge.lowHz).toBeGreaterThanOrEqual(30);
  });

  it('accurately detects 720 Hz and 810 Hz high-pitch snare lug edge overtones via customBand', () => {
    for (const lugEdgeHz of [720, 810]) {
      const analyzer = new DrumHitAnalyzer({
        sampleRate: SAMPLE_RATE,
        targetHz: 230,
        gateThresholdDb: -36,
        targetFilterEnabled: true,
        targetFilterSpanPct: 40,
        customBand: LUG_DRUM_BAND,
      });

      const lugTone = synthesizeLugOrDrumTone({
        fundamentalHz: lugEdgeHz,
        decaySec: 0.16,
        amplitude: 0.45,
      });

      const hits = feedHitToAnalyzer(analyzer, lugTone);
      expect(hits).toHaveLength(1);
      expect(hits[0].status).toBe('valid');
      expect(hits[0].measuredHz).not.toBeNull();
      expect(Math.abs(hits[0].measuredHz! - lugEdgeHz)).toBeLessThanOrEqual(1.0);
    }

    // Dynamic updateConfig switching customBand on and back off (null)
    const dynamicAnalyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 230,
      gateThresholdDb: -36,
      targetFilterEnabled: false,
      targetFilterSpanPct: 40,
    });
    dynamicAnalyzer.updateConfig({ customBand: computeLugBandpassRange(760, 25) });

    const hits760 = feedHitToAnalyzer(
      dynamicAnalyzer,
      synthesizeLugOrDrumTone({ fundamentalHz: 760 }),
    );
    expect(hits760).toHaveLength(1);
    expect(hits760[0].status).toBe('valid');
    expect(Math.abs(hits760[0].measuredHz! - 760)).toBeLessThanOrEqual(1.0);

    dynamicAnalyzer.reset();
    dynamicAnalyzer.updateConfig({ customBand: null });
    const hits120 = feedHitToAnalyzer(
      dynamicAnalyzer,
      synthesizeLugOrDrumTone({ fundamentalHz: 120 }),
    );
    expect(hits120).toHaveLength(1);
    expect(hits120[0].status).toBe('valid');
    expect(Math.abs(hits120[0].measuredHz! - 120)).toBeLessThanOrEqual(0.6);
  });

  it('extracts up to 3 spectral overtone peaks from raw capture buffer even when target bandpass is narrow', () => {
    // Target filter narrows pitch buffer around 120 Hz (±20% => 96~144 Hz),
    // yet rawCaptureBuffer must still reveal 1.59x (190.8 Hz) and 2.14x (256.8 Hz) overtones.
    const analyzer = new DrumHitAnalyzer({
      sampleRate: SAMPLE_RATE,
      targetHz: 120,
      gateThresholdDb: -36,
      targetFilterEnabled: true,
      targetFilterSpanPct: 20,
    });

    const hitSignal = synthesizeLugOrDrumTone({
      fundamentalHz: 120,
      overtones: [
        { ratio: 1.59, amplitudeRatio: 0.45, decayRatio: 0.85 },
        { ratio: 2.14, amplitudeRatio: 0.28, decayRatio: 0.8 },
        { ratio: 3.1, amplitudeRatio: 0.05, decayRatio: 0.7 }, // below 0.12 threshold -> ignored
      ],
    });

    const hits = feedHitToAnalyzer(analyzer, hitSignal);
    expect(hits).toHaveLength(1);
    expect(hits[0].status).toBe('valid');
    expect(hits[0].overtonePeaks).toBeDefined();

    const peaks = hits[0].overtonePeaks!;
    expect(peaks).toHaveLength(3);
    expect(peaks[0].relativeAmplitude).toBe(1);
    expect(peaks[0].ratioToFundamental).toBe(1);
    expect(Math.abs(peaks[0].frequencyHz - 120)).toBeLessThanOrEqual(0.8);

    expect(Math.abs(peaks[1].frequencyHz - 190.8)).toBeLessThanOrEqual(2.0);
    expect(peaks[1].relativeAmplitude).toBeGreaterThanOrEqual(0.12);
    expect(peaks[1].ratioToFundamental).toBeCloseTo(1.59, 1);

    expect(Math.abs(peaks[2].frequencyHz - 256.8)).toBeLessThanOrEqual(2.0);
    expect(peaks[2].relativeAmplitude).toBeGreaterThanOrEqual(0.12);
    expect(peaks[2].ratioToFundamental).toBeCloseTo(2.14, 1);

    // Pure sine wave yields only the fundamental peak, and nearby (<18 Hz) secondary peak is suppressed
    const windowSamples = Math.round(0.14 * SAMPLE_RATE);
    const closeDualTone = new Float32Array(windowSamples);
    for (let i = 0; i < windowSamples; i++) {
      const t = i / SAMPLE_RATE;
      closeDualTone[i] =
        0.5 * Math.sin(2 * Math.PI * 200 * t) +
        0.35 * Math.sin(2 * Math.PI * 300 * t) +
        0.25 * Math.sin(2 * Math.PI * 310 * t); // 10 Hz from 300 Hz (< 18 Hz spacing)
    }
    const extracted = extractSpectralPeaks(closeDualTone, SAMPLE_RATE, 200);
    expect(extracted).toHaveLength(2);
    expect(extracted[0].frequencyHz).toBe(200);
    expect(Math.abs(extracted[1].frequencyHz - 300)).toBeLessThanOrEqual(2.5);
  });

  it('evaluates chromatic free-mode tuning against nearest 12-TET pitch consistently', () => {
    const a2Exact = evaluateChromaticTuning(110, 1.0);
    expect(a2Exact.nearestTargetHz).toBe(110);
    expect(a2Exact.targetNote.label).toBe('A2');
    expect(a2Exact.deltaHz).toBe(0);
    expect(a2Exact.cents).toBe(0);
    expect(a2Exact.status).toBe('in-tune');

    const g2Target = noteToFrequency('G', 2); // 98.0 Hz
    const sharpG2 = evaluateChromaticTuning(100.2, 1.0);
    expect(sharpG2.nearestTargetHz).toBe(g2Target);
    expect(sharpG2.targetNote.label).toBe('G2');
    expect(sharpG2.deltaHz).toBeCloseTo(2.2, 5);
    expect(sharpG2.cents).toBeGreaterThan(0);
    expect(sharpG2.status).toBe('high');

    const flatA4 = evaluateChromaticTuning(437.5, 1.0);
    expect(flatA4.nearestTargetHz).toBe(440);
    expect(flatA4.targetNote.label).toBe('A4');
    expect(flatA4.deltaHz).toBeCloseTo(-2.5, 5);
    expect(flatA4.cents).toBeLessThan(0);
    expect(flatA4.status).toBe('low');
  });
});

describe('lugTuning domain module', () => {
  it('returns canonical diagonal star-pattern sequences for 4, 5, 6, 8, and 10 lugs', () => {
    expect(LUG_COUNTS).toEqual([4, 5, 6, 8, 10]);
    expect(getStarPatternOrder(4)).toEqual([1, 3, 2, 4]);
    expect(getStarPatternOrder(5)).toEqual([1, 3, 5, 2, 4]);
    expect(getStarPatternOrder(6)).toEqual([1, 4, 2, 5, 3, 6]);
    expect(getStarPatternOrder(8)).toEqual([1, 5, 3, 7, 2, 6, 4, 8]);
    expect(getStarPatternOrder(10)).toEqual([1, 6, 3, 8, 5, 10, 2, 7, 4, 9]);
  });

  it('navigates next unmeasured star lug and wraps cleanly once all lugs are measured', () => {
    // 6-lug star pattern: [1, 4, 2, 5, 3, 6]
    expect(getNextStarLug(6, 1, { 1: 280 })).toBe(4);
    expect(getNextStarLug(6, 4, { 1: 280, 4: 282, 2: 279 })).toBe(5);

    const allSix = { 1: 280, 2: 280, 3: 280, 4: 280, 5: 280, 6: 280 };
    expect(getNextStarLug(6, 4, allSix)).toBe(2);
    expect(getNextStarLug(6, 6, allSix)).toBe(1);
  });

  it('evaluates lug uniformity for average and lug1 reference modes with completeness & tolerance checks', () => {
    // Partial measurements with 'lug1' requested before lug 1 is measured -> falls back to average
    const partialNoLug1 = evaluateLugMeasurements({
      lugCount: 4,
      measurements: { 2: 250, 3: 254, 8: 999 }, // stale lug 8 must be ignored
      toleranceHz: 1.5,
      referenceMode: 'lug1',
    });
    expect(partialNoLug1.measuredCount).toBe(2);
    expect(partialNoLug1.averageHz).toBe(252);
    expect(partialNoLug1.referenceHz).toBe(252);
    expect(partialNoLug1.spreadHz).toBe(4);
    expect(partialNoLug1.isComplete).toBe(false);
    expect(partialNoLug1.isAllInTune).toBe(false);
    expect(partialNoLug1.lugs.map((l) => l.status)).toEqual([
      'unmeasured',
      'low',
      'high',
      'unmeasured',
    ]);

    // Once lug 1 is measured in 'lug1' mode, referenceHz locks onto lug 1
    const lug1RefEval = evaluateLugMeasurements({
      lugCount: 4,
      measurements: { 1: 250, 2: 250.8, 3: 247.5, 4: 253.0 },
      toleranceHz: 1.0,
      referenceMode: 'lug1',
    });
    expect(lug1RefEval.referenceHz).toBe(250);
    expect(lug1RefEval.isComplete).toBe(true);
    expect(lug1RefEval.isAllInTune).toBe(false);
    expect(lug1RefEval.maxAbsDeltaHz).toBeCloseTo(3.0, 5);
    expect(lug1RefEval.lugs.map((l) => l.status)).toEqual(['in-tune', 'in-tune', 'low', 'high']);
    expect(lug1RefEval.lugs.map((l) => l.starStep)).toEqual([1, 3, 2, 4]);

    // All lugs within tolerance in 'average' mode -> isAllInTune === true
    const balanced = evaluateLugMeasurements({
      lugCount: 6,
      measurements: { 1: 310.0, 2: 310.6, 3: 309.5, 4: 310.2, 5: 309.8, 6: 309.9 },
      toleranceHz: 1.0,
      referenceMode: 'average',
    });
    expect(balanced.isComplete).toBe(true);
    expect(balanced.isAllInTune).toBe(true);
    expect(balanced.spreadHz).toBeCloseTo(1.1, 5);
  });

  it('provides valid 12-TET acoustic frequency recommendations with strict size monotonicity across kick, toms, and snare sizes', () => {
    expect(DRUM_SIZE_RECOMMENDATIONS).toHaveLength(13);
    const ids = new Set(DRUM_SIZE_RECOMMENDATIONS.map((r) => r.id));
    expect(ids.has('kick-22')).toBe(true);
    expect(ids.has('kick-20')).toBe(true);
    expect(ids.has('kick-18')).toBe(true);
    expect(ids.has('floor-tom-16')).toBe(true);
    expect(ids.has('floor-tom-14')).toBe(true);
    expect(ids.has('rack-tom-13')).toBe(true);
    expect(ids.has('rack-tom-12')).toBe(true);
    expect(ids.has('rack-tom-10')).toBe(true);
    expect(ids.has('rack-tom-8')).toBe(true);
    expect(ids.has('snare-14-low')).toBe(true);
    expect(ids.has('snare-14-std')).toBe(true);
    expect(ids.has('snare-14-high')).toBe(true);
    expect(ids.has('snare-13')).toBe(true);

    for (const rec of DRUM_SIZE_RECOMMENDATIONS) {
      expect(rec.rangeHz[0]).toBeGreaterThanOrEqual(30);
      expect(rec.rangeHz[1]).toBeLessThanOrEqual(600);
      expect(rec.batterHz).toBeGreaterThanOrEqual(rec.rangeHz[0]);
      expect(rec.batterHz).toBeLessThanOrEqual(rec.rangeHz[1]);
      expect(rec.resoHz).toBeGreaterThanOrEqual(30);
      expect(rec.resoHz).toBeLessThanOrEqual(600);
      expect(Math.abs(frequencyToNote(rec.batterHz).cents)).toBeLessThanOrEqual(1);
      expect(Math.abs(frequencyToNote(rec.resoHz).cents)).toBeLessThanOrEqual(1);
      if (rec.drumType === 'snare') {
        expect(rec.resoHz).toBeLessThan(400);
      }
    }

    // Strict frequency monotonicity as diameter decreases: Kick 22" -> 20" -> 18"
    const kicks = DRUM_SIZE_RECOMMENDATIONS.filter((r) => r.drumType === 'kick');
    expect(kicks.map((r) => r.sizeInches)).toEqual([22, 20, 18]);
    for (let i = 1; i < kicks.length; i++) {
      expect(kicks[i].batterHz).toBeGreaterThan(kicks[i - 1].batterHz);
      expect(kicks[i].resoHz).toBeGreaterThan(kicks[i - 1].resoHz);
    }

    // Strict frequency monotonicity as diameter decreases: Tom 16" -> 14" -> 13" -> 12" -> 10" -> 8"
    const toms = DRUM_SIZE_RECOMMENDATIONS.filter((r) => r.drumType === 'tom');
    expect(toms.map((r) => r.sizeInches)).toEqual([16, 14, 13, 12, 10, 8]);
    for (let i = 1; i < toms.length; i++) {
      expect(toms[i].batterHz).toBeGreaterThan(toms[i - 1].batterHz);
      expect(toms[i].resoHz).toBeGreaterThan(toms[i - 1].resoHz);
    }
  });
});

describe('kitCalculator domain module', () => {
  it('calculates equal-tempered tom intervals and resonant head feels across 4pc, 5pc, and 6pc templates', () => {
    expect(KIT_TEMPLATES.map((t) => t.id)).toEqual(['4pc', '5pc', '6pc']);
    expect(
      KIT_TEMPLATES.map((t) => [
        t.id,
        t.defaultBaseFloorTomHz,
        t.defaultKickHz,
        t.defaultSnareBatterHz,
        t.defaultIntervalId,
      ]),
    ).toEqual([
      ['4pc', 82.4, 55, 233.1, 'perfect4'],
      ['5pc', 82.4, 55, 233.1, 'perfect4'],
      ['6pc', 73.4, 55, 233.1, 'minor3'],
    ]);

    // Default 5pc with perfect 4th (5 semitones) and reso-higher (+3 semitones on kick/toms, +7 semitones perfect 5th on snare)
    const default5pc = calculateDrumKitPlan({
      templateId: '5pc',
      baseFloorTomHz: 82.4, // E2
      intervalId: 'perfect4',
      resoFeelId: 'reso-higher',
    });
    expect(default5pc).toHaveLength(5);
    expect(default5pc.find((d) => d.drumType === 'kick')?.targetHz).toBe(55);
    const defaultToms = default5pc.filter((d) => d.drumType === 'tom');
    expect(defaultToms.map((t) => t.targetHz)).toEqual([82.4, 110, 146.8]);
    const defaultSnare = default5pc.find((d) => d.drumType === 'snare')!;
    expect(defaultSnare.targetHz).toBe(233.1);
    expect(defaultSnare.resoHz).toBe(Math.round(233.1 * Math.pow(2, 7 / 12) * 10) / 10);
    expect(defaultSnare.batterNoteLabel).toBe('A#3');
    expect(defaultSnare.resoNoteLabel).toBe('F4');

    // 5pc with major 3rd (4 semitones) and reso-higher (+3 semitones on toms, perfect 5th on snare)
    const plan5pc = calculateDrumKitPlan({
      templateId: '5pc',
      baseFloorTomHz: 82.4, // E2
      intervalId: 'major3',
      resoFeelId: 'reso-higher',
      kickHz: 55,
      snareBatterHz: 196,
    });

    expect(plan5pc).toHaveLength(5);
    const toms = plan5pc.filter((d) => d.drumType === 'tom');
    expect(toms).toHaveLength(3);
    expect(toms[0].targetHz).toBe(82.4);
    expect(toms[1].targetHz).toBeCloseTo(Math.round(82.4 * Math.pow(2, 4 / 12) * 10) / 10, 5);
    expect(toms[2].targetHz).toBeCloseTo(Math.round(82.4 * Math.pow(2, 8 / 12) * 10) / 10, 5);
    expect(toms[0].resoHz).toBeCloseTo(
      Math.round(toms[0].targetHz * Math.pow(2, 3 / 12) * 10) / 10,
      5,
    );

    const snare = plan5pc.find((d) => d.drumType === 'snare')!;
    expect(snare.targetHz).toBe(196);
    expect(snare.resoHz).toBe(Math.round(196 * Math.pow(2, 7 / 12) * 10) / 10); // 293.7 (D4)
    expect(snare.snareWires).toBe(true);
    expect(snare.batterNoteLabel).toBe('G3');
    expect(snare.resoNoteLabel).toBe('D4');

    // Single-head feel sets resoHz & resoNoteLabel to null across all drums
    const singlePlan = calculateDrumKitPlan({
      templateId: '4pc',
      baseFloorTomHz: 90,
      intervalId: 'perfect4',
      resoFeelId: 'single',
    });
    expect(singlePlan).toHaveLength(4);
    expect(singlePlan.every((d) => d.resoHz === null && d.resoNoteLabel === null)).toBe(true);

    // Unison feel matches resoHz === targetHz on toms; reso-lower drops toms by 1 semitone
    const unisonPlan = calculateDrumKitPlan({
      templateId: '4pc',
      baseFloorTomHz: 90,
      intervalId: 'perfect5',
      resoFeelId: 'unison',
      snareBatterHz: 240,
      snareResoHz: 355,
    });
    for (const tom of unisonPlan.filter((d) => d.drumType === 'tom')) {
      expect(tom.resoHz).toBe(tom.targetHz);
    }
    expect(unisonPlan.find((d) => d.drumType === 'snare')?.resoHz).toBe(355);

    const lowerPlan = calculateDrumKitPlan({
      templateId: '4pc',
      baseFloorTomHz: 100,
      intervalId: 'minor3',
      resoFeelId: 'reso-lower',
    });
    const lowerTom0 = lowerPlan.find((d) => d.drumType === 'tom')!;
    expect(lowerTom0.resoHz).toBeCloseTo(
      Math.round(100 * Math.pow(2, -1 / 12) * 10) / 10,
      5,
    );
  });

  it('clamps all calculated batter and resonant frequencies safely within [30, 600] Hz', () => {
    const extremePlan = calculateDrumKitPlan({
      templateId: '6pc',
      baseFloorTomHz: 380,
      intervalId: 'perfect5', // +7, +14, +21 semitones -> exceeds 600 Hz without clamp
      resoFeelId: 'reso-lower',
      kickHz: 30, // 30 * 2^(-1/12) = 28.3 -> must clamp to 30
      snareBatterHz: 520, // 520 * 1.48 = 769.6 -> must clamp to 600
    });

    expect(extremePlan).toHaveLength(6);
    for (const drum of extremePlan) {
      expect(drum.targetHz).toBeGreaterThanOrEqual(30);
      expect(drum.targetHz).toBeLessThanOrEqual(600);
      expect(drum.resoHz).not.toBeNull();
      expect(drum.resoHz!).toBeGreaterThanOrEqual(30);
      expect(drum.resoHz!).toBeLessThanOrEqual(600);
    }

    const kick = extremePlan.find((d) => d.drumType === 'kick')!;
    expect(kick.targetHz).toBe(30);
    expect(kick.resoHz).toBe(30);

    const highestTom = extremePlan.filter((d) => d.drumType === 'tom').at(-1)!;
    expect(highestTom.targetHz).toBe(600);

    const snare = extremePlan.find((d) => d.drumType === 'snare')!;
    expect(snare.resoHz).toBe(600);
  });
});
