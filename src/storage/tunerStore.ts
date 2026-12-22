export const STORAGE_KEY = 'drum_tuner_v1';
export const STORAGE_VERSION = 1 as const;
export const BACKUP_FORMAT = 'drum_tuner_backup_v1' as const;

export const MIN_TARGET_HZ = 30;
export const MAX_TARGET_HZ = 600;
export const MIN_NAME_LENGTH = 1;
export const MAX_NAME_LENGTH = 40;
export const MIN_TOLERANCE_HZ = 0.2;
export const MAX_TOLERANCE_HZ = 5.0;
export const DEFAULT_TOLERANCE_HZ = 1.0;
export const MIN_GATE_THRESHOLD_DB = -60;
export const MAX_GATE_THRESHOLD_DB = -6;
export const DEFAULT_GATE_THRESHOLD_DB = -36;
export const DEFAULT_TARGET_FILTER_ENABLED = true;
export const MIN_TARGET_FILTER_SPAN_PCT = 15;
export const MAX_TARGET_FILTER_SPAN_PCT = 80;
export const DEFAULT_TARGET_FILTER_SPAN_PCT = 40;

export type DrumType = 'generic' | 'snare' | 'tom' | 'kick';
export type DrumHeadSide = 'batter' | 'reso';

const VALID_DRUM_TYPES: ReadonlySet<string> = new Set<DrumType>([
  'generic',
  'snare',
  'tom',
  'kick',
]);

export interface DrumPreset {
  id: string;
  name: string;
  targetHz: number;
  resoHz?: number | null;
  drumType?: DrumType;
  snareWires?: boolean;
  updatedAt: number;
}

export interface DrumKit {
  id: string;
  name: string;
  presetIds: string[];
  updatedAt: number;
}

export interface TunerSettings {
  toleranceHz: number;
  gateThresholdDb: number;
  targetFilterEnabled: boolean;
  targetFilterSpanPct: number;
}

export interface LastSelection {
  mode: 'single' | 'kit';
  activePresetId: string | null;
  activeKitId: string | null;
  activeKitIndex: number;
  manualTargetHz: number;
  activeHead: DrumHeadSide;
  manualResoHz: number | null;
  manualDrumType: DrumType;
  manualSnareWires: boolean;
}

