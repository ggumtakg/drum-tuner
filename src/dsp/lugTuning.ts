export const LUG_COUNTS = [4, 5, 6, 8, 10] as const;

export type LugCount = (typeof LUG_COUNTS)[number];

export type LugReferenceMode = 'average' | 'lug1';

export type LugTuningStatus = 'unmeasured' | 'low' | 'in-tune' | 'high';

export interface LugEvaluationItem {
  lugIndex: number;
  starStep: number;
  measuredHz: number | null;
  deltaHz: number | null;
  status: LugTuningStatus;
}

export interface EvaluateLugMeasurementsOptions {
  lugCount: LugCount;
  measurements: Readonly<Record<number, number>>;
  toleranceHz: number;
  referenceMode?: LugReferenceMode;
}

export interface LugMeasurementsEvaluation {
  lugCount: LugCount;
  measuredCount: number;
  referenceMode: LugReferenceMode;
  averageHz: number | null;
  referenceHz: number | null;
  minHz: number | null;
  maxHz: number | null;
  spreadHz: number | null;
  maxAbsDeltaHz: number | null;
  isComplete: boolean;
  isAllInTune: boolean;
  lugs: LugEvaluationItem[];
}

export interface DrumSizeRecommendation {
  id: string;
  label: string;
  sizeInches: number;
  drumType: 'kick' | 'tom' | 'snare';
  batterHz: number;
  resoHz: number;
  rangeHz: [number, number];
}

const STAR_PATTERN_MAP: Record<LugCount, readonly number[]> = {
  4: [1, 3, 2, 4],
  5: [1, 3, 5, 2, 4],
  6: [1, 4, 2, 5, 3, 6],
  8: [1, 5, 3, 7, 2, 6, 4, 8],
  10: [1, 6, 3, 8, 5, 10, 2, 7, 4, 9],
};

function isValidLugCount(value: unknown): value is LugCount {
  return typeof value === 'number' && Object.prototype.hasOwnProperty.call(STAR_PATTERN_MAP, value);
}

function isValidMeasuredHz(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Returns the 1-indexed diagonal star-pattern tightening/measurement sequence for a given lug count.
 */
export function getStarPatternOrder(lugCount: LugCount): number[] {
  if (!isValidLugCount(lugCount)) {
    throw new RangeError(`Unsupported lugCount: ${String(lugCount)}`);
  }
  return [...STAR_PATTERN_MAP[lugCount]];
}

/**
 * Finds the next unmeasured lug following `currentLug` in the diagonal star pattern.
 * If all lugs have already been measured, returns the immediate next lug in the star pattern.
 */
export function getNextStarLug(
  lugCount: LugCount,
  currentLug: number,
  measurements: Readonly<Record<number, number>>,
): number {
  const order = getStarPatternOrder(lugCount);
  const currentPos = order.indexOf(currentLug);

  if (currentPos === -1) {
    for (const lug of order) {
      if (!isValidMeasuredHz(measurements[lug])) {
        return lug;
      }
    }
    return order[0];
  }

  for (let offset = 1; offset <= order.length; offset++) {
    const candidateLug = order[(currentPos + offset) % order.length];
    if (!isValidMeasuredHz(measurements[candidateLug])) {
      return candidateLug;
    }
  }

  return order[(currentPos + 1) % order.length];
}

/**
 * Evaluates per-lug pitch uniformity against either the mean of measured lugs (`'average'`)
 * or Lug 1 (`'lug1'`, falling back to `'average'` until Lug 1 is measured).
 */
export function evaluateLugMeasurements(
  options: EvaluateLugMeasurementsOptions,
): LugMeasurementsEvaluation {
  const { lugCount, measurements, toleranceHz, referenceMode = 'average' } = options;
  const order = getStarPatternOrder(lugCount);

  if (!Number.isFinite(toleranceHz) || toleranceHz < 0) {
    throw new RangeError(`toleranceHz must be a finite non-negative number, received: ${toleranceHz}`);
  }

  const starStepByLug = new Map<number, number>();
  for (let i = 0; i < order.length; i++) {
    starStepByLug.set(order[i], i + 1);
  }

  const measuredValues: number[] = [];
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let lugIndex = 1; lugIndex <= lugCount; lugIndex++) {
    const val = measurements[lugIndex];
    if (isValidMeasuredHz(val)) {
      measuredValues.push(val);
      if (val < minVal) {
        minVal = val;
      }
      if (val > maxVal) {
        maxVal = val;
      }
    }
  }

  const measuredCount = measuredValues.length;
  const averageHz =
    measuredCount > 0
      ? measuredValues.reduce((sum, v) => sum + v, 0) / measuredCount
      : null;

  const lug1Hz = isValidMeasuredHz(measurements[1]) ? measurements[1] : null;
  const referenceHz =
    referenceMode === 'lug1' && lug1Hz !== null ? lug1Hz : averageHz;

  const minHz = measuredCount > 0 ? minVal : null;
  const maxHz = measuredCount > 0 ? maxVal : null;
  const spreadHz = minHz !== null && maxHz !== null ? maxHz - minHz : null;

  const lugs: LugEvaluationItem[] = [];
  let maxAbsDelta = 0;

  for (let lugIndex = 1; lugIndex <= lugCount; lugIndex++) {
    const starStep = starStepByLug.get(lugIndex) ?? lugIndex;
    const rawVal = measurements[lugIndex];

    if (!isValidMeasuredHz(rawVal) || referenceHz === null) {
      lugs.push({
        lugIndex,
        starStep,
        measuredHz: null,
        deltaHz: null,
        status: 'unmeasured',
      });
      continue;
    }

    const deltaHz = rawVal - referenceHz;
    const absDelta = Math.abs(deltaHz);
    if (absDelta > maxAbsDelta) {
      maxAbsDelta = absDelta;
    }

    let status: LugTuningStatus;
    if (absDelta <= toleranceHz + 1e-9) {
      status = 'in-tune';
    } else if (deltaHz < 0) {
      status = 'low';
    } else {
      status = 'high';
    }

    lugs.push({
      lugIndex,
      starStep,
      measuredHz: rawVal,
      deltaHz: deltaHz === 0 ? 0 : deltaHz,
      status,
    });
  }

  const isComplete = measuredCount === lugCount;
  const isAllInTune = isComplete && lugs.every((item) => item.status === 'in-tune');

  return {
    lugCount,
    measuredCount,
    referenceMode,
    averageHz,
    referenceHz,
    minHz,
    maxHz,
    spreadHz,
    maxAbsDeltaHz: measuredCount > 0 ? maxAbsDelta : null,
    isComplete,
    isAllInTune,
    lugs,
  };
}

