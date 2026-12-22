export interface PitchDetectionOptions {
  minHz?: number;
  maxHz?: number;
  threshold?: number;
}

export interface PitchDetectionResult {
  frequencyHz: number;
  confidence: number;
}

export interface SpectralPeak {
  frequencyHz: number;
  relativeAmplitude: number;
  ratioToFundamental: number;
}

export interface SpectralPeakOptions {
  minHz?: number;
  maxHz?: number;
  maxPeaks?: number;
  minPeakSpacingHz?: number;
  minRelativeAmplitude?: number;
}

const DEFAULT_MIN_HZ = 35;
const DEFAULT_MAX_HZ = 600;
const DEFAULT_THRESHOLD = 0.25;
const MIN_SIGNAL_RMS = 1e-6;
const GOLDEN_RATIO_CONJ = 0.6180339887498949;
const DEFAULT_PEAK_MIN_HZ = 30;
const DEFAULT_PEAK_MAX_HZ = 900;
const DEFAULT_MAX_PEAKS = 3;
const DEFAULT_MIN_PEAK_SPACING_HZ = 18;
const DEFAULT_MIN_RELATIVE_AMPLITUDE = 0.12;

/**
 * Evaluates squared magnitude of the Hann-windowed DTFT at an arbitrary frequency.
 * Hann window sidelobes (< -44 dB at >= 3 bins) isolate the fundamental from
 * inharmonic circular-membrane overtones (1.59x, 2.14x).
 */
