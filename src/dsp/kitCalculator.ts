import { frequencyToNote } from './note.ts';

export type KitTemplateId = '4pc' | '5pc' | '6pc';

export type TomIntervalId = 'minor3' | 'major3' | 'perfect4' | 'perfect5';

export type ResoFeelId = 'single' | 'unison' | 'reso-higher' | 'reso-lower';

export interface KitDrumSlotSpec {
  name: string;
  sizeInches: number;
  drumType: 'kick' | 'tom' | 'snare';
  tomStep?: number;
}

export interface KitTemplateSpec {
  id: KitTemplateId;
  label: string;
  description: string;
  defaultBaseFloorTomHz: number;
  defaultKickHz: number;
  defaultSnareBatterHz: number;
  defaultIntervalId: TomIntervalId;
  drums: readonly KitDrumSlotSpec[];
}

export interface TomIntervalSpec {
  id: TomIntervalId;
  label: string;
  semitones: number;
  description: string;
}

export interface ResoFeelSpec {
  id: ResoFeelId;
  label: string;
  semitoneOffset: number | null;
  description: string;
}

export interface CalculateDrumKitPlanOptions {
  templateId: KitTemplateId;
  baseFloorTomHz: number;
  intervalId: TomIntervalId;
  resoFeelId: ResoFeelId;
  kickHz?: number;
  snareBatterHz?: number;
  snareResoHz?: number;
}

export interface CalculatedKitDrum {
  name: string;
  sizeInches: number;
  drumType: 'kick' | 'tom' | 'snare';
  targetHz: number;
  resoHz: number | null;
  snareWires: boolean;
  batterNoteLabel: string;
  resoNoteLabel: string | null;
}

const PLAN_MIN_TARGET_HZ = 30;
const PLAN_MAX_TARGET_HZ = 600;
const SNARE_RESO_PERFECT_FIFTH_RATIO = Math.pow(2, 7 / 12);

export const KIT_TEMPLATES: readonly KitTemplateSpec[] = [
  {
    id: '4pc',
    label: '4기통 표준 (킥 + 탐 2 + 스네어)',
    description: '22" 킥 · 16" 플로어탐 · 12" 랙탐 · 14" 스네어',
    defaultBaseFloorTomHz: 82.4,
    defaultKickHz: 55,
    defaultSnareBatterHz: 233.1,
    defaultIntervalId: 'perfect4',
    drums: [
      { name: '킥 22"', sizeInches: 22, drumType: 'kick' },
      { name: '플로어탐 16"', sizeInches: 16, drumType: 'tom', tomStep: 0 },
      { name: '랙탐 12"', sizeInches: 12, drumType: 'tom', tomStep: 1 },
      { name: '스네어 14"', sizeInches: 14, drumType: 'snare' },
    ],
  },
  {
    id: '5pc',
    label: '5기통 표준 (킥 + 탐 3 + 스네어)',
    description: '22" 킥 · 16" 플로어탐 · 12"/10" 랙탐 · 14" 스네어',
    defaultBaseFloorTomHz: 82.4,
    defaultKickHz: 55,
    defaultSnareBatterHz: 233.1,
    defaultIntervalId: 'perfect4',
    drums: [
      { name: '킥 22"', sizeInches: 22, drumType: 'kick' },
      { name: '플로어탐 16"', sizeInches: 16, drumType: 'tom', tomStep: 0 },
      { name: '랙탐 12"', sizeInches: 12, drumType: 'tom', tomStep: 1 },
      { name: '랙탐 10"', sizeInches: 10, drumType: 'tom', tomStep: 2 },
      { name: '스네어 14"', sizeInches: 14, drumType: 'snare' },
    ],
  },
  {
    id: '6pc',
    label: '6기통 확장 (킥 + 탐 4 + 스네어)',
    description: '22" 킥 · 16"/14" 플로어탐 · 12"/10" 랙탐 · 14" 스네어',
    defaultBaseFloorTomHz: 73.4,
    defaultKickHz: 55,
    defaultSnareBatterHz: 233.1,
    defaultIntervalId: 'minor3',
    drums: [
      { name: '킥 22"', sizeInches: 22, drumType: 'kick' },
      { name: '플로어탐 16"', sizeInches: 16, drumType: 'tom', tomStep: 0 },
      { name: '플로어탐 14"', sizeInches: 14, drumType: 'tom', tomStep: 1 },
      { name: '랙탐 12"', sizeInches: 12, drumType: 'tom', tomStep: 2 },
      { name: '랙탐 10"', sizeInches: 10, drumType: 'tom', tomStep: 3 },
      { name: '스네어 14"', sizeInches: 14, drumType: 'snare' },
    ],
  },
];

export const TOM_INTERVALS: readonly TomIntervalSpec[] = [
  {
    id: 'minor3',
    label: '단3도 (3반음)',
    semitones: 3,
    description: '촘촘하고 부드러운 탐 연결 (5~6기통 권장)',
  },
  {
    id: 'major3',
    label: '장3도 (4반음)',
    semitones: 4,
    description: '균형 잡힌 화성 간격 (5기통 표준)',
  },
  {
    id: 'perfect4',
    label: '완전4도 (5반음)',
    semitones: 5,
    description: '또렷하고 선명한 탐 분리도 (4~5기통 권장)',
  },
  {
    id: 'perfect5',
    label: '완전5도 (7반음)',
    semitones: 7,
    description: '넓고 시원한 음역 대비 (4기통 권장)',
  },
];