export interface PersistedState {
  version: typeof STORAGE_VERSION;
  presets: DrumPreset[];
  kits: DrumKit[];
  settings: TunerSettings;
  lastSelection: LastSelection;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface PresetInput {
  id?: string;
  name: string;
  targetHz: number;
  resoHz?: number | null;
  drumType?: DrumType;
  snareWires?: boolean;
  now?: number;
}

export interface PresetPatch {
  name?: string;
  targetHz?: number;
  resoHz?: number | null;
  drumType?: DrumType;
  snareWires?: boolean;
  now?: number;
}

export interface KitInput {
  id?: string;
  name: string;
  presetIds: string[];
  now?: number;
}

export interface KitPatch {
  name?: string;
  presetIds?: string[];
  now?: number;
}

export type BackupImportMode = 'merge' | 'replace';

export interface AddKitWithPresetsInput {
  kitName: string;
  drums: ReadonlyArray<Omit<PresetInput, 'id' | 'now'>>;
  now?: number;
}

export interface AddKitWithPresetsResult {
  state: PersistedState;
  kit: DrumKit;
  presets: DrumPreset[];
}

export interface ImportBackupResult {
  state: PersistedState;
  importedPresetCount: number;
  importedKitCount: number;
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function generateId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function validateName(rawName: string): string {
  if (typeof rawName !== 'string') {
    throw new RangeError('이름은 문자열이어야 합니다.');
  }
  const trimmed = rawName.trim();
  if (trimmed.length < MIN_NAME_LENGTH || trimmed.length > MAX_NAME_LENGTH) {
    throw new RangeError(
      `이름은 공백 제거 후 ${MIN_NAME_LENGTH}~${MAX_NAME_LENGTH}자여야 합니다.`,
    );
  }
  return trimmed;
}

export function validateTargetHz(hz: number): number {
  if (typeof hz !== 'number' || !Number.isFinite(hz)) {
    throw new RangeError('목표 주파수는 유한한 숫자여야 합니다.');
  }
  if (hz < MIN_TARGET_HZ || hz > MAX_TARGET_HZ) {
    throw new RangeError(
      `목표 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위여야 합니다.`,
    );
  }
  return roundToOneDecimal(hz);
}

export function validateToleranceHz(toleranceHz: number): number {
  if (typeof toleranceHz !== 'number' || !Number.isFinite(toleranceHz)) {
    throw new RangeError('허용 오차는 유한한 숫자여야 합니다.');
  }
  if (toleranceHz < MIN_TOLERANCE_HZ || toleranceHz > MAX_TOLERANCE_HZ) {
    throw new RangeError(
      `허용 오차는 ${MIN_TOLERANCE_HZ}~${MAX_TOLERANCE_HZ} Hz 범위여야 합니다.`,
    );
  }
  return roundToOneDecimal(toleranceHz);
}

export function validateGateThresholdDb(gateThresholdDb: number): number {
  if (typeof gateThresholdDb !== 'number' || !Number.isFinite(gateThresholdDb)) {
    throw new RangeError('노이즈 게이트 임계치는 유한한 숫자여야 합니다.');
  }
  if (gateThresholdDb < MIN_GATE_THRESHOLD_DB || gateThresholdDb > MAX_GATE_THRESHOLD_DB) {
    throw new RangeError(
      `노이즈 게이트 임계치는 ${MIN_GATE_THRESHOLD_DB}~${MAX_GATE_THRESHOLD_DB} dB 범위여야 합니다.`,
    );
  }
  return Math.round(gateThresholdDb);
}

export function validateTargetFilterSpanPct(spanPct: number): number {
  if (typeof spanPct !== 'number' || !Number.isFinite(spanPct)) {
    throw new RangeError('목표 대역 폭은 유한한 숫자여야 합니다.');
  }
  if (spanPct < MIN_TARGET_FILTER_SPAN_PCT || spanPct > MAX_TARGET_FILTER_SPAN_PCT) {
    throw new RangeError(
      `목표 대역 폭은 ${MIN_TARGET_FILTER_SPAN_PCT}~${MAX_TARGET_FILTER_SPAN_PCT}% 범위여야 합니다.`,
    );
  }
  return Math.round(spanPct);
}

function isValidDrumType(value: unknown): value is DrumType {
  return typeof value === 'string' && VALID_DRUM_TYPES.has(value);
}

function validateDrumType(drumType: DrumType): DrumType {
  if (!isValidDrumType(drumType)) {
    throw new RangeError(`올바르지 않은 드럼 종류입니다: ${String(drumType)}`);
  }
  return drumType;
}

function validateOptionalResoHz(resoHz: number | null | undefined): number | null {
  if (resoHz === null || resoHz === undefined) {
    return null;
  }
  return validateTargetHz(resoHz);
}

export function createDefaultSettings(): TunerSettings {
  return {
    toleranceHz: DEFAULT_TOLERANCE_HZ,
    gateThresholdDb: DEFAULT_GATE_THRESHOLD_DB,
    targetFilterEnabled: DEFAULT_TARGET_FILTER_ENABLED,
    targetFilterSpanPct: DEFAULT_TARGET_FILTER_SPAN_PCT,
  };
}

export function createDefaultState(now: number = Date.now()): PersistedState {
  const presets: DrumPreset[] = [
    {
      id: 'preset-kick',
      name: '킥 22"',
      targetHz: 55,
      resoHz: null,
      drumType: 'kick',
      snareWires: false,
      updatedAt: now,
    },
    {
      id: 'preset-floor-tom',
      name: '플로어탐 16"',
      targetHz: 82.4,
      resoHz: null,
      drumType: 'tom',
      snareWires: false,
      updatedAt: now,
    },
    {
      id: 'preset-rack-tom',
      name: '랙탐 12"',
      targetHz: 110,
      resoHz: null,
      drumType: 'tom',
      snareWires: false,
      updatedAt: now,
    },
    {
      id: 'preset-rack-tom-10',
      name: '랙탐 10"',
      targetHz: 146.8,
      resoHz: null,
      drumType: 'tom',
      snareWires: false,
      updatedAt: now,
    },
    {
      id: 'preset-snare',
      name: '스네어 14"',
      targetHz: 233.1,
      resoHz: 349.2,
      drumType: 'snare',
      snareWires: true,
      updatedAt: now,
    },
  ];

  const kits: DrumKit[] = [
    {
      id: 'kit-default-5pc',
      name: '표준 5기통 드럼셋',
      presetIds: [
        'preset-kick',
        'preset-floor-tom',
        'preset-rack-tom',
        'preset-rack-tom-10',
        'preset-snare',
      ],
      updatedAt: now,
    },
    {
      id: 'kit-default-4pc',
      name: '표준 4기통 드럼셋',
      presetIds: [
        'preset-kick',
        'preset-floor-tom',
        'preset-rack-tom',
        'preset-snare',
      ],
      updatedAt: now,
    },
  ];

  return {
    version: STORAGE_VERSION,
    presets,
    kits,
    settings: createDefaultSettings(),
    lastSelection: {
      mode: 'kit',
      activePresetId: presets[0].id,
      activeKitId: kits[0].id,
      activeKitIndex: 0,
      manualTargetHz: presets[0].targetHz,
      activeHead: 'batter',
      manualResoHz: null,
      manualDrumType: 'generic',
      manualSnareWires: false,
    },
  };
}

function sanitizeLastSelection(
  selection: Partial<LastSelection> | null | undefined,
  presets: DrumPreset[],
  kits: DrumKit[],
): LastSelection {
  const presetMap = new Map(presets.map((p) => [p.id, p]));
  const kitMap = new Map(kits.map((k) => [k.id, k]));

  const trimmedPresetId =
    typeof selection?.activePresetId === 'string' ? selection.activePresetId.trim() : undefined;
  const activePresetId =
    selection?.activePresetId === null
      ? null
      : trimmedPresetId && presetMap.has(trimmedPresetId)
        ? trimmedPresetId
        : presets[0]?.id ?? null;

  const trimmedKitId =
    typeof selection?.activeKitId === 'string' ? selection.activeKitId.trim() : undefined;
  const activeKitId =
    trimmedKitId && kitMap.has(trimmedKitId)
      ? trimmedKitId
      : kits[0]?.id ?? null;

  const activeKit = activeKitId ? kitMap.get(activeKitId) ?? null : null;
  const maxIndex = activeKit && activeKit.presetIds.length > 0 ? activeKit.presetIds.length - 1 : 0;

  const rawIndex =
    typeof selection?.activeKitIndex === 'number' && Number.isFinite(selection.activeKitIndex)
      ? Math.floor(selection.activeKitIndex)
      : 0;
  const activeKitIndex = Math.max(0, Math.min(maxIndex, rawIndex));

  const requestedMode = selection?.mode === 'kit' ? 'kit' : 'single';
  const mode: 'single' | 'kit' =
    requestedMode === 'kit' && activeKit !== null && activeKit.presetIds.length > 0
      ? 'kit'
      : 'single';

  let manualTargetHz = presets[0]?.targetHz ?? 110;
  if (
    typeof selection?.manualTargetHz === 'number' &&
    Number.isFinite(selection.manualTargetHz)
  ) {
    manualTargetHz = roundToOneDecimal(
      Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, selection.manualTargetHz)),
    );
  }