function windowedDtftPower(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
): number {
  const n = samples.length;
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
 * Refines YIN's coarse fundamental estimate using golden-section search on the
 * Hann-windowed DTFT power within ±3.5% of yinHz to eliminate inharmonic overtone pull.
 */
function refineFundamentalViaDtft(
  samples: Float32Array,
  sampleRate: number,
  yinHz: number,
  minHz: number,
  maxHz: number,
): number {
  let a = Math.max(minHz, yinHz * 0.965);
  let b = Math.min(maxHz, yinHz * 1.035);
  if (b - a < 0.05) {
    return yinHz;
  }

  let c = b - GOLDEN_RATIO_CONJ * (b - a);
  let d = a + GOLDEN_RATIO_CONJ * (b - a);
  let fc = windowedDtftPower(samples, sampleRate, c);
  let fd = windowedDtftPower(samples, sampleRate, d);

  for (let iter = 0; iter < 16; iter++) {
    if (fc > fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - GOLDEN_RATIO_CONJ * (b - a);
      fc = windowedDtftPower(samples, sampleRate, c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + GOLDEN_RATIO_CONJ * (b - a);
      fd = windowedDtftPower(samples, sampleRate, d);
    }
  }

  const refinedHz = (a + b) * 0.5;
  const yinPower = windowedDtftPower(samples, sampleRate, yinHz);
  const refinedPower = windowedDtftPower(samples, sampleRate, refinedHz);

  // Only adopt refinement if it strictly improves or matches spectral peak energy
  return refinedPower >= yinPower ? refinedHz : yinHz;
}

/**
 * Drum-fundamental specialized YIN (CMNDF) pitch detector with parabolic interpolation
 * and subharmonic octave-halving guard to resist inharmonic membrane overtones.
 */
export function detectDrumPitch(
  samples: Float32Array,
  sampleRate: number,
  options: PitchDetectionOptions = {},
): PitchDetectionResult | null {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null;
  }

  const length = samples.length;
  if (length < 64) {
    return null;
  }

  const minHz = Math.max(20, options.minHz ?? DEFAULT_MIN_HZ);
  const maxHz = Math.min(sampleRate * 0.45, options.maxHz ?? DEFAULT_MAX_HZ);
  if (maxHz <= minHz) {
    return null;
  }

  const threshold = Math.max(0.02, Math.min(0.5, options.threshold ?? DEFAULT_THRESHOLD));

  // Remove DC offset and verify signal energy
  let mean = 0;
  for (let i = 0; i < length; i++) {
    mean += samples[i];
  }
  mean /= length;

  const centered = new Float32Array(length);
  let sumSq = 0;
  for (let i = 0; i < length; i++) {
    const v = samples[i] - mean;
    centered[i] = v;
    sumSq += v * v;
  }

  const rms = Math.sqrt(sumSq / length);
  if (!Number.isFinite(rms) || rms < MIN_SIGNAL_RMS) {
    return null;
  }

  const integrationWindow = Math.floor(length / 2);
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  const tauMax = Math.min(Math.ceil(sampleRate / minHz), length - integrationWindow - 1);

  if (tauMax <= tauMin + 2) {
    return null;
  }

  // Step 1 & 2: Difference function and Cumulative Mean Normalized Difference Function (CMNDF)
  const cmndf = new Float32Array(tauMax + 1);
  cmndf[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let diffSum = 0;
    for (let j = 0; j < integrationWindow; j++) {
      const delta = centered[j] - centered[j + tau];
      diffSum += delta * delta;
    }

    runningSum += diffSum;
    cmndf[tau] = runningSum > 0 ? (diffSum * tau) / runningSum : 1;
  }

  // Step 3: Prefer first deep local minimum below threshold
  let bestTau = -1;
  for (let tau = tauMin; tau < tauMax; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 < tauMax && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  // Fallback for drums with strong inharmonic overtones where true fundamental valley sits slightly above threshold
  const fallbackCeiling = Math.min(0.45, Math.max(threshold * 2.2, 0.38));
  if (bestTau === -1) {
    let globalMinVal = Infinity;
    let globalMinTau = -1;
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (cmndf[tau] < globalMinVal) {
        globalMinVal = cmndf[tau];
        globalMinTau = tau;
      }
    }
    if (globalMinTau === -1 || globalMinVal > fallbackCeiling) {
      return null;
    }
    bestTau = globalMinTau;
  }

  // Subharmonic guard: if inharmonic overtones caused a beat period (~2*T0 or ~3*T0)
  // to dip deeper than T0, promote T0 whenever a clear local minimum exists near bestTau/div
  // and carries stronger actual spectral power than the phantom subharmonic.
  let promoted = true;
  while (promoted) {
    promoted = false;
    const bestVal = cmndf[bestTau];
    const bestPower = windowedDtftPower(centered, sampleRate, sampleRate / bestTau);

    for (const divisor of [2, 3] as const) {
      const targetCenter = bestTau / divisor;
      if (targetCenter < tauMin) {
        continue;
      }

      const searchLow = Math.max(tauMin, Math.floor(targetCenter * 0.88));
      const searchHigh = Math.min(tauMax - 1, Math.ceil(targetCenter * 1.12));
      let localTau = -1;
      let localVal = Infinity;

      for (let t = searchLow; t <= searchHigh; t++) {
        if (cmndf[t] < localVal) {
          localVal = cmndf[t];
          localTau = t;
        }
      }

      if (
        localTau >= tauMin &&
        localTau < tauMax &&
        localVal < 0.45 &&
        cmndf[localTau] <= cmndf[localTau - 1] &&
        cmndf[localTau] <= cmndf[localTau + 1]
      ) {
        const subPower = windowedDtftPower(centered, sampleRate, sampleRate / localTau);
        const bestIsStrongFundamental = bestVal < threshold && bestPower >= subPower * 0.15;
        const shouldPromote = bestIsStrongFundamental
          ? localVal <= bestVal + 0.05 && subPower >= bestPower * 1.5
          : subPower >= bestPower * 1.2 || (bestPower < subPower * 0.15 && localVal < 0.35);

        if (shouldPromote) {
          bestTau = localTau;
          promoted = true;
          break;
        }
      }
    }
  }

  // Step 4: Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  let refinedMin = cmndf[bestTau];

  if (bestTau > 1 && bestTau < tauMax) {
    const y0 = cmndf[bestTau - 1];
    const y1 = cmndf[bestTau];
    const y2 = cmndf[bestTau + 1];
    const denom = 2 * (y0 - 2 * y1 + y2);

    if (Math.abs(denom) > 1e-12) {
      const shift = Math.max(-1, Math.min(1, (y0 - y2) / denom));
      refinedTau = bestTau + shift;
      refinedMin = Math.max(0, y1 - 0.25 * (y0 - y2) * shift);
    }
  }

  const yinHz = sampleRate / refinedTau;
  if (!Number.isFinite(yinHz) || yinHz < minHz * 0.95 || yinHz > maxHz * 1.05) {
    return null;
  }

  const frequencyHz = refineFundamentalViaDtft(centered, sampleRate, yinHz, minHz, maxHz);
  const confidence = Math.max(0, Math.min(1, 1 - refinedMin));
  return {
    frequencyHz,
    confidence,
  };
}

function prewindowedDtftMagnitude(
  windowedSamples: Float32Array,
  sampleRate: number,
  freqHz: number,
): number {
  const n = windowedSamples.length;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const cosStep = Math.cos(omega);
  const sinStep = Math.sin(omega);

  let cosVal = 1;
  let sinVal = 0;
  let re = 0;
  let im = 0;

  for (let i = 0; i < n; i++) {
    const x = windowedSamples[i];
    re += x * cosVal;
    im -= x * sinVal;

    const nextCos = cosVal * cosStep - sinVal * sinStep;
    const nextSin = sinVal * cosStep + cosVal * sinStep;
    cosVal = nextCos;
    sinVal = nextSin;
  }

  return Math.sqrt(re * re + im * im);
}

function nextPowerOfTwo(target: number): number {
  let size = 1024;
  while (size < target && size < 65536) {
    size <<= 1;
  }
  return size;
}

function runRadix2FftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while ((j & bit) !== 0) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;
      const tmpIm = im[i];
      im[i] = im[j];
      im[j] = tmpIm;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let start = 0; start < n; start += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < halfLen; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + halfLen;
        const tRe = wRe * re[oddIdx] - wIm * im[oddIdx];
        const tIm = wRe * im[oddIdx] + wIm * re[oddIdx];

        re[oddIdx] = re[evenIdx] - tRe;
        im[oddIdx] = im[evenIdx] - tIm;
        re[evenIdx] += tRe;
        im[evenIdx] += tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * Extracts the fundamental peak (relativeAmplitude = 1) and up to (maxPeaks - 1) dominant
 * resonance/overtone peaks from a Hann-windowed capture buffer across [30, 900] Hz.
 */
export function extractSpectralPeaks(
  samples: Float32Array,
  sampleRate: number,
  fundamentalHz: number,
  options: SpectralPeakOptions = {},
): SpectralPeak[] {
  if (
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(fundamentalHz) ||
    fundamentalHz <= 0
  ) {
    return [];
  }

  const rawLength = samples.length;
  if (rawLength < 32) {
    return [];
  }

  const minHz = Math.max(20, options.minHz ?? DEFAULT_PEAK_MIN_HZ);
  const maxHz = Math.min(sampleRate * 0.45, options.maxHz ?? DEFAULT_PEAK_MAX_HZ);
  if (maxHz <= minHz) {
    return [];
  }

  const maxPeaks = Math.max(1, Math.floor(options.maxPeaks ?? DEFAULT_MAX_PEAKS));
  const minPeakSpacingHz = Math.max(1, options.minPeakSpacingHz ?? DEFAULT_MIN_PEAK_SPACING_HZ);
  const minRelativeAmplitude = Math.max(
    0.01,
    options.minRelativeAmplitude ?? DEFAULT_MIN_RELATIVE_AMPLITUDE,
  );

  const length = Math.min(rawLength, 65536);
  let mean = 0;
  for (let i = 0; i < length; i++) {
    const s = samples[i];
    if (Number.isFinite(s)) {
      mean += s;
    }
  }
  mean /= length;

  const windowed = new Float32Array(length);
  const hannStep = (2 * Math.PI) / (length - 1);
  let sumSq = 0;
  for (let i = 0; i < length; i++) {
    const raw = Number.isFinite(samples[i]) ? samples[i] - mean : 0;
    sumSq += raw * raw;
    const w = 0.5 * (1 - Math.cos(hannStep * i));
    windowed[i] = raw * w;
  }

  const rms = Math.sqrt(sumSq / length);
  if (!Number.isFinite(rms) || rms < MIN_SIGNAL_RMS) {
    return [];
  }

  const nyquistGuard = sampleRate * 0.45;
  let fundAmp = 0;
  for (const scale of [0.975, 0.99, 1.0, 1.01, 1.025]) {
    const probeHz = fundamentalHz * scale;
    if (probeHz >= 10 && probeHz <= nyquistGuard) {
      const mag = prewindowedDtftMagnitude(windowed, sampleRate, probeHz);
      if (mag > fundAmp) {
        fundAmp = mag;
      }
    }
  }

  if (!Number.isFinite(fundAmp) || fundAmp <= 1e-9) {
    return [];
  }

  const fundamentalPeak: SpectralPeak = {
    frequencyHz: Math.round(fundamentalHz * 10) / 10,
    relativeAmplitude: 1,
    ratioToFundamental: 1,
  };

  if (maxPeaks === 1) {
    return [fundamentalPeak];
  }

  const fftSize = nextPowerOfTwo(Math.max(16384, length * 2));
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let i = 0; i < length; i++) {
    re[i] = windowed[i];
  }
  runRadix2FftInPlace(re, im);

  const halfFft = fftSize >> 1;
  const kStart = Math.max(1, Math.floor((minHz * fftSize) / sampleRate) - 1);
  const kEnd = Math.min(halfFft - 1, Math.ceil((maxHz * fftSize) / sampleRate) + 1);
  if (kEnd - kStart < 2) {
    return [fundamentalPeak];
  }

  const magCount = kEnd - kStart + 1;
  const mags = new Float64Array(magCount);
  for (let k = kStart; k <= kEnd; k++) {
    mags[k - kStart] = Math.hypot(re[k], im[k]);
  }

  const candidates: Array<{ frequencyHz: number; amp: number; relAmp: number }> = [];
  for (let idx = 1; idx < magCount - 1; idx++) {
    const m0 = mags[idx - 1];
    const m1 = mags[idx];
    const m2 = mags[idx + 1];
    if (!(m1 > m0 && m1 >= m2)) {
      continue;
    }

    const bin = kStart + idx;
    const denom = 2 * (m0 - 2 * m1 + m2);
    let shift = 0;
    if (Math.abs(denom) > 1e-12) {
      shift = Math.max(-1, Math.min(1, (m0 - m2) / denom));
    }

    const refinedHz = ((bin + shift) * sampleRate) / fftSize;
    if (refinedHz < minHz || refinedHz > maxHz) {
      continue;
    }
    if (Math.abs(refinedHz - fundamentalHz) < minPeakSpacingHz) {
      continue;
    }

    const exactAmp = prewindowedDtftMagnitude(windowed, sampleRate, refinedHz);
    const relAmp = exactAmp / fundAmp;
    if (relAmp >= minRelativeAmplitude) {
      candidates.push({
        frequencyHz: refinedHz,
        amp: exactAmp,
        relAmp,
      });
    }
  }

  candidates.sort((a, b) => b.amp - a.amp);

  const selectedFreqs: number[] = [fundamentalHz];
  const selectedPeaks: SpectralPeak[] = [fundamentalPeak];

  for (const cand of candidates) {
    if (selectedPeaks.length >= maxPeaks) {
      break;
    }
    const isTooClose = selectedFreqs.some(
      (existingHz) => Math.abs(cand.frequencyHz - existingHz) < minPeakSpacingHz,
    );
    if (isTooClose) {
      continue;
    }

    selectedFreqs.push(cand.frequencyHz);
    selectedPeaks.push({
      frequencyHz: Math.round(cand.frequencyHz * 10) / 10,
      relativeAmplitude: Math.round(cand.relAmp * 1000) / 1000,
      ratioToFundamental: Math.round((cand.frequencyHz / fundamentalHz) * 100) / 100,
    });
  }

  return selectedPeaks;
}
