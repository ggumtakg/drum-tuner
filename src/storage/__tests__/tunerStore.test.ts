import { describe, expect, it } from 'vitest';
import { calculateDrumKitPlan } from '../../dsp/index.ts';
import {
  BACKUP_FORMAT,
  STORAGE_KEY,
  addKit,
  addKitWithPresets,
  addPreset,
  deleteKit,
  deletePreset,
  exportBackupJson,
  importBackupJson,
  loadState,
  saveState,
  updateKit,
  updateLastSelection,
  updatePreset,
  updateSettings,
  type StorageLike,
} from '../tunerStore.ts';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
  };
}

describe('tunerStore', () => {
  it('seeds default 4-piece drum kit and default settings on first load', () => {
    const storage = createMemoryStorage();
    const state = loadState(storage);

    expect(state.version).toBe(1);
    expect(state.presets.map((p) => [p.name, p.targetHz, p.resoHz, p.drumType, p.snareWires])).toEqual([
      ['킥', 60, null, 'kick', false],
      ['플로어탐', 90, null, 'tom', false],
      ['랙탐', 135, null, 'tom', false],
      ['스네어', 230, 340, 'snare', true],
    ]);
    expect(state.kits).toHaveLength(1);
    expect(state.kits[0].name).toBe('기본 4기통 드럼셋');
    expect(state.kits[0].presetIds).toEqual(state.presets.map((p) => p.id));
    expect(state.lastSelection).toMatchObject({
      activeHead: 'batter',
      manualResoHz: null,
      manualDrumType: 'generic',
      manualSnareWires: false,
    });
    expect(state.settings).toEqual({
      toleranceHz: 1.0,
      gateThresholdDb: -36,
      targetFilterEnabled: true,
      targetFilterSpanPct: 40,
    });
  });

  it('supports preset and kit CRUD, filters invalid presetIds, and atomically cleans kit refs on preset deletion', () => {
    const storage = createMemoryStorage();
    let state = loadState(storage);

    // Add preset with decimal rounding and whitespace trimming
    state = addPreset(state, {
      id: 'preset-tom2',
      name: '  하이탐  ',
      targetHz: 162.34,
      now: 2000,
    });
    const added = state.presets.find((p) => p.id === 'preset-tom2');
    expect(added).toEqual({
      id: 'preset-tom2',
      name: '하이탐',
      targetHz: 162.3,
      resoHz: null,
      drumType: 'generic',
      snareWires: false,
      updatedAt: 2000,
    });

    // Update preset
    state = updatePreset(state, 'preset-tom2', {
      name: '스몰탐',
      targetHz: 165.76,
      now: 2100,
    });
    expect(state.presets.find((p) => p.id === 'preset-tom2')).toEqual({
      id: 'preset-tom2',
      name: '스몰탐',
      targetHz: 165.8,
      resoHz: null,
      drumType: 'generic',
      snareWires: false,
      updatedAt: 2100,
    });

    // Add kit with a nonexistent presetId that must be stripped
    state = addKit(state, {
      id: 'kit-live',
      name: '라이브 세트',
      presetIds: ['preset-kick', 'does-not-exist', 'preset-tom2'],
      now: 2200,
    });
    expect(state.kits.find((k) => k.id === 'kit-live')?.presetIds).toEqual([
      'preset-kick',
      'preset-tom2',
    ]);

    // Select the last item in kit-live so we verify activeKitIndex clamping when deleted
    state = updateLastSelection(state, {
      mode: 'kit',
      activeKitId: 'kit-live',
      activeKitIndex: 1,
      activePresetId: 'preset-tom2',
    });
    expect(state.lastSelection.activeKitIndex).toBe(1);

    // Delete preset-tom2 -> removed from kit-live & lastSelection safely adjusted
    state = deletePreset(state, 'preset-tom2', 2300);
    expect(state.presets.some((p) => p.id === 'preset-tom2')).toBe(false);
    expect(state.kits.find((k) => k.id === 'kit-live')?.presetIds).toEqual(['preset-kick']);
    expect(state.lastSelection.activeKitIndex).toBe(0);
    expect(state.lastSelection.activePresetId).not.toBe('preset-tom2');

    // Update kit to empty -> mode safely falls back to 'single'
    state = updateKit(state, 'kit-live', { presetIds: [] });
    expect(state.lastSelection.mode).toBe('single');

    // Delete kit
    state = deleteKit(state, 'kit-live');
    expect(state.kits.some((k) => k.id === 'kit-live')).toBe(false);
  });

  it('rejects out-of-range frequencies, invalid names, and invalid settings', () => {
    const state = loadState(createMemoryStorage());

    expect(() => addPreset(state, { name: '초저음', targetHz: 29.9 })).toThrow();
    expect(() => addPreset(state, { name: '초고음', targetHz: 600.1 })).toThrow();
    expect(() => addPreset(state, { name: 'NaN', targetHz: Number.NaN })).toThrow();
    expect(() => addPreset(state, { name: '   ', targetHz: 100 })).toThrow();
    expect(() => addPreset(state, { name: 'a'.repeat(41), targetHz: 100 })).toThrow();

    expect(() => addKit(state, { name: '   ', presetIds: [] })).toThrow();

    expect(() => updateSettings(state, { toleranceHz: 0.1 })).toThrow();
    expect(() => updateSettings(state, { toleranceHz: 5.1 })).toThrow();
    expect(() => updateSettings(state, { gateThresholdDb: -61 })).toThrow();
    expect(() => updateSettings(state, { gateThresholdDb: -5 })).toThrow();
    expect(() => updateSettings(state, { targetFilterSpanPct: 10 })).toThrow();
  });

  it('safely recovers from corrupted JSON or incompatible schema', () => {
    const brokenJsonStorage = createMemoryStorage();
    brokenJsonStorage.setItem(STORAGE_KEY, '{not valid json');
    const recovered1 = loadState(brokenJsonStorage);
    expect(recovered1.presets).toHaveLength(4);
    expect(recovered1.kits[0].name).toBe('기본 4기통 드럼셋');

    const wrongVersionStorage = createMemoryStorage();
    wrongVersionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 99, presets: [], kits: [] }),
    );
    const recovered2 = loadState(wrongVersionStorage);
    expect(recovered2.version).toBe(1);
    expect(recovered2.presets).toHaveLength(4);

    // Partially corrupted items inside valid version 1 payload should be sanitized
    const partialCorruptStorage = createMemoryStorage();
    partialCorruptStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: [
          { id: 'p1', name: '스네어', targetHz: 210, updatedAt: 100 },
          { id: 'p-bad', name: '', targetHz: 9999, updatedAt: 100 },
        ],
        kits: [
          { id: 'k1', name: '내 세트', presetIds: ['p1', 'p-bad'], updatedAt: 100 },
        ],
        settings: {
          toleranceHz: 99,
          gateThresholdDb: -30,
          targetFilterEnabled: false,
          targetFilterSpanPct: 50,
        },
        lastSelection: {
          mode: 'kit',
          activeKitId: 'k1',
          activeKitIndex: 99,
          activePresetId: 'p-bad',
          manualTargetHz: 210,
        },
      }),
    );
    const recovered3 = loadState(partialCorruptStorage);
    expect(recovered3.presets).toHaveLength(1);
    expect(recovered3.kits[0].presetIds).toEqual(['p1']);
    expect(recovered3.settings).toEqual({
      toleranceHz: 1.0,
      gateThresholdDb: -30,
      targetFilterEnabled: false,
      targetFilterSpanPct: 50,
    });
    expect(recovered3.lastSelection.activeKitIndex).toBe(0);
    expect(recovered3.lastSelection.activePresetId).toBe('p1');
  });

  it('persists and restores state cleanly through storage round-trip', () => {
    const storage = createMemoryStorage();
    let state = loadState(storage);
    state = addPreset(state, { id: 'p-piccolo', name: '피콜로 스네어', targetHz: 265.5, now: 5000 });
    state = updateSettings(state, {
      toleranceHz: 0.5,
      gateThresholdDb: -28,
      targetFilterEnabled: false,
      targetFilterSpanPct: 30,
    });
    state = updateLastSelection(state, {
      mode: 'single',
      activePresetId: 'p-piccolo',
      manualTargetHz: 265.5,
    });

    expect(saveState(state, storage)).toBe(true);
    expect(storage.store.has(STORAGE_KEY)).toBe(true);

    const restored = loadState(storage);
    expect(restored).toEqual(state);
  });

  it('preserves explicit activePresetId: null for manual frequency input mode across storage round-trip', () => {
    const storage = createMemoryStorage();
    let state = loadState(storage);

    state = updateLastSelection(state, {
      mode: 'single',
      activePresetId: null,
      manualTargetHz: 175,
    });

    expect(state.lastSelection.mode).toBe('single');
    expect(state.lastSelection.activePresetId).toBeNull();
    expect(state.lastSelection.manualTargetHz).toBe(175);

    expect(saveState(state, storage)).toBe(true);
    const restored = loadState(storage);
    expect(restored.lastSelection.mode).toBe('single');
    expect(restored.lastSelection.activePresetId).toBeNull();
    expect(restored.lastSelection.manualTargetHz).toBe(175);
  });

  it('loads legacy v1 JSON without resoHz/drumType/activeHead fields safely (100% backward compatible)', () => {
    const legacyStorage = createMemoryStorage();
    legacyStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: [
          { id: 'legacy-kick', name: '킥', targetHz: 58, updatedAt: 1000 },
          { id: 'legacy-snare', name: '스네어', targetHz: 210, updatedAt: 1001 },
        ],
        kits: [
          {
            id: 'legacy-kit',
            name: '구 드럼셋',
            presetIds: ['legacy-kick', 'legacy-snare'],
            updatedAt: 1002,
          },
        ],
        settings: {
          toleranceHz: 1.5,
          gateThresholdDb: -32,
          targetFilterEnabled: true,
          targetFilterSpanPct: 35,
        },
        lastSelection: {
          mode: 'kit',
          activePresetId: 'legacy-kick',
          activeKitId: 'legacy-kit',
          activeKitIndex: 1,
          manualTargetHz: 210,
        },
      }),
    );

    const state = loadState(legacyStorage);
    expect(state.version).toBe(1);
    expect(state.presets).toEqual([
      {
        id: 'legacy-kick',
        name: '킥',
        targetHz: 58,
        resoHz: null,
        drumType: 'generic',
        snareWires: false,
        updatedAt: 1000,
      },
      {
        id: 'legacy-snare',
        name: '스네어',
        targetHz: 210,
        resoHz: null,
        drumType: 'generic',
        snareWires: false,
        updatedAt: 1001,
      },
    ]);
    expect(state.lastSelection).toEqual({
      mode: 'kit',
      activePresetId: 'legacy-kick',
      activeKitId: 'legacy-kit',
      activeKitIndex: 1,
      manualTargetHz: 210,
      activeHead: 'batter',
      manualResoHz: null,
      manualDrumType: 'generic',
      manualSnareWires: false,
    });
  });

  it('supports dual-head presets, validates resoHz bounds, and clamps activeHead to batter on single-head targets', () => {
    const storage = createMemoryStorage();
    let state = loadState(storage);

    // Reject out-of-range resoHz
    expect(() =>
      addPreset(state, { name: '잘못된 하피1', targetHz: 200, resoHz: 29.9 }),
    ).toThrow();
    expect(() =>
      addPreset(state, { name: '잘못된 하피2', targetHz: 200, resoHz: 600.1 }),
    ).toThrow();

    // Add dual-head snare (snareWires defaults to true when drumType === 'snare')
    state = addPreset(state, {
      id: 'preset-brass-snare',
      name: '브라스 스네어',
      targetHz: 235.24,
      resoHz: 352.66,
      drumType: 'snare',
      now: 6000,
    });
    expect(state.presets.find((p) => p.id === 'preset-brass-snare')).toEqual({
      id: 'preset-brass-snare',
      name: '브라스 스네어',
      targetHz: 235.2,
      resoHz: 352.7,
      drumType: 'snare',
      snareWires: true,
      updatedAt: 6000,
    });

    // Select dual-head preset and switch activeHead to 'reso'
    state = updateLastSelection(state, {
      mode: 'single',
      activePresetId: 'preset-brass-snare',
      activeHead: 'reso',
    });
    expect(state.lastSelection.activeHead).toBe('reso');

    // Persist and restore dual-head selection
    expect(saveState(state, storage)).toBe(true);
    expect(loadState(storage)).toEqual(state);

    // Convert preset back to single-head (resoHz: null) -> activeHead must reset to 'batter'
    state = updatePreset(state, 'preset-brass-snare', {
      resoHz: null,
      snareWires: false,
      now: 6100,
    });
    expect(state.presets.find((p) => p.id === 'preset-brass-snare')?.resoHz).toBeNull();
    expect(state.presets.find((p) => p.id === 'preset-brass-snare')?.snareWires).toBe(false);
    expect(state.lastSelection.activeHead).toBe('batter');

    // Kit mode: index 3 is default snare (dual-head) -> activeHead 'reso' allowed; index 0 is kick (single) -> resets to 'batter'
    state = updateLastSelection(state, {
      mode: 'kit',
      activeKitId: 'kit-default-4pc',
      activeKitIndex: 3,
      activeHead: 'reso',
    });
    expect(state.lastSelection.activeHead).toBe('reso');

    state = updateLastSelection(state, { activeKitIndex: 0 });
    expect(state.lastSelection.activeHead).toBe('batter');

    // Manual dual-head mode
    state = updateLastSelection(state, {
      mode: 'single',
      activePresetId: null,
      manualTargetHz: 225,
      manualResoHz: 330.44,
      manualDrumType: 'snare',
      manualSnareWires: true,
      activeHead: 'reso',
    });
    expect(state.lastSelection.activeHead).toBe('reso');
    expect(state.lastSelection.manualResoHz).toBe(330.4);
    expect(state.lastSelection.manualDrumType).toBe('snare');
    expect(state.lastSelection.manualSnareWires).toBe(true);

    // Clearing manualResoHz forces activeHead back to 'batter'
    state = updateLastSelection(state, { manualResoHz: null });
    expect(state.lastSelection.activeHead).toBe('batter');
  });

  it('atomically creates a kit and all its presets via addKitWithPresets and rejects partial invalid batches', () => {
    const initial = loadState(createMemoryStorage());
    const plan = calculateDrumKitPlan({
      templateId: '5pc',
      baseFloorTomHz: 82.4,
      intervalId: 'major3',
      resoFeelId: 'reso-higher',
    });

    const created = addKitWithPresets(initial, {
      kitName: '  스튜디오 5기통  ',
      drums: plan,
      now: 9000,
    });

    expect(created.presets).toHaveLength(5);
    expect(created.kit.name).toBe('스튜디오 5기통');
    expect(created.kit.presetIds).toEqual(created.presets.map((p) => p.id));
    expect(created.state.presets).toHaveLength(initial.presets.length + 5);
    expect(created.state.kits).toHaveLength(initial.kits.length + 1);

    // Atomic validation: if any single drum in the batch is invalid, throws without mutating state
    expect(() =>
      addKitWithPresets(initial, {
        kitName: '손상된 세트',
        drums: [
          { name: '정상 킥', targetHz: 60, drumType: 'kick' },
          { name: '범위초과 탐', targetHz: 850, drumType: 'tom' },
        ],
      }),
    ).toThrow();
    expect(() =>
      addKitWithPresets(initial, {
        kitName: '빈 드럼셋',
        drums: [],
      }),
    ).toThrow();
    expect(initial.presets).toHaveLength(4);
    expect(initial.kits).toHaveLength(1);
  });

  it('exports and imports JSON backups in replace and merge modes with collision-safe ID remapping', () => {
    let sourceState = loadState(createMemoryStorage());
    sourceState = addPreset(sourceState, {
      id: 'preset-custom-snare',
      name: '커스텀 브라스 스네어',
      targetHz: 245,
      resoHz: 360,
      drumType: 'snare',
      now: 10000,
    });
    sourceState = addKit(sourceState, {
      id: 'kit-custom-live',
      name: '공연용 세트',
      presetIds: ['preset-kick', 'preset-custom-snare'],
      now: 10000,
    });
    sourceState = updateSettings(sourceState, {
      toleranceHz: 0.8,
      gateThresholdDb: -30,
    });

    const backupJson = exportBackupJson(sourceState, 1234567890);
    const parsedBackup = JSON.parse(backupJson) as { format: string; version: number };
    expect(parsedBackup.format).toBe(BACKUP_FORMAT);
    expect(parsedBackup.version).toBe(1);

    // 1. Replace mode restores exact presets, kits, and valid settings
    const freshTarget = loadState(createMemoryStorage());
    const replaced = importBackupJson(freshTarget, backupJson, 'replace', 20000);
    expect(replaced.importedPresetCount).toBe(5);
    expect(replaced.importedKitCount).toBe(2);
    expect(replaced.state.presets.map((p) => p.id)).toEqual(
      sourceState.presets.map((p) => p.id),
    );
    expect(replaced.state.kits.map((k) => k.id)).toEqual(sourceState.kits.map((k) => k.id));
    expect(replaced.state.settings.toleranceHz).toBe(0.8);
    expect(replaced.state.settings.gateThresholdDb).toBe(-30);

    // Also accepts raw drum_tuner_v1 object without 'format' wrapper and preserves current settings when omitted
    const rawV1WithoutSettings = JSON.stringify({
      version: 1,
      presets: [{ id: 'raw-p1', name: '단독 탐', targetHz: 125, drumType: 'tom' }],
      kits: [{ id: 'raw-k1', name: '단독 세트', presetIds: ['raw-p1'] }],
    });
    const replacedRaw = importBackupJson(replaced.state, rawV1WithoutSettings, 'replace', 21000);
    expect(replacedRaw.state.presets).toHaveLength(1);
    expect(replacedRaw.state.kits[0].presetIds).toEqual(['raw-p1']);
    expect(replacedRaw.state.settings.toleranceHz).toBe(0.8);

    // 2. Merge mode into a state that ALREADY has colliding IDs ('preset-kick', 'kit-default-4pc', etc.)
    const mergeBase = loadState(createMemoryStorage());
    const merged = importBackupJson(mergeBase, backupJson, 'merge', 30000);
    expect(merged.importedPresetCount).toBe(5);
    expect(merged.importedKitCount).toBe(2);
    expect(merged.state.presets).toHaveLength(mergeBase.presets.length + 5);
    expect(merged.state.kits).toHaveLength(mergeBase.kits.length + 2);

    // Every preset ID and kit ID must be strictly unique
    const allPresetIds = merged.state.presets.map((p) => p.id);
    const allKitIds = merged.state.kits.map((k) => k.id);
    expect(new Set(allPresetIds).size).toBe(allPresetIds.length);
    expect(new Set(allKitIds).size).toBe(allKitIds.length);

    // Merged kit's presetIds must point to the newly remapped preset IDs, NOT the original IDs!
    const originalIdSet = new Set(mergeBase.presets.map((p) => p.id));
    const mergedCustomKit = merged.state.kits[merged.state.kits.length - 1];
    expect(mergedCustomKit.name).toBe('공연용 세트');
    expect(mergedCustomKit.presetIds).toHaveLength(2);
    for (const refId of mergedCustomKit.presetIds) {
      expect(originalIdSet.has(refId)).toBe(false);
    }
    const resolvedNames = mergedCustomKit.presetIds.map(
      (id) => merged.state.presets.find((p) => p.id === id)?.name,
    );
    expect(resolvedNames).toEqual(['킥', '커스텀 브라스 스네어']);
  });

  it('rejects malformed, non-object, or empty/corrupted backup JSON payloads with Korean errors', () => {
    const base = loadState(createMemoryStorage());

    expect(() => importBackupJson(base, '', 'merge')).toThrow();
    expect(() => importBackupJson(base, '{broken-json', 'replace')).toThrow();
    expect(() => importBackupJson(base, '[]', 'merge')).toThrow();
    expect(() => importBackupJson(base, '"hello"', 'merge')).toThrow();
    expect(() =>
      importBackupJson(
        base,
        JSON.stringify({ format: 'unknown_format_v9', presets: [], kits: [] }),
        'merge',
      ),
    ).toThrow();
    expect(() =>
      importBackupJson(
        base,
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: 1,
          presets: [{ id: 'bad', name: '', targetHz: 9999 }],
          kits: [],
        }),
        'replace',
      ),
    ).toThrow();
  });
});