export const RESO_FEELS: readonly ResoFeelSpec[] = [
  {
    id: 'single',
    label: '단일 헤드 (근본음)',
    semitoneOffset: null,
    description: '상피 목표만 설정 (빠른 기본 조율)',
  },
  {
    id: 'unison',
    label: '상·하피 동일',
    semitoneOffset: 0,
    description: '최대 서스테인과 깔끔하고 긴 여운',
  },
  {
    id: 'reso-higher',
    label: '하피 높게 (+단3도)',
    semitoneOffset: 3,
    description: '밝은 어택과 적당히 제어된 서스테인 (표준)',
  },
  {
    id: 'reso-lower',
    label: '하피 낮게 (-단2도)',
    semitoneOffset: -1,
    description: '묵직한 피치 드롭 록 사운드',
  },
];

const INTERVAL_SEMITONES: Record<TomIntervalId, number> = {
  minor3: 3,
  major3: 4,
  perfect4: 5,
  perfect5: 7,
};

function clampAndRoundHz(rawHz: number): number {
  const clamped = Math.max(PLAN_MIN_TARGET_HZ, Math.min(PLAN_MAX_TARGET_HZ, rawHz));
  return Math.round(clamped * 10) / 10;
}

function validatePositiveFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite positive number, received: ${String(value)}`);
  }
  return value;
}

function computeShellResoHz(batterHz: number, resoFeelId: ResoFeelId): number | null {
  switch (resoFeelId) {
    case 'single':
      return null;
    case 'unison':
      return clampAndRoundHz(batterHz);
    case 'reso-higher':
      return clampAndRoundHz(batterHz * Math.pow(2, 3 / 12));
    case 'reso-lower':
      return clampAndRoundHz(batterHz * Math.pow(2, -1 / 12));
    default:
      throw new RangeError(`Unsupported resoFeelId: ${String(resoFeelId)}`);
  }
}

/**
 * Calculates batter & resonant target frequencies across a full 4/5/6-piece drum kit
 * using equal-tempered tom intervals and resonant head feel profiles.
 */
export function calculateDrumKitPlan(
  options: CalculateDrumKitPlanOptions,
): CalculatedKitDrum[] {
  const template = KIT_TEMPLATES.find((t) => t.id === options.templateId);
  if (!template) {
    throw new RangeError(`Unsupported kit templateId: ${String(options.templateId)}`);
  }

  if (!Object.prototype.hasOwnProperty.call(INTERVAL_SEMITONES, options.intervalId)) {
    throw new RangeError(`Unsupported intervalId: ${String(options.intervalId)}`);
  }

  if (!RESO_FEELS.some((feel) => feel.id === options.resoFeelId)) {
    throw new RangeError(`Unsupported resoFeelId: ${String(options.resoFeelId)}`);
  }

  const rawBaseFloorTomHz = validatePositiveFinite(options.baseFloorTomHz, 'baseFloorTomHz');
  const clampedBaseFloorTomHz = clampAndRoundHz(rawBaseFloorTomHz);

  const rawKickHz =
    options.kickHz !== undefined
      ? validatePositiveFinite(options.kickHz, 'kickHz')
      : template.defaultKickHz;

  const rawSnareBatterHz =
    options.snareBatterHz !== undefined
      ? validatePositiveFinite(options.snareBatterHz, 'snareBatterHz')
      : template.defaultSnareBatterHz;

  const rawSnareResoHz =
    options.snareResoHz !== undefined
      ? validatePositiveFinite(options.snareResoHz, 'snareResoHz')
      : undefined;

  const semitonesPerStep = INTERVAL_SEMITONES[options.intervalId];

  return template.drums.map((slot): CalculatedKitDrum => {
    let targetHz: number;
    let resoHz: number | null;
    let snareWires = false;

    if (slot.drumType === 'kick') {
      targetHz = clampAndRoundHz(rawKickHz);
      resoHz = computeShellResoHz(targetHz, options.resoFeelId);
    } else if (slot.drumType === 'tom') {
      const step = slot.tomStep ?? 0;
      targetHz = clampAndRoundHz(
        clampedBaseFloorTomHz * Math.pow(2, (step * semitonesPerStep) / 12),
      );
      resoHz = computeShellResoHz(targetHz, options.resoFeelId);
    } else {
      targetHz = clampAndRoundHz(rawSnareBatterHz);
      resoHz =
        options.resoFeelId === 'single'
          ? null
          : clampAndRoundHz(rawSnareResoHz ?? targetHz * SNARE_RESO_PERFECT_FIFTH_RATIO);
      snareWires = true;
    }

    const batterNoteLabel = frequencyToNote(targetHz).label;
    const resoNoteLabel = resoHz !== null ? frequencyToNote(resoHz).label : null;

    return {
      name: slot.name,
      sizeInches: slot.sizeInches,
      drumType: slot.drumType,
      targetHz,
      resoHz,
      snareWires,
      batterNoteLabel,
      resoNoteLabel,
    };
  });
}