  let manualResoHz: number | null = null;
  if (
    typeof selection?.manualResoHz === 'number' &&
    Number.isFinite(selection.manualResoHz)
  ) {
    manualResoHz = roundToOneDecimal(
      Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, selection.manualResoHz)),
    );
  }

  const manualDrumType: DrumType = isValidDrumType(selection?.manualDrumType)
    ? selection.manualDrumType
    : 'generic';

  const manualSnareWires: boolean =
    typeof selection?.manualSnareWires === 'boolean' ? selection.manualSnareWires : false;

  let activeTargetHasDualHead = false;
  if (mode === 'kit' && activeKit) {
    const kitPresetId = activeKit.presetIds[activeKitIndex];
    const kitPreset = kitPresetId ? presetMap.get(kitPresetId) : undefined;
    activeTargetHasDualHead =
      typeof kitPreset?.resoHz === 'number' && Number.isFinite(kitPreset.resoHz);
  } else if (activePresetId !== null) {
    const singlePreset = presetMap.get(activePresetId);
    activeTargetHasDualHead =
      typeof singlePreset?.resoHz === 'number' && Number.isFinite(singlePreset.resoHz);
  } else {
    activeTargetHasDualHead = manualResoHz !== null;
  }

  const activeHead: DrumHeadSide =
    selection?.activeHead === 'reso' && activeTargetHasDualHead ? 'reso' : 'batter';

  return {
    mode,
    activePresetId,
    activeKitId,
    activeKitIndex,
    manualTargetHz,
    activeHead,
    manualResoHz,
    manualDrumType,
    manualSnareWires,
  };
}

function filterValidPresetIds(presetIds: string[], presets: DrumPreset[]): string[] {
  const validSet = new Set(presets.map((p) => p.id.trim()));
  const filtered: string[] = [];
  for (const rawId of presetIds) {
    if (typeof rawId !== 'string') {
      continue;
    }
    const trimmed = rawId.trim();
    if (trimmed.length > 0 && validSet.has(trimmed)) {
      filtered.push(trimmed);
    }
  }
  return filtered;
}

export function addPreset(state: PersistedState, input: PresetInput): PersistedState {
  const name = validateName(input.name);
  const targetHz = validateTargetHz(input.targetHz);
  const resoHz = validateOptionalResoHz(input.resoHz);
  const drumType: DrumType =
    input.drumType !== undefined ? validateDrumType(input.drumType) : 'generic';
  const snareWires: boolean =
    input.snareWires !== undefined ? Boolean(input.snareWires) : drumType === 'snare';
  const now = input.now ?? Date.now();
  const id = input.id?.trim() || generateId('preset');

  if (state.presets.some((p) => p.id === id)) {
    throw new Error(`이미 존재하는 프리셋 ID입니다: ${id}`);
  }

  const nextPreset: DrumPreset = {
    id,
    name,
    targetHz,
    resoHz,
    drumType,
    snareWires,
    updatedAt: now,
  };

  return {
    ...state,
    presets: [...state.presets, nextPreset],
  };
}

export function updatePreset(
  state: PersistedState,
  id: string,
  patch: PresetPatch,
): PersistedState {
  const index = state.presets.findIndex((p) => p.id === id);
  if (index === -1) {
    throw new Error(`프리셋을 찾을 수 없습니다: ${id}`);
  }

  const current = state.presets[index];
  const nextName = patch.name !== undefined ? validateName(patch.name) : current.name;
  const nextTargetHz =
    patch.targetHz !== undefined ? validateTargetHz(patch.targetHz) : current.targetHz;
  const nextResoHz =
    patch.resoHz !== undefined
      ? validateOptionalResoHz(patch.resoHz)
      : (current.resoHz ?? null);
  const nextDrumType: DrumType =
    patch.drumType !== undefined
      ? validateDrumType(patch.drumType)
      : (current.drumType ?? 'generic');
  const nextSnareWires: boolean =
    patch.snareWires !== undefined
      ? Boolean(patch.snareWires)
      : current.snareWires !== undefined
        ? current.snareWires
        : nextDrumType === 'snare';
  const now = patch.now ?? Date.now();

  const nextPresets = state.presets.slice();
  nextPresets[index] = {
    ...current,
    name: nextName,
    targetHz: nextTargetHz,
    resoHz: nextResoHz,
    drumType: nextDrumType,
    snareWires: nextSnareWires,
    updatedAt: now,
  };

  const nextSelection = sanitizeLastSelection(state.lastSelection, nextPresets, state.kits);

  return {
    ...state,
    presets: nextPresets,
    lastSelection: nextSelection,
  };
}

