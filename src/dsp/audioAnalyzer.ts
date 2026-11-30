import { frequencyToNote } from './note.ts';
import { detectDrumPitch, type PitchDetectionResult } from './pitch.ts';

export interface DetectedDrumCandidate {
  id: string;
  suggestedLabel: string;
  drumType: 'kick' | 'tom' | 'snare';
  estimatedHz: number;
  noteLabel: string;
  hitCount: number;
  confidence: number;
  sampleTimestampsSec: number[];
  suggestedBatterHz?: number;
  suggestedResoHz?: number;
}

export interface AudioAnalysisResult {
  durationSec: number;
  totalOnsets: number;
  validHitCount: number;
  hasStrongAccompaniment: boolean;
  accompanimentNotice: string | null;
  candidates: DetectedDrumCandidate[];
}

export interface AudioAnalysisOptions {
  maxDurationSec?: number;
}

const DEFAULT_MAX_DURATION_SEC = 90;
const BLOCK_MS = 10;
const ONSET_MERGE_WINDOW_MS = 40;
const MIN_ACTIVE_PEAK = 0.00015;
const NORMALIZE_TARGET_PEAK = 0.85;
const MAX_NORMALIZE_GAIN = 250;

// Pipeline A: Low-band kick dedicated (30~105 Hz)
const KICK_BAND_LOW_HZ = 30;
const KICK_BAND_HIGH_HZ = 105;
const KICK_MIN_ONSET_INTERVAL_MS = 120;
const KICK_SETTLE_MS = 10;
const KICK_RESONANCE_MS = 95;
const KICK_MIN_RESONANCE_MS = 60;
const KICK_DETECT_MIN_HZ = 28;
const KICK_DETECT_MAX_HZ = 100;
const KICK_MIN_HZ = 30;
const KICK_MAX_HZ = 95;
const KICK_MIN_CONFIDENCE = 0.56;
const KICK_TOP_RMS_RATIO = 0.14;
const KICK_MIN_ABS_RESONANCE_RMS = 0.004;
const KICK_SUBHARMONIC_POWER_RATIO = 0.5;

// Pipeline B: Mid/High-band snare & tom dedicated (95~500 Hz)
const MID_HIGH_ONSET_LOW_HZ = 95;
const MID_HIGH_ONSET_HIGH_HZ = 500;
const MID_HIGH_MIN_ONSET_INTERVAL_MS = 140;
const MID_HIGH_TOTAL_HP_HZ = 90;
const MID_HIGH_MIN_HZ = 85;
const SETTLE_MS = 18;
const RESONANCE_MS = 120;
const MIN_RESONANCE_MS = 70;
const MIN_STABILITY_RESONANCE_MS = 90;
const STABILITY_SUBWINDOW_RATIO = 0.7;
const MAX_PITCH_DRIFT_RATIO = 0.08;
const MIN_VALID_CONFIDENCE = 0.6;
const MAX_CANDIDATES = 8;
const MAX_SAMPLE_TIMESTAMPS = 5;
const MIN_DRUM_HZ = 30;
const MAX_DRUM_HZ = 600;
const BUTTERWORTH_Q = Math.SQRT1_2;

const MIN_BODY_ENERGY_RATIO = 0.24;
const MIN_SNARE_WIRE_RATIO = 0.14;
const MAX_SNARE_WIRE_RATIO = 2.4;
const MAX_CYMBAL_ULTRA_HIGH_RATIO = 1.5;
const KICK_COINCIDENT_TOM_MIN_RMS_RATIO = 0.45;

const CLUSTER_TOLERANCE_BY_TYPE: Record<'kick' | 'tom' | 'snare', number> = {
  kick: 0.12,
  snare: 0.1,
  tom: 0.07,
};
const SNARE_OVERTONE_MIN_RATIO = 1.45;
const SNARE_OVERTONE_MAX_RATIO = 2.2;
const SNARE_OVERTONE_MAX_COUNT_RATIO = 0.35;
const ONE_OFF_PRUNE_MIN_VALID_HITS = 6;
const ONE_OFF_KEEP_MIN_CONFIDENCE = 0.78;

const ACCOMPANIMENT_RATIO_THRESHOLD = 0.12;
const ACCOMPANIMENT_MIN_FLOOR_RMS = 0.003;
const ACCOMPANIMENT_NOTICE =
  '반주 또는 배경 소음이 강해 추정 주파수에 오차가 있을 수 있습니다. 드럼 단독 구간을 사용하면 정확도가 높아집니다.';

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

interface BandSpec {
  name: 'mid' | 'high';
  lowHz: number;
  highHz: number;
}

const BODY_BANDS: readonly BandSpec[] = [
  { name: 'mid', lowHz: 85, highHz: 230 },
  { name: 'high', lowHz: 160, highHz: 450 },
];