/**
 * Practical acoustic drum tuning recommendations by drum type and shell diameter (inches).
 * All frequencies lie strictly within [30, 600] Hz.
 */
export const DRUM_SIZE_RECOMMENDATIONS: readonly DrumSizeRecommendation[] = [
  {
    id: 'kick-22',
    label: '킥 22"',
    sizeInches: 22,
    drumType: 'kick',
    batterHz: 55,
    resoHz: 65.4,
    rangeHz: [45, 70],
  },
  {
    id: 'kick-20',
    label: '킥 20"',
    sizeInches: 20,
    drumType: 'kick',
    batterHz: 65.4,
    resoHz: 77.8,
    rangeHz: [52, 78],
  },
  {
    id: 'kick-18',
    label: '킥 18"',
    sizeInches: 18,
    drumType: 'kick',
    batterHz: 73.4,
    resoHz: 87.3,
    rangeHz: [62, 92],
  },
  {
    id: 'floor-tom-16',
    label: '플로어탐 16"',
    sizeInches: 16,
    drumType: 'tom',
    batterHz: 82.4,
    resoHz: 98,
    rangeHz: [70, 105],
  },
  {
    id: 'floor-tom-14',
    label: '플로어탐 14"',
    sizeInches: 14,
    drumType: 'tom',
    batterHz: 98,
    resoHz: 116.5,
    rangeHz: [85, 120],
  },
  {
    id: 'rack-tom-13',
    label: '랙탐 13"',
    sizeInches: 13,
    drumType: 'tom',
    batterHz: 103.8,
    resoHz: 123.5,
    rangeHz: [92, 130],
  },
  {
    id: 'rack-tom-12',
    label: '랙탐 12"',
    sizeInches: 12,
    drumType: 'tom',
    batterHz: 110,
    resoHz: 130.8,
    rangeHz: [98, 145],
  },
  {
    id: 'rack-tom-10',
    label: '랙탐 10"',
    sizeInches: 10,
    drumType: 'tom',
    batterHz: 146.8,
    resoHz: 174.6,
    rangeHz: [130, 185],
  },
  {
    id: 'rack-tom-8',
    label: '랙탐 8"',
    sizeInches: 8,
    drumType: 'tom',
    batterHz: 196,
    resoHz: 233.1,
    rangeHz: [170, 240],
  },
  {
    id: 'snare-14-low',
    label: '스네어 14" 로우',
    sizeInches: 14,
    drumType: 'snare',
    batterHz: 196,
    resoHz: 293.7,
    rangeHz: [175, 220],
  },
  {
    id: 'snare-14-std',
    label: '스네어 14" 표준',
    sizeInches: 14,
    drumType: 'snare',
    batterHz: 233.1,
    resoHz: 349.2,
    rangeHz: [210, 265],
  },
  {
    id: 'snare-14-high',
    label: '스네어 14" 하이피치',
    sizeInches: 14,
    drumType: 'snare',
    batterHz: 261.6,
    resoHz: 392,
    rangeHz: [245, 310],
  },
  {
    id: 'snare-13',
    label: '스네어 13"',
    sizeInches: 13,
    drumType: 'snare',
    batterHz: 246.9,
    resoHz: 370,
    rangeHz: [225, 295],
  },
];

export function getRecommendationsByDrumType(
  drumType?: 'generic' | 'kick' | 'tom' | 'snare',
): DrumSizeRecommendation[] {
  if (!drumType || drumType === 'generic') {
    return DRUM_SIZE_RECOMMENDATIONS.map((item) => ({
      ...item,
      rangeHz: [item.rangeHz[0], item.rangeHz[1]],
    }));
  }
  return DRUM_SIZE_RECOMMENDATIONS.filter((item) => item.drumType === drumType).map((item) => ({
    ...item,
    rangeHz: [item.rangeHz[0], item.rangeHz[1]],
  }));
}