export function deletePreset(
  state: PersistedState,
  id: string,
  now: number = Date.now(),
): PersistedState {
  const nextPresets = state.presets.filter((p) => p.id !== id);
  if (nextPresets.length === state.presets.length) {
    return state;
  }

  const nextKits = state.kits.map((kit) => {
    if (!kit.presetIds.includes(id)) {
      return kit;
    }
    return {
      ...kit,
      presetIds: kit.presetIds.filter((presetId) => presetId !== id),
      updatedAt: now,
    };
  });

  let selectionInput: Partial<LastSelection> = state.lastSelection;
  if (state.lastSelection.mode === 'kit' && state.lastSelection.activeKitId !== null) {
    const prevActiveKit = state.kits.find((k) => k.id === state.lastSelection.activeKitId);
    if (prevActiveKit && prevActiveKit.presetIds.includes(id)) {
      const clampedCurrentIndex = Math.max(
        0,
        Math.min(
          prevActiveKit.presetIds.length - 1,
          Math.floor(state.lastSelection.activeKitIndex),
        ),
      );
      let removedBefore = 0;
      for (let i = 0; i < clampedCurrentIndex; i++) {
        if (prevActiveKit.presetIds[i] === id) {
          removedBefore++;
        }
      }
      if (removedBefore > 0) {
        selectionInput = {
          ...state.lastSelection,
          activeKitIndex: Math.max(0, clampedCurrentIndex - removedBefore),
        };
      }
    }
  }

  const nextSelection = sanitizeLastSelection(selectionInput, nextPresets, nextKits);

  return {
    ...state,
    presets: nextPresets,
    kits: nextKits,
    lastSelection: nextSelection,
  };
}

export function addKit(state: PersistedState, input: KitInput): PersistedState {
  const name = validateName(input.name);
  const presetIds = filterValidPresetIds(input.presetIds, state.presets);
  const now = input.now ?? Date.now();
  const id = input.id?.trim() || generateId('kit');

  if (state.kits.some((k) => k.id === id)) {
    throw new Error(`이미 존재하는 드럼셋 ID입니다: ${id}`);
  }

  const nextKit: DrumKit = {
    id,
    name,
    presetIds,
    updatedAt: now,
  };

  return {
    ...state,
    kits: [...state.kits, nextKit],
  };
}

export function updateKit(state: PersistedState, id: string, patch: KitPatch): PersistedState {
  const index = state.kits.findIndex((k) => k.id === id);
  if (index === -1) {
    throw new Error(`드럼셋을 찾을 수 없습니다: ${id}`);
  }

  const current = state.kits[index];
  const nextName = patch.name !== undefined ? validateName(patch.name) : current.name;
  const nextPresetIds =
    patch.presetIds !== undefined
      ? filterValidPresetIds(patch.presetIds, state.presets)
      : current.presetIds;
  const now = patch.now ?? Date.now();

  const nextKits = state.kits.slice();
  nextKits[index] = {
    ...current,
    name: nextName,
    presetIds: nextPresetIds,
    updatedAt: now,
  };

  const nextSelection = sanitizeLastSelection(state.lastSelection, state.presets, nextKits);

  return {
    ...state,
    kits: nextKits,
    lastSelection: nextSelection,
  };
}

export function deleteKit(state: PersistedState, id: string): PersistedState {
  const nextKits = state.kits.filter((k) => k.id !== id);
  if (nextKits.length === state.kits.length) {
    return state;
  }

  const nextSelection = sanitizeLastSelection(state.lastSelection, state.presets, nextKits);

  return {
    ...state,
    kits: nextKits,
    lastSelection: nextSelection,
  };
}

export function updateSettings(
  state: PersistedState,
  patch: Partial<TunerSettings>,
): PersistedState {
  const nextSettings: TunerSettings = {
    toleranceHz:
      patch.toleranceHz !== undefined
        ? validateToleranceHz(patch.toleranceHz)
        : state.settings.toleranceHz,
    gateThresholdDb:
      patch.gateThresholdDb !== undefined
        ? validateGateThresholdDb(patch.gateThresholdDb)
        : state.settings.gateThresholdDb,
    targetFilterEnabled:
      patch.targetFilterEnabled !== undefined
        ? Boolean(patch.targetFilterEnabled)
        : state.settings.targetFilterEnabled,
    targetFilterSpanPct:
      patch.targetFilterSpanPct !== undefined
        ? validateTargetFilterSpanPct(patch.targetFilterSpanPct)
        : state.settings.targetFilterSpanPct,
  };

  return {
    ...state,
    settings: nextSettings,
  };
}