interface ValidHit {
  drumType: 'kick' | 'tom' | 'snare';
  hz: number;
  confidence: number;
  timestampSec: number;
}

interface KickDetectionMeta {
  onsetSample: number;
  hz: number;
  rms: number;
}

interface HitCluster {
  drumType: 'kick' | 'tom' | 'snare';
  frequencies: number[];
  confidences: number[];
  timestamps: number[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function computePercentile(sortedAscending: readonly number[], percentile: number): number {
  if (sortedAscending.length === 0) {
    return 0;
  }
  const index = clamp(
    Math.ceil(sortedAscending.length * percentile) - 1,
    0,
    sortedAscending.length - 1,
  );
  return sortedAscending[index];
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function computeRms(samples: Float32Array, start: number, end: number): number {
  const count = end - start;
  if (count <= 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / count);
}

function designBiquad(
  sampleRate: number,
  type: 'highpass' | 'lowpass',
  cutoffHz: number,
): BiquadCoeffs {
  const nyquist = sampleRate * 0.5;
  const safeCutoff = clamp(cutoffHz, 10, nyquist * 0.9);
  const omega = (2 * Math.PI * safeCutoff) / sampleRate;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const alpha = sinW / (2 * BUTTERWORTH_Q);

  let b0: number;
  let b1: number;
  let b2: number;
  if (type === 'highpass') {
    b0 = (1 + cosW) * 0.5;
    b1 = -(1 + cosW);
    b2 = (1 + cosW) * 0.5;
  } else {
    b0 = (1 - cosW) * 0.5;
    b1 = 1 - cosW;
    b2 = (1 - cosW) * 0.5;
  }

  const a0 = 1 + alpha;
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBiquad(input: Float32Array, coeffs: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  const { b0, b1, b2, a1, a2 } = coeffs;
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

function applyBandpass(
  input: Float32Array,
  sampleRate: number,
  lowHz: number,
  highHz: number,
): Float32Array {
  const maxCutoff = sampleRate * 0.45;
  const safeLow = clamp(lowHz, 15, maxCutoff - 20);
  const safeHigh = clamp(highHz, safeLow + 20, maxCutoff);
  const hp = runBiquad(input, designBiquad(sampleRate, 'highpass', safeLow));
  return runBiquad(hp, designBiquad(sampleRate, 'lowpass', safeHigh));
}

function windowedDtftPower(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
): number {
  const n = samples.length;
  if (n < 2) {
    return 0;
  }
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const cosStep = Math.cos(omega);
  const sinStep = Math.sin(omega);
  const hannStep = (2 * Math.PI) / (n - 1);

  let cosVal = 1;
  let sinVal = 0;
  let re = 0;
  let im = 0;

  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos(hannStep * i));
    const x = samples[i] * w;
    re += x * cosVal;
    im -= x * sinVal;

    const nextCos = cosVal * cosStep - sinVal * sinStep;
    const nextSin = sinVal * cosStep + cosVal * sinStep;
    cosVal = nextCos;
    sinVal = nextSin;
  }

  return re * re + im * im;
}

/**
 * Verifies that the detected kick frequency carries genuine low-band fundamental power
 * rather than being a phantom subharmonic of an out-of-band tom (e.g. 120 Hz -> 60 Hz)
 * or snare (e.g. 200 Hz -> 66.7 Hz) leaking through the 105 Hz lowpass skirt.
 */
function hasTrueLowFundamental(
  resonance: Float32Array,
  sampleRate: number,
  freqHz: number,
): boolean {
  const nyquistGuard = sampleRate * 0.45;
  let fundamentalPower = 0;
  for (const scale of [0.93, 0.965, 1.0, 1.035, 1.07]) {
    const f = freqHz * scale;
    if (f >= 20 && f < nyquistGuard) {
      const p = windowedDtftPower(resonance, sampleRate, f);
      if (p > fundamentalPower) {
        fundamentalPower = p;
      }
    }
  }
  if (fundamentalPower <= 0) {
    return false;
  }

  let maxHarmonicPower = 0;
  for (const mult of [2, 3, 4]) {
    const harmonicHz = freqHz * mult;
    if (harmonicHz < nyquistGuard) {
      const p = windowedDtftPower(resonance, sampleRate, harmonicHz);
      if (p > maxHarmonicPower) {
        maxHarmonicPower = p;
      }
    }
  }

  return fundamentalPower >= maxHarmonicPower * KICK_SUBHARMONIC_POWER_RATIO;
}

function detectStrongAccompaniment(centered: Float32Array, sampleRate: number): boolean {
  const hopSamples = Math.max(64, Math.round((sampleRate * BLOCK_MS) / 1000));
  const numBlocks = Math.floor(centered.length / hopSamples);
  if (numBlocks < 3) {
    return false;
  }

  const fullBlockRms = new Float32Array(numBlocks);
  for (let b = 0; b < numBlocks; b++) {
    const start = b * hopSamples;
    fullBlockRms[b] = computeRms(centered, start, start + hopSamples);
  }
  const sortedFullRms = Array.from(fullBlockRms).sort((a, b) => a - b);
  const fullP30 = computePercentile(sortedFullRms, 0.3);
  const fullP95 = computePercentile(sortedFullRms, 0.95);
  return (
    fullP95 > 1e-4 &&
    fullP30 > ACCOMPANIMENT_MIN_FLOOR_RMS &&
    fullP30 / fullP95 >= ACCOMPANIMENT_RATIO_THRESHOLD
  );
}

function detectSignalOnsets(
  signal: Float32Array,
  sampleRate: number,
  minIntervalMs: number,
): {
  onsets: number[];
  p95Rms: number;
  maxBlockRms: number;
} {
  const hopSamples = Math.max(64, Math.round((sampleRate * BLOCK_MS) / 1000));
  const numBlocks = Math.floor(signal.length / hopSamples);
  if (numBlocks < 3) {
    return { onsets: [], p95Rms: 0, maxBlockRms: 0 };
  }

  const blockRms = new Float32Array(numBlocks);
  const flux = new Float32Array(numBlocks);
  let maxBlockRms = 0;
  for (let b = 0; b < numBlocks; b++) {
    const start = b * hopSamples;
    const rms = computeRms(signal, start, start + hopSamples);
    blockRms[b] = rms;
    if (rms > maxBlockRms) {
      maxBlockRms = rms;
    }
    flux[b] = b > 0 ? Math.max(0, rms - blockRms[b - 1]) : 0;
  }

  const sortedRms = Array.from(blockRms).sort((a, b) => a - b);
  const p30 = computePercentile(sortedRms, 0.3);
  const p95 = computePercentile(sortedRms, 0.95);

  const globalFloor = Math.max(p30, 1e-4);
  const minPeakRms = Math.max(p95 * 0.04, 0.003);
  const minIntervalSamples = Math.round((sampleRate * minIntervalMs) / 1000);
  const medianRadius = 15; // ±150ms local window

  const onsets: number[] = [];
  let lastOnsetSample = -minIntervalSamples;

  for (let b = 1; b < numBlocks; b++) {
    const rms = blockRms[b];
    if (rms < minPeakRms || flux[b] <= 0) {
      continue;
    }

    const winStart = Math.max(0, b - medianRadius);
    const winEnd = Math.min(numBlocks - 1, b + medianRadius);
    const localRmsWindow: number[] = [];
    const localFluxWindow: number[] = [];
    for (let k = winStart; k <= winEnd; k++) {
      localRmsWindow.push(blockRms[k]);
      localFluxWindow.push(flux[k]);
    }
    const localMedianRms = computeMedian(localRmsWindow);
    const localMedianFlux = computeMedian(localFluxWindow);
    const referenceFloor = Math.max(localMedianRms, globalFloor);

    const isAboveLocalFloor = rms >= referenceFloor * 1.7;
    const isSharpRise =
      rms >= blockRms[b - 1] * 1.3 ||
      flux[b] >= Math.max(localMedianFlux, 0.0005) * 2.5;

    if (!isAboveLocalFloor || !isSharpRise) {
      continue;
    }

    // Refine onset sample to the attack edge within [b-1, b+1) blocks
    const refineStart = Math.max(0, (b - 1) * hopSamples);
    const refineEnd = Math.min(signal.length, (b + 1) * hopSamples);
    let localPeak = 0;
    for (let i = refineStart; i < refineEnd; i++) {
      const a = Math.abs(signal[i]);
      if (a > localPeak) {
        localPeak = a;
      }
    }

    let onsetSample = b * hopSamples;
    const edgeThreshold = localPeak * 0.25;
    if (edgeThreshold > 0) {
      for (let i = refineStart; i < refineEnd; i++) {
        if (Math.abs(signal[i]) >= edgeThreshold) {
          onsetSample = i;
          break;
        }
      }
    }

    if (onsetSample - lastOnsetSample < minIntervalSamples) {
      continue;
    }

    onsets.push(onsetSample);
    lastOnsetSample = onsetSample;
  }

  return { onsets, p95Rms: p95, maxBlockRms };
}

function countMergedUniqueOnsets(
  onsetsA: readonly number[],
  onsetsB: readonly number[],
  mergeWindowSamples: number,
): number {
  const combined = [...onsetsA, ...onsetsB].sort((a, b) => a - b);
  if (combined.length === 0) {
    return 0;
  }
  let uniqueCount = 1;
  let anchorSample = combined[0];
  for (let i = 1; i < combined.length; i++) {
    if (combined[i] - anchorSample > mergeWindowSamples) {
      uniqueCount++;
      anchorSample = combined[i];
    }
  }
  return uniqueCount;
}

function classifyDrumType(frequencyHz: number, wireRatio: number): 'kick' | 'tom' | 'snare' {
  if (frequencyHz < 85) {
    return 'kick';
  }
  if (
    frequencyHz >= 130 &&
    wireRatio >= MIN_SNARE_WIRE_RATIO &&
    wireRatio <= MAX_SNARE_WIRE_RATIO
  ) {
    return 'snare';
  }
  return 'tom';
}

function computeMeanConfidence(cluster: HitCluster): number {
  if (cluster.confidences.length === 0) {
    return 0;
  }
  return cluster.confidences.reduce((sum, c) => sum + c, 0) / cluster.confidences.length;
}

function clusterHits(hits: readonly ValidHit[]): HitCluster[] {
  const clusters: HitCluster[] = [];

  for (const hit of hits) {
    const tolerance = CLUSTER_TOLERANCE_BY_TYPE[hit.drumType];
    let bestCluster: HitCluster | null = null;
    let bestRelDiff = Infinity;

    for (const cluster of clusters) {
      if (cluster.drumType !== hit.drumType) {
        continue;
      }
      const centerHz = computeMedian(cluster.frequencies);
      const relDiff = Math.abs(hit.hz - centerHz) / centerHz;
      if (relDiff <= tolerance && relDiff < bestRelDiff) {
        bestRelDiff = relDiff;
        bestCluster = cluster;
      }
    }

    if (bestCluster) {
      bestCluster.frequencies.push(hit.hz);
      bestCluster.confidences.push(hit.confidence);
      bestCluster.timestamps.push(hit.timestampSec);
    } else {
      clusters.push({
        drumType: hit.drumType,
        frequencies: [hit.hz],
        confidences: [hit.confidence],
        timestamps: [hit.timestampSec],
      });
    }
  }

  // Merge any same-type clusters whose final medians ended up within drum-specific tolerance
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length && !merged; i++) {
      const tolerance = CLUSTER_TOLERANCE_BY_TYPE[clusters[i].drumType];
      for (let j = i + 1; j < clusters.length; j++) {
        if (clusters[i].drumType !== clusters[j].drumType) {
          continue;
        }
        const medI = computeMedian(clusters[i].frequencies);
        const medJ = computeMedian(clusters[j].frequencies);
        const relDiff = Math.abs(medI - medJ) / Math.min(medI, medJ);
        if (relDiff <= tolerance) {
          clusters[i].frequencies.push(...clusters[j].frequencies);
          clusters[i].confidences.push(...clusters[j].confidences);
          clusters[i].timestamps.push(...clusters[j].timestamps);
          clusters.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }

  // Prune snare overtone outlier clusters (1.45x ~ 2.2x of dominant primary snare with <= 35% hit count)
  let filtered = clusters;
  const snareClusters = filtered.filter((c) => c.drumType === 'snare');
  if (snareClusters.length >= 2) {
    const primarySnare = [...snareClusters].sort((a, b) => {
      if (b.frequencies.length !== a.frequencies.length) {
        return b.frequencies.length - a.frequencies.length;
      }
      const confDiff = computeMeanConfidence(b) - computeMeanConfidence(a);
      if (Math.abs(confDiff) > 1e-6) {
        return confDiff;
      }
      return computeMedian(a.frequencies) - computeMedian(b.frequencies);
    })[0];

    const primaryCount = primarySnare.frequencies.length;
    if (primaryCount >= 2) {
      const primaryHz = computeMedian(primarySnare.frequencies);
      filtered = filtered.filter((cluster) => {
        if (cluster.drumType !== 'snare' || cluster === primarySnare) {
          return true;
        }
        const ratio = computeMedian(cluster.frequencies) / primaryHz;
        const isOvertoneBand =
          ratio >= SNARE_OVERTONE_MIN_RATIO && ratio <= SNARE_OVERTONE_MAX_RATIO;
        const isMinorCount = cluster.frequencies.length <= primaryCount * SNARE_OVERTONE_MAX_COUNT_RATIO;
        return !(isOvertoneBand && isMinorCount);
      });
    }
  }

  // Prune 1-hit artifact clusters when the recording has enough valid hits (>= 6)
  if (hits.length >= ONE_OFF_PRUNE_MIN_VALID_HITS) {
    const hasPrimaryByType: Record<'kick' | 'tom' | 'snare', boolean> = {
      kick: false,
      tom: false,
      snare: false,
    };
    const countByType: Record<'kick' | 'tom' | 'snare', number> = {
      kick: 0,
      tom: 0,
      snare: 0,
    };
    for (const cluster of filtered) {
      countByType[cluster.drumType]++;
      if (cluster.frequencies.length >= 2) {
        hasPrimaryByType[cluster.drumType] = true;
      }
    }

    filtered = filtered.filter((cluster) => {
      if (cluster.frequencies.length >= 2) {
        return true;
      }
      if (hasPrimaryByType[cluster.drumType]) {
        return false;
      }
      // Preserve a single unique high-confidence hit for an otherwise unrepresented drum type (e.g. solo tom hit)
      const isUniqueOfType = countByType[cluster.drumType] === 1;
      const confidence = computeMeanConfidence(cluster);
      return isUniqueOfType && confidence >= ONE_OFF_KEEP_MIN_CONFIDENCE;
    });
  }

  return filtered;
}

function analyzeKickPipeline(
  centered: Float32Array,
  sampleRate: number,
): {
  onsets: number[];
  hits: ValidHit[];
  meta: KickDetectionMeta[];
} {
  // Pipeline A: 30~105 Hz bandpass + extra 105 Hz lowpass (4th-order LP attenuation)
  const kickBand = applyBandpass(centered, sampleRate, KICK_BAND_LOW_HZ, KICK_BAND_HIGH_HZ);
  const kickSignal = runBiquad(
    kickBand,
    designBiquad(sampleRate, 'lowpass', Math.min(KICK_BAND_HIGH_HZ, sampleRate * 0.45)),
  );

  const { onsets, p95Rms, maxBlockRms } = detectSignalOnsets(
    kickSignal,
    sampleRate,
    KICK_MIN_ONSET_INTERVAL_MS,
  );

  const settleSamples = Math.round((sampleRate * KICK_SETTLE_MS) / 1000);
  const resonanceSamples = Math.round((sampleRate * KICK_RESONANCE_MS) / 1000);
  const minResonanceSamples = Math.round((sampleRate * KICK_MIN_RESONANCE_MS) / 1000);
  const kickTopRms = Math.max(p95Rms, maxBlockRms * 0.55);
  const minKickResonanceRms = Math.max(
    kickTopRms * KICK_TOP_RMS_RATIO,
    KICK_MIN_ABS_RESONANCE_RMS,
  );

  const hits: ValidHit[] = [];
  const meta: KickDetectionMeta[] = [];

  for (const onsetSample of onsets) {
    const resStart = onsetSample + settleSamples;
    const resEnd = Math.min(kickSignal.length, resStart + resonanceSamples);
    if (resEnd - resStart < minResonanceSamples) {
      continue;
    }

    const kickResonance = kickSignal.subarray(resStart, resEnd);
    const kickResRms = computeRms(kickResonance, 0, kickResonance.length);
    if (kickResRms < minKickResonanceRms) {
      continue;
    }

    // No cymbal high-frequency guard and no strict 8% pitch-drift guard for kicks:
    // allows simultaneous kick+crash strikes and short muted rock kicks with natural pitch drop.
    const pitch = detectDrumPitch(kickResonance, sampleRate, {
      minHz: KICK_DETECT_MIN_HZ,
      maxHz: KICK_DETECT_MAX_HZ,
    });

    if (
      !pitch ||
      pitch.confidence < KICK_MIN_CONFIDENCE ||
      pitch.frequencyHz < KICK_MIN_HZ ||
      pitch.frequencyHz >= KICK_MAX_HZ
    ) {
      continue;
    }

    if (!hasTrueLowFundamental(kickResonance, sampleRate, pitch.frequencyHz)) {
      continue;
    }

    hits.push({
      drumType: 'kick',
      hz: pitch.frequencyHz,
      confidence: pitch.confidence,
      timestampSec: roundToTwoDecimals(onsetSample / sampleRate),
    });
    meta.push({
      onsetSample,
      hz: pitch.frequencyHz,
      rms: kickResRms,
    });
  }

  return { onsets, hits, meta };
}

function analyzeMidHighPipeline(
  centered: Float32Array,
  sampleRate: number,
  kickMeta: readonly KickDetectionMeta[],
  mergeWindowSamples: number,
): {
  onsets: number[];
  hits: ValidHit[];
  tomMeta: Array<{ onsetSample: number; hz: number }>;
} {
  // Pipeline B: 95~500 Hz snare/tom body band (cascaded 500 Hz LP for strong cymbal rejection)
  const midHighBand = applyBandpass(
    centered,
    sampleRate,
    MID_HIGH_ONSET_LOW_HZ,
    MID_HIGH_ONSET_HIGH_HZ,
  );
  const midHighSignal = runBiquad(
    midHighBand,
    designBiquad(sampleRate, 'lowpass', Math.min(MID_HIGH_ONSET_HIGH_HZ, sampleRate * 0.45)),
  );

  const { onsets } = detectSignalOnsets(
    midHighSignal,
    sampleRate,
    MID_HIGH_MIN_ONSET_INTERVAL_MS,
  );

  const settleSamples = Math.round((sampleRate * SETTLE_MS) / 1000);
  const resonanceSamples = Math.round((sampleRate * RESONANCE_MS) / 1000);
  const minResonanceSamples = Math.round((sampleRate * MIN_RESONANCE_MS) / 1000);
  const minStabilitySamples = Math.round((sampleRate * MIN_STABILITY_RESONANCE_MS) / 1000);
  const hp90Coeffs = designBiquad(
    sampleRate,
    'highpass',
    Math.min(MID_HIGH_TOTAL_HP_HZ, sampleRate * 0.45),
  );

  const hits: ValidHit[] = [];
  const tomMeta: Array<{ onsetSample: number; hz: number }> = [];

  for (const onsetSample of onsets) {
    const resStart = onsetSample + settleSamples;
    const resEnd = Math.min(centered.length, resStart + resonanceSamples);
    if (resEnd - resStart < minResonanceSamples) {
      continue;
    }

    // Feed onset..resEnd through each band filter so transient filter settling happens before resStart
    const segment = centered.subarray(onsetSample, resEnd);

    // Compute totalResonanceRms after 90 Hz highpass so a simultaneous 60 Hz kick
    // does not deflate bodyEnergyRatio and discard a simultaneous snare/tom strike.
    const hp90Stage1 = runBiquad(segment, hp90Coeffs);
    const hp90Stage2 = runBiquad(hp90Stage1, hp90Coeffs);
    const hp90Resonance = hp90Stage2.subarray(settleSamples);
    const totalResonanceRms = computeRms(hp90Resonance, 0, hp90Resonance.length);
    if (totalResonanceRms < 1e-5) {
      continue;
    }

    const bandOutputs = BODY_BANDS.map((band) => {
      let filtered = applyBandpass(segment, sampleRate, band.lowHz, band.highHz);
      if (band.name === 'mid') {
        filtered = runBiquad(
          filtered,
          designBiquad(sampleRate, 'highpass', Math.min(band.lowHz, sampleRate * 0.45)),
        );
      }
      const resonance = filtered.subarray(settleSamples);
      const rms = computeRms(resonance, 0, resonance.length);
      return { band, resonance, rms };
    });

    const wireFiltered = applyBandpass(
      segment,
      sampleRate,
      1500,
      Math.min(8000, sampleRate * 0.45),
    );
    const wireResonance = wireFiltered.subarray(settleSamples);
    const wireRms = computeRms(wireResonance, 0, wireResonance.length);

    let cymbalUltraHighRms = 0;
    const ultraHighMaxHz = Math.min(14000, sampleRate * 0.45);
    if (ultraHighMaxHz > 5100) {
      const ultraHighFiltered = applyBandpass(segment, sampleRate, 5000, ultraHighMaxHz);
      const ultraHighResonance = ultraHighFiltered.subarray(settleSamples);
      cymbalUltraHighRms = computeRms(ultraHighResonance, 0, ultraHighResonance.length);
    }

    // Rank body bands by energy; evaluate dominant band first (and fallback to 2nd band for boundary pitches)
    const rankedBands = [...bandOutputs].sort((a, b) => b.rms - a.rms);
    const dominantBodyRms = rankedBands[0]?.rms ?? 0;
    if (dominantBodyRms < 1e-5) {
      continue;
    }

    // Reject cymbals and metallic non-drum transients before pitch estimation
    const bodyEnergyRatio = dominantBodyRms / totalResonanceRms;
    const wireRatio = wireRms / dominantBodyRms;
    const cymbalUltraHighRatio = cymbalUltraHighRms / dominantBodyRms;
    if (
      bodyEnergyRatio < MIN_BODY_ENERGY_RATIO ||
      wireRatio > MAX_SNARE_WIRE_RATIO ||
      cymbalUltraHighRatio > MAX_CYMBAL_ULTRA_HIGH_RATIO
    ) {
      continue;
    }

    let bestPitch: PitchDetectionResult | null = null;
    let bestBand: (typeof rankedBands)[number] | null = null;

    for (let i = 0; i < Math.min(2, rankedBands.length); i++) {
      const candidateBand = rankedBands[i];
      if (i > 0 && candidateBand.rms < dominantBodyRms * 0.35) {
        break;
      }
      const detected = detectDrumPitch(candidateBand.resonance, sampleRate, {
        minHz: Math.max(26, candidateBand.band.lowHz * 0.9),
        maxHz: Math.min(560, candidateBand.band.highHz * 1.1),
      });
      if (!detected) {
        continue;
      }
      if (!bestPitch || detected.confidence > bestPitch.confidence) {
        bestPitch = detected;
        bestBand = candidateBand;
      }
      if (bestPitch.confidence >= 0.75) {
        break;
      }
    }

    if (
      !bestPitch ||
      !bestBand ||
      bestPitch.confidence < MIN_VALID_CONFIDENCE ||
      bestPitch.frequencyHz < MID_HIGH_MIN_HZ ||
      bestPitch.frequencyHz > MAX_DRUM_HZ
    ) {
      continue;
    }

    // Temporal pitch stability guard on overlapping 70% subwindows when window >= 90ms
    if (bestBand.resonance.length >= minStabilitySamples) {
      const subLen = Math.round(bestBand.resonance.length * STABILITY_SUBWINDOW_RATIO);
      const minCyclesSamples = Math.ceil((sampleRate / bestPitch.frequencyHz) * 2.2);
      if (subLen >= minCyclesSamples) {
        const subOptions = {
          minHz: Math.max(26, bestBand.band.lowHz * 0.9),
          maxHz: Math.min(560, bestBand.band.highHz * 1.1),
        };
        const firstPitch = detectDrumPitch(
          bestBand.resonance.subarray(0, subLen),
          sampleRate,
          subOptions,
        );
        const secondPitch = detectDrumPitch(
          bestBand.resonance.subarray(bestBand.resonance.length - subLen),
          sampleRate,
          subOptions,
        );
        if (!firstPitch || !secondPitch) {
          continue;
        }
        const pitchDriftRatio =
          Math.abs(firstPitch.frequencyHz - secondPitch.frequencyHz) / bestPitch.frequencyHz;
        if (pitchDriftRatio > MAX_PITCH_DRIFT_RATIO) {
          continue;
        }
      }
    }

    const drumType = classifyDrumType(bestPitch.frequencyHz, wireRatio);
    if (drumType === 'kick') {
      continue;
    }

    // Suppress weak kick membrane overtones (e.g. 1.59x / 2.14x of a solo kick) that
    // coincide with a stronger kick onset and would otherwise appear as phantom tom hits.
    if (drumType === 'tom') {
      const coincidentKick = kickMeta.find(
        (k) => Math.abs(k.onsetSample - onsetSample) <= mergeWindowSamples,
      );
      if (coincidentKick && dominantBodyRms < coincidentKick.rms * KICK_COINCIDENT_TOM_MIN_RMS_RATIO) {
        continue;
      }
    }

    hits.push({
      drumType,
      hz: bestPitch.frequencyHz,
      confidence: bestPitch.confidence,
      timestampSec: roundToTwoDecimals(onsetSample / sampleRate),
    });
    if (drumType === 'tom') {
      tomMeta.push({ onsetSample, hz: bestPitch.frequencyHz });
    }
  }

  return { onsets, hits, tomMeta };
}

/**
 * Offline drum audio frequency analyzer (DOM/WebAudio-independent pure TypeScript).
 * Uses dual pipelines: Pipeline A (30~105 Hz low-band kick dedicated) and
 * Pipeline B (95~500 Hz mid/high-band snare & tom dedicated) so simultaneous
 * kick+cymbal/snare strikes and short muted kicks are accurately isolated and clustered.
 */
export function analyzeDrumAudio(
  samples: Float32Array,
  sampleRate: number,
  options: AudioAnalysisOptions = {},
): AudioAnalysisResult {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || samples.length === 0) {
    return {
      durationSec: 0,
      totalOnsets: 0,
      validHitCount: 0,
      hasStrongAccompaniment: false,
      accompanimentNotice: null,
      candidates: [],
    };
  }

  const maxDurationSec =
    typeof options.maxDurationSec === 'number' &&
    Number.isFinite(options.maxDurationSec) &&
    options.maxDurationSec > 0
      ? options.maxDurationSec
      : DEFAULT_MAX_DURATION_SEC;

  const maxSamples = Math.min(samples.length, Math.round(sampleRate * maxDurationSec));
  if (maxSamples === 0) {
    return {
      durationSec: 0,
      totalOnsets: 0,
      validHitCount: 0,
      hasStrongAccompaniment: false,
      accompanimentNotice: null,
      candidates: [],
    };
  }

  const durationSec = roundToTwoDecimals(maxSamples / sampleRate);

  // DC offset removal & finite sanitization
  let mean = 0;
  for (let i = 0; i < maxSamples; i++) {
    const v = samples[i];
    if (Number.isFinite(v)) {
      mean += v;
    }
  }
  mean /= maxSamples;

  const centered = new Float32Array(maxSamples);
  let peakAbs = 0;
  for (let i = 0; i < maxSamples; i++) {
    const v = samples[i];
    const c = Number.isFinite(v) ? v - mean : 0;
    centered[i] = c;
    const absC = Math.abs(c);
    if (absC > peakAbs) {
      peakAbs = absC;
    }
  }

  if (peakAbs < MIN_ACTIVE_PEAK) {
    return {
      durationSec,
      totalOnsets: 0,
      validHitCount: 0,
      hasStrongAccompaniment: false,
      accompanimentNotice: null,
      candidates: [],
    };
  }

  if (peakAbs < NORMALIZE_TARGET_PEAK) {
    const gain = Math.min(MAX_NORMALIZE_GAIN, NORMALIZE_TARGET_PEAK / peakAbs);
    for (let i = 0; i < maxSamples; i++) {
      centered[i] *= gain;
    }
  }

  const hasStrongAccompaniment = detectStrongAccompaniment(centered, sampleRate);
  const mergeWindowSamples = Math.round((sampleRate * ONSET_MERGE_WINDOW_MS) / 1000);

  const kickResult = analyzeKickPipeline(centered, sampleRate);
  const midHighResult = analyzeMidHighPipeline(
    centered,
    sampleRate,
    kickResult.meta,
    mergeWindowSamples,
  );

  const totalOnsets = countMergedUniqueOnsets(
    kickResult.onsets,
    midHighResult.onsets,
    mergeWindowSamples,
  );
  // Deduplicate single strikes in the 85~95 Hz boundary (e.g. floor tom) detected by both pipelines
  const dedupedKickHits = kickResult.hits.filter((_, idx) => {
    const kickMetaItem = kickResult.meta[idx];
    if (kickMetaItem.hz < MID_HIGH_MIN_HZ) {
      return true;
    }
    return !midHighResult.tomMeta.some(
      (tom) =>
        Math.abs(tom.onsetSample - kickMetaItem.onsetSample) <= mergeWindowSamples &&
        Math.abs(tom.hz - kickMetaItem.hz) / kickMetaItem.hz <= 0.12,
    );
  });
  const validHits: ValidHit[] = [...dedupedKickHits, ...midHighResult.hits];

  const clusters = clusterHits(validHits);

  const rankedClusters = clusters
    .map((cluster) => {
      const estimatedHz = roundToOneDecimal(computeMedian(cluster.frequencies));
      const meanConfidence =
        cluster.confidences.reduce((sum, c) => sum + c, 0) / cluster.confidences.length;
      const confidence = roundToTwoDecimals(meanConfidence);
      const timestamps = [...cluster.timestamps]
        .sort((a, b) => a - b)
        .slice(0, MAX_SAMPLE_TIMESTAMPS);
      return {
        drumType: cluster.drumType,
        estimatedHz,
        hitCount: cluster.frequencies.length,
        confidence,
        sampleTimestampsSec: timestamps,
      };
    })
    .sort((a, b) => {
      if (b.hitCount !== a.hitCount) {
        return b.hitCount - a.hitCount;
      }
      if (b.confidence !== a.confidence) {
        return b.confidence - a.confidence;
      }
      return a.estimatedHz - b.estimatedHz;
    })
    .slice(0, MAX_CANDIDATES);

  const typeTotals: Record<'kick' | 'tom' | 'snare', number> = {
    kick: 0,
    tom: 0,
    snare: 0,
  };
  for (const item of rankedClusters) {
    typeTotals[item.drumType]++;
  }

  const typeCounters: Record<'kick' | 'tom' | 'snare', number> = {
    kick: 0,
    tom: 0,
    snare: 0,
  };

  const candidates: DetectedDrumCandidate[] = rankedClusters.map((item, idx) => {
    typeCounters[item.drumType]++;
    const seq = typeCounters[item.drumType];
    const totalOfType = typeTotals[item.drumType];

    let suggestedLabel: string;
    if (item.drumType === 'kick') {
      suggestedLabel = totalOfType === 1 ? '킥' : `킥 ${seq}`;
    } else if (item.drumType === 'snare') {
      suggestedLabel = totalOfType === 1 ? '스네어' : `스네어 ${seq}`;
    } else if (totalOfType === 1) {
      suggestedLabel = item.estimatedHz < 105 ? '플로어탐' : '랙탐';
    } else {
      suggestedLabel = `탐 ${seq}`;
    }

    const candidate: DetectedDrumCandidate = {
      id: `candidate-${item.drumType}-${idx + 1}`,
      suggestedLabel,
      drumType: item.drumType,
      estimatedHz: item.estimatedHz,
      noteLabel: frequencyToNote(item.estimatedHz).label,
      hitCount: item.hitCount,
      confidence: item.confidence,
      sampleTimestampsSec: item.sampleTimestampsSec,
    };

    if (item.drumType === 'snare') {
      candidate.suggestedBatterHz = clamp(
        Math.round(item.estimatedHz * 1.25),
        MIN_DRUM_HZ,
        MAX_DRUM_HZ,
      );
      candidate.suggestedResoHz = clamp(
        Math.round(item.estimatedHz * 1.85),
        MIN_DRUM_HZ,
        MAX_DRUM_HZ,
      );
    }

    return candidate;
  });

  return {
    durationSec,
    totalOnsets,
    validHitCount: validHits.length,
    hasStrongAccompaniment,
    accompanimentNotice: hasStrongAccompaniment ? ACCOMPANIMENT_NOTICE : null,
    candidates,
  };
}