export function updateLastSelection(
  state: PersistedState,
  patch: Partial<LastSelection>,
): PersistedState {
  return {
    ...state,
    lastSelection: sanitizeLastSelection(
      { ...state.lastSelection, ...patch },
      state.presets,
      state.kits,
    ),
  };
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LEGACY_DEFAULT_4PC_PRESET_IDS: readonly string[] = [
  'preset-kick',
  'preset-floor-tom',
  'preset-rack-tom',
  'preset-snare',
];

function isUnmodifiedLegacyDefaultSeed(
  presets: readonly DrumPreset[],
  kits: readonly DrumKit[],
): boolean {
  if (presets.length !== 4 || kits.length !== 1) {
    return false;
  }

  const kit = kits[0];
  if (
    kit.id !== 'kit-default-4pc' ||
    kit.name !== '기본 4기통 드럼셋' ||
    kit.presetIds.length !== LEGACY_DEFAULT_4PC_PRESET_IDS.length ||
    kit.presetIds.some((id, idx) => id !== LEGACY_DEFAULT_4PC_PRESET_IDS[idx])
  ) {
    return false;
  }

  const byId = new Map(presets.map((p) => [p.id, p]));
  const kick = byId.get('preset-kick');
  const floorTom = byId.get('preset-floor-tom');
  const rackTom = byId.get('preset-rack-tom');
  const snare = byId.get('preset-snare');

  if (!kick || !floorTom || !rackTom || !snare) {
    return false;
  }

  const isLegacyKick =
    kick.name === '킥' &&
    kick.targetHz === 60 &&
    (kick.resoHz ?? null) === null &&
    (kick.drumType === 'kick' || kick.drumType === 'generic') &&
    !kick.snareWires;

  const isLegacyFloorTom =
    floorTom.name === '플로어탐' &&
    floorTom.targetHz === 90 &&
    (floorTom.resoHz ?? null) === null &&
    (floorTom.drumType === 'tom' || floorTom.drumType === 'generic') &&
    !floorTom.snareWires;

  const isLegacyRackTom =
    rackTom.name === '랙탐' &&
    rackTom.targetHz === 135 &&
    (rackTom.resoHz ?? null) === null &&
    (rackTom.drumType === 'tom' || rackTom.drumType === 'generic') &&
    !rackTom.snareWires;

  const snareReso = snare.resoHz ?? null;
  const isLegacySnare =
    snare.name === '스네어' &&
    ((snare.targetHz === 230 && snareReso === 340) ||
      (snare.targetHz === 200 && snareReso === null)) &&
    (snare.drumType === 'snare' || snare.drumType === 'generic') &&
    Boolean(snare.snareWires) === (snare.drumType === 'snare');

  return isLegacyKick && isLegacyFloorTom && isLegacyRackTom && isLegacySnare;
}

function parsePersistedState(raw: unknown): PersistedState | null {
  if (!isRecord(raw) || raw.version !== STORAGE_VERSION) {
    return null;
  }

  if (!Array.isArray(raw.presets) || !Array.isArray(raw.kits)) {
    return null;
  }

  const presets: DrumPreset[] = [];
  const seenPresetIds = new Set<string>();
  for (const item of raw.presets) {
    if (!isRecord(item)) {
      continue;
    }
    const presetId = typeof item.id === 'string' ? item.id.trim() : '';
    if (presetId.length === 0 || seenPresetIds.has(presetId)) {
      continue;
    }
    try {
      const name = validateName(item.name as string);
      const targetHz = validateTargetHz(item.targetHz as number);
      let resoHz: number | null = null;
      if (item.resoHz !== undefined && item.resoHz !== null) {
        try {
          resoHz = validateTargetHz(item.resoHz as number);
        } catch {
          resoHz = null;
        }
      }
      const drumType: DrumType = isValidDrumType(item.drumType) ? item.drumType : 'generic';
      const snareWires: boolean =
        typeof item.snareWires === 'boolean' ? item.snareWires : drumType === 'snare';
      const updatedAt =
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : Date.now();
      presets.push({ id: presetId, name, targetHz, resoHz, drumType, snareWires, updatedAt });
      seenPresetIds.add(presetId);
    } catch {
      continue;
    }
  }

  const kits: DrumKit[] = [];
  const seenKitIds = new Set<string>();
  for (const item of raw.kits) {
    if (!isRecord(item)) {
      continue;
    }
    const kitId = typeof item.id === 'string' ? item.id.trim() : '';
    if (kitId.length === 0 || seenKitIds.has(kitId)) {
      continue;
    }
    if (!Array.isArray(item.presetIds)) {
      continue;
    }
    try {
      const name = validateName(item.name as string);
      const presetIds = filterValidPresetIds(item.presetIds as string[], presets);
      const updatedAt =
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : Date.now();
      kits.push({ id: kitId, name, presetIds, updatedAt });
      seenKitIds.add(kitId);
    } catch {
      continue;
    }
  }

  const defaults = createDefaultSettings();
  const rawSettings = isRecord(raw.settings) ? raw.settings : {};

  let toleranceHz = defaults.toleranceHz;
  try {
    if (rawSettings.toleranceHz !== undefined) {
      toleranceHz = validateToleranceHz(rawSettings.toleranceHz as number);
    }
  } catch {
    toleranceHz = defaults.toleranceHz;
  }

  let gateThresholdDb = defaults.gateThresholdDb;
  try {
    if (rawSettings.gateThresholdDb !== undefined) {
      gateThresholdDb = validateGateThresholdDb(rawSettings.gateThresholdDb as number);
    }
  } catch {
    gateThresholdDb = defaults.gateThresholdDb;
  }

  const targetFilterEnabled =
    typeof rawSettings.targetFilterEnabled === 'boolean'
      ? rawSettings.targetFilterEnabled
      : defaults.targetFilterEnabled;

  let targetFilterSpanPct = defaults.targetFilterSpanPct;
  try {
    if (rawSettings.targetFilterSpanPct !== undefined) {
      targetFilterSpanPct = validateTargetFilterSpanPct(rawSettings.targetFilterSpanPct as number);
    }
  } catch {
    targetFilterSpanPct = defaults.targetFilterSpanPct;
  }

  const rawSelection = isRecord(raw.lastSelection)
    ? (raw.lastSelection as Partial<LastSelection>)
    : undefined;

  let finalPresets = presets;
  let finalKits = kits;
  let selectionInput = rawSelection;

  if (
    raw.presets.length === 4 &&
    raw.kits.length === 1 &&
    isRecord(raw.kits[0]) &&
    Array.isArray(raw.kits[0].presetIds) &&
    raw.kits[0].presetIds.length === 4 &&
    isUnmodifiedLegacyDefaultSeed(presets, kits)
  ) {
    const upgradedDefaults = createDefaultState();
    finalPresets = upgradedDefaults.presets;
    finalKits = upgradedDefaults.kits;

    const isDefaultInitialSelection =
      rawSelection === undefined ||
      ((rawSelection.mode === undefined || rawSelection.mode === 'kit') &&
        (rawSelection.activeKitId === undefined ||
          (typeof rawSelection.activeKitId === 'string' &&
            rawSelection.activeKitId.trim() === 'kit-default-4pc')) &&
        (rawSelection.activeKitIndex === undefined || rawSelection.activeKitIndex === 0));

    if (isDefaultInitialSelection) {
      selectionInput = {
        ...rawSelection,
        mode: 'kit',
        activeKitId: 'kit-default-5pc',
        activeKitIndex: 0,
        ...(rawSelection?.manualTargetHz === 60 ? { manualTargetHz: 55 } : {}),
      };
    }
  }

  return {
    version: STORAGE_VERSION,
    presets: finalPresets,
    kits: finalKits,
    settings: {
      toleranceHz,
      gateThresholdDb,
      targetFilterEnabled,
      targetFilterSpanPct,
    },
    lastSelection: sanitizeLastSelection(selectionInput, finalPresets, finalKits),
  };
}

export function loadState(storage?: StorageLike | null): PersistedState {
  const resolved = resolveStorage(storage);
  if (!resolved) {
    return createDefaultState();
  }

  try {
    const rawJson = resolved.getItem(STORAGE_KEY);
    if (rawJson === null) {
      return createDefaultState();
    }
    const parsed: unknown = JSON.parse(rawJson);
    return parsePersistedState(parsed) ?? createDefaultState();
  } catch {
    return createDefaultState();
  }
}

export function saveState(state: PersistedState, storage?: StorageLike | null): boolean {
  const resolved = resolveStorage(storage);
  if (!resolved) {
    return false;
  }

  try {
    resolved.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function generateUniqueId(prefix: string, usedIds: Set<string>): string {
  let candidate = generateId(prefix);
  let attempt = 0;
  while (usedIds.has(candidate)) {
    attempt++;
    candidate = `${generateId(prefix)}-${attempt}`;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Atomically validates and creates a batch of presets along with a new DrumKit referencing them.
 * If any drum or kitName fails validation, throws immediately with zero partial state changes.
 */
export function addKitWithPresets(
  state: PersistedState,
  input: AddKitWithPresetsInput,
): AddKitWithPresetsResult {
  const kitName = validateName(input.kitName);
  if (!Array.isArray(input.drums) || input.drums.length === 0) {
    throw new RangeError('드럼셋에는 최소 1개 이상의 드럼이 포함되어야 합니다.');
  }

  const now = input.now ?? Date.now();

  // Pre-validate every drum before generating IDs or constructing output state
  const validatedDrums = input.drums.map((drum) => {
    const name = validateName(drum.name);
    const targetHz = validateTargetHz(drum.targetHz);
    const resoHz = validateOptionalResoHz(drum.resoHz);
    const drumType: DrumType =
      drum.drumType !== undefined ? validateDrumType(drum.drumType) : 'generic';
    const snareWires: boolean =
      drum.snareWires !== undefined ? Boolean(drum.snareWires) : drumType === 'snare';

    return {
      name,
      targetHz,
      resoHz,
      drumType,
      snareWires,
    };
  });

  const usedPresetIds = new Set(state.presets.map((p) => p.id));
  const usedKitIds = new Set(state.kits.map((k) => k.id));

  const createdPresets: DrumPreset[] = validatedDrums.map((drum) => ({
    id: generateUniqueId('preset', usedPresetIds),
    name: drum.name,
    targetHz: drum.targetHz,
    resoHz: drum.resoHz,
    drumType: drum.drumType,
    snareWires: drum.snareWires,
    updatedAt: now,
  }));

  const createdKit: DrumKit = {
    id: generateUniqueId('kit', usedKitIds),
    name: kitName,
    presetIds: createdPresets.map((p) => p.id),
    updatedAt: now,
  };

  const nextPresets = [...state.presets, ...createdPresets];
  const nextKits = [...state.kits, createdKit];
  const nextSelection = sanitizeLastSelection(state.lastSelection, nextPresets, nextKits);

  return {
    state: {
      ...state,
      presets: nextPresets,
      kits: nextKits,
      lastSelection: nextSelection,
    },
    kit: createdKit,
    presets: createdPresets,
  };
}

/**
 * Serializes the current persisted state into a versioned offline backup JSON string.
 */
export function exportBackupJson(
  state: PersistedState,
  exportedAt: number = Date.now(),
): string {
  const payload = {
    format: BACKUP_FORMAT,
    version: STORAGE_VERSION,
    exportedAt: Number.isFinite(exportedAt) ? Math.floor(exportedAt) : Date.now(),
    presets: state.presets,
    kits: state.kits,
    settings: state.settings,
    lastSelection: state.lastSelection,
  };
  return JSON.stringify(payload, null, 2);
}

function parseValidatedBackupPayload(
  raw: Record<string, unknown>,
  fallbackTimestamp: number,
): {
  presets: DrumPreset[];
  kits: DrumKit[];
  settings: Partial<TunerSettings> | null;
  lastSelection: Partial<LastSelection> | undefined;
} {
  if (raw.format !== undefined && raw.format !== BACKUP_FORMAT) {
    throw new Error(`지원하지 않는 백업 파일 형식입니다: ${String(raw.format)}`);
  }
  if (raw.version !== undefined && raw.version !== STORAGE_VERSION) {
    throw new Error(`지원하지 않는 백업 버전입니다: ${String(raw.version)}`);
  }

  const source =
    raw.format === BACKUP_FORMAT && isRecord(raw.state) ? raw.state : raw;

  if (source.version !== undefined && source.version !== STORAGE_VERSION) {
    throw new Error(`지원하지 않는 백업 데이터 버전입니다: ${String(source.version)}`);
  }

  const hasPresetsArray = Array.isArray(source.presets);
  const hasKitsArray = Array.isArray(source.kits);

  if (
    (!hasPresetsArray && !hasKitsArray) ||
    (source.presets !== undefined && !hasPresetsArray) ||
    (source.kits !== undefined && !hasKitsArray)
  ) {
    throw new Error('백업 파일에 유효한 프리셋 또는 드럼셋 배열이 포함되어 있지 않습니다.');
  }

  const rawPresets = hasPresetsArray ? (source.presets as unknown[]) : [];
  const rawKits = hasKitsArray ? (source.kits as unknown[]) : [];

  const presets: DrumPreset[] = [];
  const seenPresetIds = new Set<string>();

  for (const item of rawPresets) {
    if (!isRecord(item)) {
      continue;
    }
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!rawId || seenPresetIds.has(rawId)) {
      continue;
    }
    try {
      const name = validateName(item.name as string);
      const targetHz = validateTargetHz(item.targetHz as number);
      const resoHz =
        item.resoHz === undefined || item.resoHz === null
          ? null
          : validateTargetHz(item.resoHz as number);
      const drumType: DrumType =
        item.drumType === undefined
          ? 'generic'
          : isValidDrumType(item.drumType)
            ? item.drumType
            : (() => {
                throw new RangeError('Invalid drumType');
              })();
      const snareWires: boolean =
        typeof item.snareWires === 'boolean' ? item.snareWires : drumType === 'snare';
      const updatedAt =
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : fallbackTimestamp;

      presets.push({
        id: rawId,
        name,
        targetHz,
        resoHz,
        drumType,
        snareWires,
        updatedAt,
      });
      seenPresetIds.add(rawId);
    } catch {
      continue;
    }
  }

  const kits: DrumKit[] = [];
  const seenKitIds = new Set<string>();

  for (const item of rawKits) {
    if (!isRecord(item)) {
      continue;
    }
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!rawId || seenKitIds.has(rawId) || !Array.isArray(item.presetIds)) {
      continue;
    }
    try {
      const name = validateName(item.name as string);
      const presetIds = filterValidPresetIds(item.presetIds as string[], presets);
      const updatedAt =
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : fallbackTimestamp;
      kits.push({
        id: rawId,
        name,
        presetIds,
        updatedAt,
      });
      seenKitIds.add(rawId);
    } catch {
      continue;
    }
  }

  const isEmptyCanonicalBackup =
    raw.format === BACKUP_FORMAT &&
    hasPresetsArray &&
    hasKitsArray &&
    rawPresets.length === 0 &&
    rawKits.length === 0;

  if (presets.length === 0 && kits.length === 0 && !isEmptyCanonicalBackup) {
    throw new Error('가져올 수 있는 유효한 프리셋이나 드럼셋이 없습니다.');
  }

  let parsedSettings: Partial<TunerSettings> | null = null;
  if (isRecord(source.settings)) {
    const candidate: Partial<TunerSettings> = {};
    let hasAnyValidSetting = false;

    if (source.settings.toleranceHz !== undefined) {
      try {
        candidate.toleranceHz = validateToleranceHz(source.settings.toleranceHz as number);
        hasAnyValidSetting = true;
      } catch {
        // Ignore invalid field
      }
    }
    if (source.settings.gateThresholdDb !== undefined) {
      try {
        candidate.gateThresholdDb = validateGateThresholdDb(
          source.settings.gateThresholdDb as number,
        );
        hasAnyValidSetting = true;
      } catch {
        // Ignore invalid field
      }
    }
    if (typeof source.settings.targetFilterEnabled === 'boolean') {
      candidate.targetFilterEnabled = source.settings.targetFilterEnabled;
      hasAnyValidSetting = true;
    }
    if (source.settings.targetFilterSpanPct !== undefined) {
      try {
        candidate.targetFilterSpanPct = validateTargetFilterSpanPct(
          source.settings.targetFilterSpanPct as number,
        );
        hasAnyValidSetting = true;
      } catch {
        // Ignore invalid field
      }
    }

    if (hasAnyValidSetting) {
      parsedSettings = candidate;
    }
  }

  const lastSelection = isRecord(source.lastSelection)
    ? (source.lastSelection as Partial<LastSelection>)
    : undefined;

  return {
    presets,
    kits,
    settings: parsedSettings,
    lastSelection,
  };
}

/**
 * Validates and imports an offline JSON backup (`drum_tuner_backup_v1` or raw `drum_tuner_v1`)
 * using either `'replace'` (full overwrite) or `'merge'` (collision-safe ID remapping).
 */
export function importBackupJson(
  currentState: PersistedState,
  rawJson: string,
  mode: BackupImportMode,
  now: number = Date.now(),
): ImportBackupResult {
  if (mode !== 'merge' && mode !== 'replace') {
    throw new Error(`올바르지 않은 백업 가져오기 모드입니다: ${String(mode)}`);
  }

  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    throw new Error('백업 JSON 데이터가 비어 있습니다.');
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(rawJson);
  } catch {
    throw new Error('백업 파일이 올바른 JSON 형식이 아닙니다.');
  }

  if (!isRecord(parsedUnknown)) {
    throw new Error('백업 데이터는 JSON 객체 형식이어야 합니다.');
  }

  const safeNow = Number.isFinite(now) ? now : Date.now();
  const validated = parseValidatedBackupPayload(parsedUnknown, safeNow);

  if (mode === 'replace') {
    const nextSettings: TunerSettings = validated.settings
      ? {
          toleranceHz: validated.settings.toleranceHz ?? currentState.settings.toleranceHz,
          gateThresholdDb:
            validated.settings.gateThresholdDb ?? currentState.settings.gateThresholdDb,
          targetFilterEnabled:
            validated.settings.targetFilterEnabled ?? currentState.settings.targetFilterEnabled,
          targetFilterSpanPct:
            validated.settings.targetFilterSpanPct ?? currentState.settings.targetFilterSpanPct,
        }
      : { ...currentState.settings };

    const nextSelection = sanitizeLastSelection(
      validated.lastSelection ?? currentState.lastSelection,
      validated.presets,
      validated.kits,
    );

    return {
      state: {
        version: STORAGE_VERSION,
        presets: validated.presets,
        kits: validated.kits,
        settings: nextSettings,
        lastSelection: nextSelection,
      },
      importedPresetCount: validated.presets.length,
      importedKitCount: validated.kits.length,
    };
  }

  // mode === 'merge': preserve existing items, assign fresh unique IDs, and remap kit.presetIds
  const usedPresetIds = new Set(currentState.presets.map((p) => p.id));
  const usedKitIds = new Set(currentState.kits.map((k) => k.id));
  const presetIdRemap = new Map<string, string>();

  const mergedNewPresets: DrumPreset[] = validated.presets.map((preset) => {
    const freshId = generateUniqueId('preset', usedPresetIds);
    presetIdRemap.set(preset.id, freshId);
    return {
      ...preset,
      id: freshId,
      updatedAt: safeNow,
    };
  });

  const mergedNewKits: DrumKit[] = validated.kits.map((kit) => {
    const freshKitId = generateUniqueId('kit', usedKitIds);
    const remappedPresetIds = kit.presetIds
      .map((oldId) => presetIdRemap.get(oldId))
      .filter((newId): newId is string => typeof newId === 'string');

    return {
      ...kit,
      id: freshKitId,
      presetIds: remappedPresetIds,
      updatedAt: safeNow,
    };
  });

  const nextPresets = [...currentState.presets, ...mergedNewPresets];
  const nextKits = [...currentState.kits, ...mergedNewKits];
  const nextSelection = sanitizeLastSelection(
    currentState.lastSelection,
    nextPresets,
    nextKits,
  );

  return {
    state: {
      ...currentState,
      presets: nextPresets,
      kits: nextKits,
      lastSelection: nextSelection,
    },
    importedPresetCount: mergedNewPresets.length,
    importedKitCount: mergedNewKits.length,
  };
}
