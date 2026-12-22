import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DrumSoundSimulator,
  type DrumHitSimParams,
  type SnareWireTension,
} from './audio/drumSimulator.ts';
import {
  MicEngine,
  type MicEngineError,
  type MicEngineStatus,
} from './audio/micEngine.ts';
import { TonePlayer } from './audio/tonePlayer.ts';
import { ScreenWakeLockManager } from './audio/wakeLock.ts';
import { AnalyzeTab } from './components/AnalyzeTab.tsx';
import { BottomNav, type AppTab } from './components/BottomNav.tsx';
import { InputMeter } from './components/InputMeter.tsx';
import { KitsTab } from './components/KitsTab.tsx';
import { KitStepBar } from './components/KitStepBar.tsx';
import { LugTunerPanel } from './components/LugTunerPanel.tsx';
import { NoiseSettingsPanel } from './components/NoiseSettingsPanel.tsx';
import {
  PresetsTab,
  type BackupImportFeedback,
  type PresetFormPayload,
} from './components/PresetsTab.tsx';
import {
  TargetHeader,
  type QuickSavePresetPayload,
} from './components/TargetHeader.tsx';
import { TuningGauge, type HitNoticeKind } from './components/TuningGauge.tsx';
import { TuningGuideModal } from './components/TuningGuideModal.tsx';
import { UpdateNoticeBanner } from './components/UpdateNoticeBanner.tsx';
import {
  DEFAULT_DRUM_BAND,
  LUG_DRUM_BAND,
  computeLugBandpassRange,
  evaluateLugMeasurements,
  evaluateTuning,
  frequencyToNote,
  getNextStarLug,
  type BandpassRange,
  type CalculatedKitDrum,
  type DetectedDrumCandidate,
  type DrumHitResult,
  type FrameAnalysisResult,
  type LugCount,
  type LugReferenceMode,
} from './dsp/index.ts';
import {
  MAX_TARGET_HZ,
  MIN_TARGET_HZ,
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
  type BackupImportMode,
  type DrumHeadSide,
  type DrumKit,
  type DrumPreset,
  type DrumType,
  type PersistedState,
  type TunerSettings,
} from './storage/tunerStore.ts';
import {
  CURRENT_APP_VERSION,
  checkLatestGitHubRelease,
  dismissUpdateVersion,
  type ReleaseUpdateInfo,
} from './update/githubReleaseChecker.ts';

export type TunerSubMode = 'center' | 'free' | 'lug';

const METER_THROTTLE_MS = 50;

const TUNER_MODE_OPTIONS: ReadonlyArray<{ id: TunerSubMode; label: string }> = [
  { id: 'center', label: '센터 조율' },
  { id: 'free', label: '자유 측정' },
  { id: 'lug', label: '러그 균등' },
];

export function resolveTunerModeCustomBand(options: {
  tunerMode: TunerSubMode;
  lugFocusFilterEnabled: boolean;
  lugReferenceHz: number | null;
}): BandpassRange | null {
  if (options.tunerMode === 'center') {
    return null;
  }
  if (options.tunerMode === 'free') {
    return DEFAULT_DRUM_BAND;
  }
  if (
    options.lugFocusFilterEnabled &&
    options.lugReferenceHz !== null &&
    Number.isFinite(options.lugReferenceHz) &&
    options.lugReferenceHz > 0
  ) {
    return computeLugBandpassRange(options.lugReferenceHz, 35);
  }
  return LUG_DRUM_BAND;
}

interface LiveMeterState {
  levelDb: number;
  noiseFloorDb: number;
}

interface LugHistoryEntry {
  measurements: Record<number, number>;
  selectedLug: number;
  lastMeasuredLug: number | null;
}

interface LugSessionState {
  measurements: Record<number, number>;
  selectedLug: number;
  lastMeasuredLug: number | null;
  history: LugHistoryEntry[];
}

interface ActiveTuningContext {
  tunerMode: TunerSubMode;
  lugCount: LugCount;
  targetHz: number;
  toleranceHz: number;
  activeHead: DrumHeadSide;
  isDualHead: boolean;
  kitId: string | null;
  kitIndex: number | null;
  kitPresetId: string | null;
}

export function remapTunedPresetIdsOnDelete(
  tunedPresetIds: ReadonlySet<string>,
  kits: readonly DrumKit[],
  presets: readonly DrumPreset[],
  deletedPresetId: string,
): Set<string> {
  if (tunedPresetIds.size === 0) {
    return new Set();
  }

  const validPresetIds = new Set(presets.map((p) => p.id));
  const kitIndexRemap = new Map<string, Map<number, number>>();
  for (const kit of kits) {
    const validSlots = kit.presetIds.filter((pid) => validPresetIds.has(pid));
    const indexMap = new Map<number, number>();
    let nextIdx = 0;
    for (let oldIdx = 0; oldIdx < validSlots.length; oldIdx++) {
      if (validSlots[oldIdx] !== deletedPresetId) {
        indexMap.set(oldIdx, nextIdx);
        nextIdx++;
      }
    }
    kitIndexRemap.set(kit.id, indexMap);
  }

  const nextSet = new Set<string>();
  for (const rawKey of tunedPresetIds) {
    const parts = rawKey.split(':');
    if (parts.length !== 3 && parts.length !== 4) {
      continue;
    }
    const [kitId, rawIdx, presetId, headSuffix] = parts;
    if (presetId === deletedPresetId) {
      continue;
    }
    const oldIdx = Number(rawIdx);
    if (!Number.isInteger(oldIdx) || oldIdx < 0) {
      continue;
    }
    const indexMap = kitIndexRemap.get(kitId);
    const newIdx = indexMap?.get(oldIdx);
    if (newIdx === undefined) {
      continue;
    }
    nextSet.add(
      headSuffix
        ? `${kitId}:${newIdx}:${presetId}:${headSuffix}`
        : `${kitId}:${newIdx}:${presetId}`,
    );
  }

  return nextSet;
}

function doesTunedKeyReferencePreset(key: string, presetId: string): boolean {
  const parts = key.split(':');
  if (parts.length !== 3 && parts.length !== 4) {
    return false;
  }
  return parts[2] === presetId;
}

function createEmptyLugSession(): LugSessionState {
  return {
    measurements: {},
    selectedLug: 1,
    lastMeasuredLug: null,
    history: [],
  };
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : '입력 값을 확인해 주세요.';
}

function suggestDualResoHz(batterHz: number, drumType: DrumType): number {
  const ratio = drumType === 'snare' ? Math.pow(2, 7 / 12) : Math.pow(2, 3 / 12);
  const clamped = Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, batterHz * ratio));
  return Math.round(clamped * 10) / 10;
}

export function App() {
  const [state, setState] = useState<PersistedState>(() => loadState());
  const [activeTab, setActiveTab] = useState<AppTab>('tuner');
  const [analyzeVisited, setAnalyzeVisited] = useState(false);
  const [tunerMode, setTunerMode] = useState<TunerSubMode>('center');
  const [guideOpen, setGuideOpen] = useState(false);

  // Temporary Hz overrides when nudging frequency inside kit mode without mutating the preset
  const [kitTempTargetHz, setKitTempTargetHz] = useState<number | null>(null);
  const [kitTempResoHz, setKitTempResoHz] = useState<number | null>(null);

  // Ephemeral drum hit simulator controls
  const [wireTension, setWireTension] = useState<SnareWireTension>('medium');
  const [snareWiresOverride, setSnareWiresOverride] = useState<boolean | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  // Ephemeral session state for tuner feedback, recent hits, and kit completion checkmarks
  const [heldHit, setHeldHit] = useState<DrumHitResult | null>(null);
  const [recentHits, setRecentHits] = useState<number[]>([]);
  const [lastValidDrumHz, setLastValidDrumHz] = useState<number | null>(null);
  const [hitNotice, setHitNotice] = useState<HitNoticeKind>(null);
  const [tunedPresetIds, setTunedPresetIds] = useState<Set<string>>(() => new Set());

  // Ephemeral Lug Equalizer mode state
  const [lugCount, setLugCount] = useState<LugCount>(8);
  const [lugToleranceHz, setLugToleranceHz] = useState<number>(1.5);
  const [lugReferenceMode, setLugReferenceMode] = useState<LugReferenceMode>('average');
  const [lugFocusFilterEnabled, setLugFocusFilterEnabled] = useState<boolean>(true);
  const [lugSession, setLugSession] = useState<LugSessionState>(() => createEmptyLugSession());

  // Mic, internal capture & Screen Wake Lock state
  const [micStatus, setMicStatus] = useState<MicEngineStatus>('idle');
  const [micError, setMicError] = useState<MicEngineError | null>(null);
  const [isInternalCapturing, setIsInternalCapturing] = useState(false);
  const [isWakeLockActive, setIsWakeLockActive] = useState(false);
  const [meter, setMeter] = useState<LiveMeterState>({ levelDb: -96, noiseFloorDb: -60 });
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationProgress, setCalibrationProgress] = useState(0);
  const [calibrationNotice, setCalibrationNotice] = useState<string | null>(null);

  // Continuous reference tone playback state
  const [isTonePlaying, setIsTonePlaying] = useState(false);
  const [toneError, setToneError] = useState<string | null>(null);

  // GitHub latest release update notification & manual check state
  const isNativeApp =
    typeof window !== 'undefined' &&
    Boolean(
      (
        window as Window & {
          Capacitor?: { isNativePlatform?: () => boolean };
        }
      ).Capacitor?.isNativePlatform?.(),
    );
  const [availableUpdate, setAvailableUpdate] = useState<ReleaseUpdateInfo | null>(
    null,
  );
  const [isUpdateBannerDismissed, setIsUpdateBannerDismissed] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [updateCheckFeedback, setUpdateCheckFeedback] = useState<string | null>(
    null,
  );
  const manualCheckTriggeredRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    let cancelled = false;
    const timerId = window.setTimeout(() => {
      if (cancelled || manualCheckTriggeredRef.current) {
        return;
      }
      void checkLatestGitHubRelease({ force: false }).then((result) => {
        if (cancelled || manualCheckTriggeredRef.current) {
          return;
        }
        if (result.status === 'update-available') {
          setAvailableUpdate(result.update);
          setIsUpdateBannerDismissed(result.dismissed);
        } else if (result.status === 'up-to-date') {
          setAvailableUpdate(null);
        }
      });
    }, 1200);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, []);

  const handleDismissUpdateBanner = useCallback(() => {
    if (availableUpdate) {
      dismissUpdateVersion(availableUpdate.latestVersion);
    }
    setIsUpdateBannerDismissed(true);
  }, [availableUpdate]);

  const handleManualCheckUpdate = useCallback(async () => {
    manualCheckTriggeredRef.current = true;
    setIsCheckingUpdate(true);
    setUpdateCheckFeedback(null);
    try {
      const res = await checkLatestGitHubRelease({ force: true });
      if (res.status === 'update-available') {
        setAvailableUpdate(res.update);
        setIsUpdateBannerDismissed(false);
        setUpdateCheckFeedback(
          `새 버전 v${res.update.latestVersion}이(가) 출시되었습니다.`,
        );
      } else if (res.status === 'up-to-date') {
        setAvailableUpdate(null);
        setUpdateCheckFeedback(
          `현재 최신 버전(v${CURRENT_APP_VERSION})을 사용 중입니다 ✓`,
        );
      } else if (res.status === 'offline') {
        setUpdateCheckFeedback(
          '오프라인 상태입니다. 인터넷 연결 후 다시 확인해 주세요.',
        );
      } else {
        setUpdateCheckFeedback(res.message);
      }
    } finally {
      setIsCheckingUpdate(false);
    }
  }, []);

  // Persist every state change to localStorage
  useEffect(() => {
    saveState(state);
  }, [state]);

  // Resolve active presets & kit from canonical persisted state
  const presetMap = useMemo(
    () => new Map(state.presets.map((preset) => [preset.id, preset])),
    [state.presets],
  );

  const activeKit = useMemo(() => {
    if (!state.lastSelection.activeKitId) {
      return null;
    }
    return state.kits.find((kit) => kit.id === state.lastSelection.activeKitId) ?? null;
  }, [state.kits, state.lastSelection.activeKitId]);

  const activeKitPresets = useMemo(() => {
    if (!activeKit) {
      return [];
    }
    return activeKit.presetIds
      .map((id) => presetMap.get(id))
      .filter((preset): preset is DrumPreset => Boolean(preset));
  }, [activeKit, presetMap]);

  const isKitMode =
    state.lastSelection.mode === 'kit' && activeKit !== null && activeKitPresets.length > 0;

  const safeKitIndex = isKitMode
    ? Math.max(0, Math.min(activeKitPresets.length - 1, state.lastSelection.activeKitIndex))
    : 0;

  const activeKitPreset = isKitMode ? activeKitPresets[safeKitIndex] : null;
  const activeSinglePreset =
    !isKitMode && state.lastSelection.activePresetId !== null
      ? presetMap.get(state.lastSelection.activePresetId) ?? null
      : null;

  const activePreset = isKitMode ? activeKitPreset : activeSinglePreset;

  const activeBatterHz = isKitMode
    ? (kitTempTargetHz ?? activeKitPreset?.targetHz ?? state.lastSelection.manualTargetHz)
    : (activeSinglePreset?.targetHz ?? state.lastSelection.manualTargetHz);

  const activeResoHz = isKitMode
    ? (kitTempResoHz !== null ? kitTempResoHz : (activeKitPreset?.resoHz ?? null))
    : activeSinglePreset
      ? (activeSinglePreset.resoHz ?? null)
      : state.lastSelection.manualResoHz;

  const isDualHead = activeResoHz !== null;
  const activeHead: DrumHeadSide =
    isDualHead && state.lastSelection.activeHead === 'reso' ? 'reso' : 'batter';

  const activeTargetHz =
    activeHead === 'reso' && activeResoHz !== null ? activeResoHz : activeBatterHz;

  const activeDrumType: DrumType = isKitMode
    ? (activeKitPreset?.drumType ?? 'generic')
    : activeSinglePreset
      ? (activeSinglePreset.drumType ?? 'generic')
      : state.lastSelection.manualDrumType;

  const baseSnareWires: boolean = isKitMode
    ? (activeKitPreset?.snareWires ?? activeDrumType === 'snare')
    : activeSinglePreset
      ? (activeSinglePreset.snareWires ?? activeDrumType === 'snare')
      : state.lastSelection.manualSnareWires;

  const activeSnareWires =
    snareWiresOverride !== null ? snareWiresOverride : baseSnareWires;

  const isBatterOverridden =
    isKitMode &&
    kitTempTargetHz !== null &&
    activeKitPreset !== null &&
    Math.abs(kitTempTargetHz - activeKitPreset.targetHz) >= 0.05;

  const isResoOverridden =
    isKitMode &&
    kitTempResoHz !== null &&
    activeKitPreset !== null &&
    activeKitPreset.resoHz != null &&
    Math.abs(kitTempResoHz - activeKitPreset.resoHz) >= 0.05;

  const isTemporaryOverride = isBatterOverridden || isResoOverridden;

  // Evaluate current lug state to derive referenceHz for dynamic lug bandpass focusing
  const lugEval = useMemo(
    () =>
      evaluateLugMeasurements({
        lugCount,
        measurements: lugSession.measurements,
        toleranceHz: lugToleranceHz,
        referenceMode: lugReferenceMode,
      }),
    [lugCount, lugSession.measurements, lugToleranceHz, lugReferenceMode],
  );

  const activeCustomBand = useMemo(
    () =>
      resolveTunerModeCustomBand({
        tunerMode,
        lugFocusFilterEnabled,
        lugReferenceHz: lugEval.referenceHz,
      }),
    [tunerMode, lugFocusFilterEnabled, lugEval.referenceHz],
  );

  const activeLugBand: BandpassRange =
    tunerMode === 'lug' && activeCustomBand !== null
      ? activeCustomBand
      : lugFocusFilterEnabled && lugEval.referenceHz !== null
        ? computeLugBandpassRange(lugEval.referenceHz, 35)
        : LUG_DRUM_BAND;

  const customBandModeLabel =
    tunerMode === 'free'
      ? '자유 측정 전대역'
      : tunerMode === 'lug'
        ? lugFocusFilterEnabled && lugEval.referenceHz !== null
          ? '러그 기준 ±35% 집중'
          : '러그 엣지 광대역'
        : null;

  // Keep latest tuning context accessible to audio callbacks without recreating the engine
  const tuningContextRef = useRef<ActiveTuningContext>({
    tunerMode,
    lugCount,
    targetHz: activeTargetHz,
    toleranceHz: state.settings.toleranceHz,
    activeHead,
    isDualHead,
    kitId: isKitMode && activeKit ? activeKit.id : null,
    kitIndex: isKitMode && activeKit ? safeKitIndex : null,
    kitPresetId: activeKitPreset?.id ?? null,
  });

  tuningContextRef.current = {
    tunerMode,
    lugCount,
    targetHz: activeTargetHz,
    toleranceHz: state.settings.toleranceHz,
    activeHead,
    isDualHead,
    kitId: isKitMode && activeKit ? activeKit.id : null,
    kitIndex: isKitMode && activeKit ? safeKitIndex : null,
    kitPresetId: activeKitPreset?.id ?? null,
  };

  const activeTabRef = useRef<AppTab>(activeTab);
  activeTabRef.current = activeTab;
  const isInternalCapturingRef = useRef<boolean>(isInternalCapturing);
  isInternalCapturingRef.current = isInternalCapturing;
  const ignoreMicUntilRef = useRef<number>(0);

  const lastMeterUpdateRef = useRef<number>(0);
  const micEngineRef = useRef<MicEngine | null>(null);
  const tonePlayerRef = useRef<TonePlayer | null>(null);
  const drumSimulatorRef = useRef<DrumSoundSimulator | null>(null);
  const wakeLockRef = useRef<ScreenWakeLockManager | null>(null);

  useEffect(() => {
    if (activeTab === 'analyze') {
      setAnalyzeVisited(true);
    }
  }, [activeTab]);

  const handleSelectTab = useCallback((nextTab: AppTab) => {
    if (nextTab === 'analyze') {
      setAnalyzeVisited(true);
    }
    setActiveTab(nextTab);
  }, []);

  const handleAudioFrame = useCallback((frame: FrameAnalysisResult) => {
    const now = performance.now();
    const isOnTunerTab = activeTabRef.current === 'tuner';

    setIsCalibrating(frame.isCalibrating);

    if (frame.calibrationResult) {
      const { noiseFloorDb, recommendedGateThresholdDb } = frame.calibrationResult;
      setCalibrationProgress(0);
      setState((prev) =>
        updateSettings(prev, { gateThresholdDb: recommendedGateThresholdDb }),
      );
      setCalibrationNotice(
        `주변 소음 ${Math.round(noiseFloorDb)} dB 측정 완료 · 게이트 ${recommendedGateThresholdDb} dB 자동 적용`,
      );
    } else if (frame.isCalibrating) {
      if (now - lastMeterUpdateRef.current >= METER_THROTTLE_MS) {
        setCalibrationProgress(frame.calibrationProgress);
      }
    } else {
      setCalibrationProgress(0);
    }

    const shouldIgnoreHit =
      !isOnTunerTab ||
      Boolean(tonePlayerRef.current?.isPlaying()) ||
      now < ignoreMicUntilRef.current;

    if (frame.hit && !shouldIgnoreHit) {
      if (frame.hit.status === 'valid' && frame.hit.measuredHz !== null) {
        const measuredHz = frame.hit.measuredHz;
        const ctx = tuningContextRef.current;
        setHitNotice(null);

        if (ctx.tunerMode === 'lug') {
          setLugSession((prev) => {
            const currentLug =
              prev.selectedLug >= 1 && prev.selectedLug <= ctx.lugCount
                ? prev.selectedLug
                : 1;
            const roundedHz = Math.round(measuredHz * 10) / 10;
            const nextMeasurements: Record<number, number> = {
              ...prev.measurements,
              [currentLug]: roundedHz,
            };
            const nextSelectedLug = getNextStarLug(
              ctx.lugCount,
              currentLug,
              nextMeasurements,
            );
            return {
              measurements: nextMeasurements,
              selectedLug: nextSelectedLug,
              lastMeasuredLug: currentLug,
              history: [
                ...prev.history.slice(-29),
                {
                  measurements: prev.measurements,
                  selectedLug: currentLug,
                  lastMeasuredLug: prev.lastMeasuredLug,
                },
              ],
            };
          });
        } else {
          setHeldHit(frame.hit);
          const roundedHit = Math.round(measuredHz * 10) / 10;
          setRecentHits((prev) => [...prev.slice(-4), roundedHit]);
          if (measuredHz >= MIN_TARGET_HZ && measuredHz <= MAX_TARGET_HZ) {
            setLastValidDrumHz(roundedHit);
          }

          // Kit completion checkmarks are strictly recorded ONLY in 'center' mode
          if (
            ctx.tunerMode === 'center' &&
            ctx.kitId &&
            ctx.kitPresetId &&
            ctx.kitIndex !== null
          ) {
            const evalResult = evaluateTuning(
              measuredHz,
              ctx.targetHz,
              ctx.toleranceHz,
            );
            if (evalResult.status === 'in-tune') {
              const headSide: DrumHeadSide =
                ctx.isDualHead && ctx.activeHead === 'reso' ? 'reso' : 'batter';
              const key = `${ctx.kitId}:${ctx.kitIndex}:${ctx.kitPresetId}:${headSide}`;
              setTunedPresetIds((prev) => {
                if (prev.has(key)) {
                  return prev;
                }
                const next = new Set(prev);
                next.add(key);
                return next;
              });
            }
          }
        }
      } else if (frame.hit.status === 'clipped') {
        setHitNotice('clipped');
      } else if (frame.hit.status === 'low-confidence') {
        setHitNotice('low-confidence');
      }
    }

    if (isOnTunerTab && now - lastMeterUpdateRef.current >= METER_THROTTLE_MS) {
      lastMeterUpdateRef.current = now;
      setMeter({
        levelDb: frame.levelDb,
        noiseFloorDb: frame.noiseFloorDb,
      });
    }
  }, []);

  // Initialize MicEngine once and clean up completely on unmount
  useEffect(() => {
    const engine = new MicEngine(
      {
        targetHz: tuningContextRef.current.targetHz,
        gateThresholdDb: state.settings.gateThresholdDb,
        targetFilterEnabled: state.settings.targetFilterEnabled,
        targetFilterSpanPct: state.settings.targetFilterSpanPct,
        customBand: activeCustomBand,
      },
      {
        onFrame: handleAudioFrame,
        onStatusChange: (status) => {
          setMicStatus(status);
          if (status === 'running') {
            setMicError(null);
          } else if (status === 'idle' || status === 'error') {
            setIsCalibrating(false);
            setCalibrationProgress(0);
            if (status === 'idle') {
              setMeter({ levelDb: -96, noiseFloorDb: -60 });
            }
          }
        },
        onError: (error) => {
          setMicError(error);
          setIsCalibrating(false);
          setCalibrationProgress(0);
        },
      },
    );

    micEngineRef.current = engine;

    return () => {
      engine.stop();
      micEngineRef.current = null;
    };
    // Intentionally initialize engine once; dynamic config updates are synced below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleAudioFrame]);

  // Initialize single ScreenWakeLockManager instance and dispose cleanly on unmount
  useEffect(() => {
    const wakeLock = new ScreenWakeLockManager({
      onChange: (active) => {
        setIsWakeLockActive(active);
      },
    });
    wakeLockRef.current = wakeLock;

    return () => {
      wakeLock.dispose();
      wakeLockRef.current = null;
    };
  }, []);

  const shouldKeepScreenAwake = micStatus === 'running' || isInternalCapturing;

  useEffect(() => {
    const wakeLock = wakeLockRef.current;
    if (!wakeLock) {
      setIsWakeLockActive(false);
      return;
    }
    const pending = wakeLock.setActive(shouldKeepScreenAwake);
    setIsWakeLockActive(shouldKeepScreenAwake ? wakeLock.hasActiveLock() : false);
    void pending.finally(() => {
      if (wakeLockRef.current === wakeLock) {
        setIsWakeLockActive(wakeLock.hasActiveLock());
      }
    });
  }, [shouldKeepScreenAwake]);

  // Initialize TonePlayer once and clean up completely on unmount
  useEffect(() => {
    const player = new TonePlayer();
    tonePlayerRef.current = player;

    return () => {
      player.dispose();
      tonePlayerRef.current = null;
    };
  }, []);

  // Initialize DrumSoundSimulator once and clean up completely on unmount
  useEffect(() => {
    const simulator = new DrumSoundSimulator();
    drumSimulatorRef.current = simulator;

    return () => {
      simulator.dispose();
      drumSimulatorRef.current = null;
    };
  }, []);

  // Update reference tone frequency in real time without stopping playback
  useEffect(() => {
    if (tonePlayerRef.current?.isPlaying()) {
      tonePlayerRef.current.setFrequency(activeTargetHz);
    }
  }, [activeTargetHz]);

  // Sync DSP analyzer configuration whenever target Hz, settings, or mode customBand change
  useEffect(() => {
    micEngineRef.current?.updateConfig({
      targetHz: activeTargetHz,
      gateThresholdDb: state.settings.gateThresholdDb,
      targetFilterEnabled: state.settings.targetFilterEnabled,
      targetFilterSpanPct: state.settings.targetFilterSpanPct,
      customBand: activeCustomBand,
    });
  }, [
    activeTargetHz,
    state.settings.gateThresholdDb,
    state.settings.targetFilterEnabled,
    state.settings.targetFilterSpanPct,
    activeCustomBand,
  ]);

  const playSimulatedHit = useCallback(async (params: DrumHitSimParams) => {
    const simulator = drumSimulatorRef.current;
    if (!simulator) {
      return;
    }
    ignoreMicUntilRef.current = performance.now() + 700;
    micEngineRef.current?.clearCapture();
    setSimError(null);
    const played = await simulator.playHit(params);
    if (played) {
      ignoreMicUntilRef.current = Math.max(
        ignoreMicUntilRef.current,
        performance.now() + 700,
      );
      micEngineRef.current?.clearCapture();
    } else {
      setSimError('이 브라우저에서는 타격 미리듣기를 재생할 수 없습니다.');
    }
  }, []);

  const handleToggleTone = useCallback(async () => {
    const player = tonePlayerRef.current;
    if (!player) {
      return;
    }
    if (player.isPlaying()) {
      player.stop();
      micEngineRef.current?.clearCapture();
      setIsTonePlaying(false);
      return;
    }
    setToneError(null);
    const started = await player.start(tuningContextRef.current.targetHz);
    if (started) {
      setIsTonePlaying(true);
    } else {
      setIsTonePlaying(false);
      setToneError('이 브라우저에서는 기준음 재생을 시작할 수 없습니다.');
    }
  }, []);

  const handleStopTone = useCallback(() => {
    tonePlayerRef.current?.stop();
    micEngineRef.current?.clearCapture();
    setIsTonePlaying(false);
  }, []);

  const handleBeforeStartInternalCapture = useCallback(() => {
    if (tonePlayerRef.current?.isPlaying()) {
      handleStopTone();
    }
    if (micEngineRef.current?.isRunning()) {
      micEngineRef.current.stop();
    }
  }, [handleStopTone]);

  // Auto-stop continuous reference tone & pause microphone when app goes to background
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') {
        return;
      }
      if (tonePlayerRef.current?.isPlaying()) {
        handleStopTone();
      }
      if (!isInternalCapturingRef.current && micEngineRef.current?.isRunning()) {
        micEngineRef.current.stop();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [handleStopTone]);

  const clearMeasurement = useCallback(() => {
    setHeldHit(null);
    setRecentHits([]);
    setHitNotice(null);
    micEngineRef.current?.clearCapture();
  }, []);

  const resetLugSession = useCallback(() => {
    setLugSession(createEmptyLugSession());
    setHitNotice(null);
    micEngineRef.current?.clearCapture();
  }, []);

  const resetAllDrumMeasurements = useCallback(() => {
    setHeldHit(null);
    setRecentHits([]);
    setHitNotice(null);
    setLugSession(createEmptyLugSession());
    micEngineRef.current?.clearCapture();
  }, []);

  const clearTransientDrumOverrides = useCallback(() => {
    setKitTempTargetHz(null);
    setKitTempResoHz(null);
    setSnareWiresOverride(null);
    setSimError(null);
  }, []);

  const handleSelectTunerMode = useCallback(
    (nextMode: TunerSubMode) => {
      if (nextMode === tunerMode) {
        return;
      }
      if (tunerMode === 'lug' || nextMode === 'lug') {
        setHeldHit(null);
        setRecentHits([]);
      }
      setHitNotice(null);
      micEngineRef.current?.clearCapture();
      setTunerMode(nextMode);
    },
    [tunerMode],
  );

  // Lug equalizer interactions
  const handleChangeLugCount = useCallback((nextCount: LugCount) => {
    setLugCount(nextCount);
    setLugSession(createEmptyLugSession());
    setHitNotice(null);
    micEngineRef.current?.clearCapture();
  }, []);

  const handleSelectLugNode = useCallback((lugIndex: number) => {
    setLugSession((prev) => ({
      ...prev,
      selectedLug: lugIndex,
    }));
    setHitNotice(null);
    micEngineRef.current?.clearCapture();
  }, []);

  const handleUndoLugHit = useCallback(() => {
    setLugSession((prev) => {
      if (prev.history.length === 0) {
        return prev;
      }
      const restored = prev.history[prev.history.length - 1];
      return {
        measurements: restored.measurements,
        selectedLug: restored.selectedLug,
        lastMeasuredLug: restored.lastMeasuredLug,
        history: prev.history.slice(0, -1),
      };
    });
    setHitNotice(null);
  }, []);

  const handleToggleMic = useCallback(async () => {
    const engine = micEngineRef.current;
    if (!engine) {
      return;
    }
    if (engine.isRunning()) {
      engine.stop();
      return;
    }
    setMicError(null);
    await engine.start();
  }, []);

  const handleRetryMic = useCallback(async () => {
    const engine = micEngineRef.current;
    if (!engine) {
      return;
    }
    setMicError(null);
    engine.stop();
    await engine.start();
  }, []);

  const handleStartCalibration = useCallback(async () => {
    const engine = micEngineRef.current;
    if (!engine) {
      return;
    }
    if (tonePlayerRef.current?.isPlaying()) {
      handleStopTone();
    }
    setCalibrationNotice(null);
    setMicError(null);

    if (!engine.isRunning()) {
      const started = await engine.start();
      if (!started) {
        return;
      }
    }

    if (engine.startCalibration(2000)) {
      setIsCalibrating(true);
      setCalibrationProgress(0);
    }
  }, [handleStopTone]);

  const handleCancelCalibration = useCallback(() => {
    micEngineRef.current?.cancelCalibration();
    setIsCalibrating(false);
    setCalibrationProgress(0);
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<TunerSettings>) => {
    setState((prev) => {
      try {
        return updateSettings(prev, patch);
      } catch {
        return prev;
      }
    });
  }, []);

  // Target frequency changes in Tuner tab (applies to whichever head is currently active)
  const handleChangeTargetHz = useCallback(
    (nextHz: number) => {
      if (activeHead === 'reso' && isDualHead) {
        if (isKitMode && activeKitPreset) {
          if (
            activeKitPreset.resoHz != null &&
            Math.abs(nextHz - activeKitPreset.resoHz) < 0.05
          ) {
            setKitTempResoHz(null);
          } else {
            setKitTempResoHz(nextHz);
          }
          return;
        }

        setSnareWiresOverride(null);
        setState((prev) =>
          updateLastSelection(prev, {
            mode: 'single',
            activePresetId: null,
            manualTargetHz: activeBatterHz,
            manualResoHz: nextHz,
            manualDrumType: activeDrumType,
            manualSnareWires: activeSnareWires,
            activeHead: 'reso',
          }),
        );
        return;
      }

      if (isKitMode && activeKitPreset) {
        if (Math.abs(nextHz - activeKitPreset.targetHz) < 0.05) {
          setKitTempTargetHz(null);
        } else {
          setKitTempTargetHz(nextHz);
        }
        return;
      }

      setSnareWiresOverride(null);
      setState((prev) =>
        updateLastSelection(prev, {
          mode: 'single',
          activePresetId: null,
          manualTargetHz: nextHz,
          manualResoHz: activeResoHz,
          manualDrumType: activeDrumType,
          manualSnareWires: activeSnareWires,
          activeHead: 'batter',
        }),
      );
    },
    [
      activeHead,
      isDualHead,
      isKitMode,
      activeKitPreset,
      activeBatterHz,
      activeResoHz,
      activeDrumType,
      activeSnareWires,
    ],
  );

  // Lock free-mode (or center-mode) measured frequency onto active head target and switch to 'center'
  const handleLockMeasuredAsTarget = useCallback(
    (lockedHz: number) => {
      if (tunerMode === 'free' && !isKitMode) {
        clearTransientDrumOverrides();
        setState((prev) =>
          updateLastSelection(prev, {
            mode: 'single',
            activePresetId: null,
            manualTargetHz: lockedHz,
            manualResoHz: null,
            manualDrumType: 'generic',
            manualSnareWires: false,
            activeHead: 'batter',
          }),
        );
        setTunerMode('center');
        return;
      }
      handleChangeTargetHz(lockedHz);
      setTunerMode('center');
    },
    [tunerMode, isKitMode, clearTransientDrumOverrides, handleChangeTargetHz],
  );

  const handleChangeActiveHead = useCallback(
    (nextHead: DrumHeadSide) => {
      if (!isDualHead || nextHead === activeHead) {
        return;
      }
      resetAllDrumMeasurements();
      setState((prev) => updateLastSelection(prev, { activeHead: nextHead }));
    },
    [isDualHead, activeHead, resetAllDrumMeasurements],
  );

  const handleToggleDualHead = useCallback(() => {
    if (isKitMode) {
      return;
    }
    resetAllDrumMeasurements();
    setSnareWiresOverride(null);
    if (isDualHead) {
      setState((prev) =>
        updateLastSelection(prev, {
          mode: 'single',
          activePresetId: null,
          manualTargetHz: activeBatterHz,
          manualResoHz: null,
          manualDrumType: activeDrumType,
          manualSnareWires: activeSnareWires,
          activeHead: 'batter',
        }),
      );
      return;
    }
    const nextResoHz = suggestDualResoHz(activeBatterHz, activeDrumType);
    setState((prev) =>
      updateLastSelection(prev, {
        mode: 'single',
        activePresetId: null,
        manualTargetHz: activeBatterHz,
        manualResoHz: nextResoHz,
        manualDrumType: activeDrumType,
        manualSnareWires: activeSnareWires,
        activeHead: 'batter',
      }),
    );
  }, [
    isKitMode,
    isDualHead,
    activeBatterHz,
    activeDrumType,
    activeSnareWires,
    resetAllDrumMeasurements,
  ]);

  const handleToggleSnareWires = useCallback(() => {
    const nextWires = !activeSnareWires;
    if (!isKitMode && activeSinglePreset === null) {
      setSnareWiresOverride(null);
      setState((prev) => updateLastSelection(prev, { manualSnareWires: nextWires }));
      return;
    }
    setSnareWiresOverride(nextWires === baseSnareWires ? null : nextWires);
  }, [activeSnareWires, isKitMode, activeSinglePreset, baseSnareWires]);

  const handlePlayCurrentHitPreview = useCallback(() => {
    void playSimulatedHit({
      batterHz: activeBatterHz,
      resoHz: activeResoHz,
      drumType: activeDrumType,
      snareWires: activeSnareWires,
      wireTension,
    });
  }, [
    playSimulatedHit,
    activeBatterHz,
    activeResoHz,
    activeDrumType,
    activeSnareWires,
    wireTension,
  ]);

  // Quick-save preset from Tuner tab
  const handleQuickSavePreset = useCallback(
    (payload: QuickSavePresetPayload): string | null => {
      try {
        const nextWithPreset = addPreset(state, {
          name: payload.name,
          targetHz: payload.targetHz,
          resoHz: payload.resoHz,
          drumType: payload.drumType,
          snareWires: payload.snareWires,
        });
        const created = nextWithPreset.presets[nextWithPreset.presets.length - 1];
        if (!isKitMode && created) {
          setSnareWiresOverride(null);
          setState(
            updateLastSelection(nextWithPreset, {
              mode: 'single',
              activePresetId: created.id,
              manualTargetHz: created.targetHz,
              manualResoHz: created.resoHz ?? null,
              manualDrumType: created.drumType ?? 'generic',
              manualSnareWires: created.snareWires ?? false,
              activeHead: created.resoHz != null ? activeHead : 'batter',
            }),
          );
        } else {
          setState(nextWithPreset);
        }
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state, isKitMode, activeHead],
  );

  // Kit navigation
  const handleSelectKitIndex = useCallback(
    (index: number) => {
      if (!activeKit || activeKitPresets.length === 0) {
        return;
      }
      const clamped = Math.max(0, Math.min(activeKitPresets.length - 1, index));
      const nextPreset = activeKitPresets[clamped];
      clearTransientDrumOverrides();
      resetAllDrumMeasurements();
      setState((prev) =>
        updateLastSelection(prev, {
          mode: 'kit',
          activeKitId: activeKit.id,
          activeKitIndex: clamped,
          activePresetId: nextPreset.id,
          manualTargetHz: nextPreset.targetHz,
          manualResoHz: nextPreset.resoHz ?? null,
          manualDrumType: nextPreset.drumType ?? 'generic',
          manualSnareWires: nextPreset.snareWires ?? false,
          activeHead: 'batter',
        }),
      );
    },
    [activeKit, activeKitPresets, clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  const handleExitKitMode = useCallback(() => {
    const keepPresetId = !isTemporaryOverride && activeKitPreset ? activeKitPreset.id : null;
    clearTransientDrumOverrides();
    setState((prev) =>
      updateLastSelection(prev, {
        mode: 'single',
        activePresetId: keepPresetId,
        manualTargetHz: activeBatterHz,
        manualResoHz: activeResoHz,
        manualDrumType: activeDrumType,
        manualSnareWires: activeSnareWires,
        activeHead,
      }),
    );
  }, [
    isTemporaryOverride,
    activeKitPreset,
    activeBatterHz,
    activeResoHz,
    activeDrumType,
    activeSnareWires,
    activeHead,
    clearTransientDrumOverrides,
  ]);

  // Preset CRUD & Offline Backup/Restore
  const handleAddPreset = useCallback(
    (payload: PresetFormPayload): string | null => {
      try {
        const next = addPreset(state, {
          name: payload.name,
          targetHz: payload.targetHz,
          resoHz: payload.resoHz,
          drumType: payload.drumType,
          snareWires: payload.snareWires,
        });
        setState(next);
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state],
  );

  const handleUpdatePreset = useCallback(
    (id: string, payload: PresetFormPayload): string | null => {
      try {
        const next = updatePreset(state, id, {
          name: payload.name,
          targetHz: payload.targetHz,
          resoHz: payload.resoHz,
          drumType: payload.drumType,
          snareWires: payload.snareWires,
        });
        setState(next);
        if (activePreset?.id === id) {
          clearTransientDrumOverrides();
        }
        setTunedPresetIds((prev) => {
          let changed = false;
          const updated = new Set<string>();
          for (const key of prev) {
            if (doesTunedKeyReferencePreset(key, id)) {
              changed = true;
            } else {
              updated.add(key);
            }
          }
          return changed ? updated : prev;
        });
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state, activePreset?.id, clearTransientDrumOverrides],
  );

  const handleDeletePreset = useCallback(
    (id: string) => {
      const isDeletingActivePreset = activePreset?.id === id;
      if (isDeletingActivePreset) {
        clearTransientDrumOverrides();
        resetAllDrumMeasurements();
      }
      setTunedPresetIds((prev) =>
        remapTunedPresetIdsOnDelete(prev, state.kits, state.presets, id),
      );
      setState((prev) => {
        const deletedState = deletePreset(prev, id);
        if (
          prev.lastSelection.mode === 'kit' &&
          prev.lastSelection.activeKitId &&
          !isDeletingActivePreset
        ) {
          const prevValidIds = new Set(prev.presets.map((p) => p.id));
          const prevKit = prev.kits.find(
            (k) => k.id === prev.lastSelection.activeKitId,
          );
          if (prevKit) {
            const prevValidSlots = prevKit.presetIds.filter((pid) =>
              prevValidIds.has(pid),
            );
            const clampedPrevIdx = Math.max(
              0,
              Math.min(prevValidSlots.length - 1, prev.lastSelection.activeKitIndex),
            );
            let removedBefore = 0;
            for (let idx = 0; idx < clampedPrevIdx; idx++) {
              if (prevValidSlots[idx] === id) {
                removedBefore++;
              }
            }
            if (removedBefore > 0) {
              const nextKitIndex = clampedPrevIdx - removedBefore;
              const keptPresetId = prevValidSlots[clampedPrevIdx];
              return updateLastSelection(deletedState, {
                activeKitIndex: nextKitIndex,
                activePresetId: keptPresetId,
              });
            }
          }
        }
        return deletedState;
      });
    },
    [
      activePreset?.id,
      state.kits,
      state.presets,
      clearTransientDrumOverrides,
      resetAllDrumMeasurements,
    ],
  );

  const handleSelectPreset = useCallback(
    (preset: DrumPreset) => {
      clearTransientDrumOverrides();
      resetAllDrumMeasurements();
      setState((prev) =>
        updateLastSelection(prev, {
          mode: 'single',
          activePresetId: preset.id,
          manualTargetHz: preset.targetHz,
          manualResoHz: preset.resoHz ?? null,
          manualDrumType: preset.drumType ?? 'generic',
          manualSnareWires: preset.snareWires ?? false,
          activeHead: 'batter',
        }),
      );
      setActiveTab('tuner');
    },
    [clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  const handleExportBackupJson = useCallback(() => exportBackupJson(state), [state]);

  const handleImportBackupJson = useCallback(
    (rawJson: string, mode: BackupImportMode): BackupImportFeedback => {
      try {
        const imported = importBackupJson(state, rawJson, mode);
        setState(imported.state);
        if (mode === 'replace') {
          clearTransientDrumOverrides();
          resetAllDrumMeasurements();
          setTunedPresetIds(new Set());
        }
        return {
          error: null,
          importedPresetCount: imported.importedPresetCount,
          importedKitCount: imported.importedKitCount,
        };
      } catch (err) {
        return {
          error: getErrorMessage(err),
          importedPresetCount: 0,
          importedKitCount: 0,
        };
      }
    },
    [state, clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  // Kit CRUD & Interval Calculator Creation
  const handleAddKit = useCallback(
    (name: string, presetIds: string[]): string | null => {
      try {
        const next = addKit(state, { name, presetIds });
        setState(next);
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state],
  );

  const handleUpdateKit = useCallback(
    (id: string, name: string, presetIds: string[]): string | null => {
      try {
        const next = updateKit(state, id, { name, presetIds });
        if (state.lastSelection.activeKitId === id) {
          clearTransientDrumOverrides();
          resetAllDrumMeasurements();
        }
        setState(next);
        setTunedPresetIds((prev) => {
          let changed = false;
          const updated = new Set<string>();
          for (const key of prev) {
            if (key.startsWith(`${id}:`)) {
              changed = true;
            } else {
              updated.add(key);
            }
          }
          return changed ? updated : prev;
        });
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state, clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  const handleDeleteKit = useCallback(
    (id: string) => {
      clearTransientDrumOverrides();
      resetAllDrumMeasurements();
      setState((prev) => deleteKit(prev, id));
      setTunedPresetIds((prev) => {
        let changed = false;
        const updated = new Set<string>();
        for (const key of prev) {
          if (key.startsWith(`${id}:`)) {
            changed = true;
          } else {
            updated.add(key);
          }
        }
        return changed ? updated : prev;
      });
    },
    [clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  const handleStartKitTuning = useCallback(
    (kit: DrumKit) => {
      const firstPresetId = kit.presetIds.find((id) => presetMap.has(id));
      if (!firstPresetId) {
        return;
      }
      const firstPreset = presetMap.get(firstPresetId)!;
      clearTransientDrumOverrides();
      resetAllDrumMeasurements();
      setTunerMode('center');
      setState((prev) =>
        updateLastSelection(prev, {
          mode: 'kit',
          activeKitId: kit.id,
          activeKitIndex: 0,
          activePresetId: firstPreset.id,
          manualTargetHz: firstPreset.targetHz,
          manualResoHz: firstPreset.resoHz ?? null,
          manualDrumType: firstPreset.drumType ?? 'generic',
          manualSnareWires: firstPreset.snareWires ?? false,
          activeHead: 'batter',
        }),
      );
      setActiveTab('tuner');
    },
    [presetMap, clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  const handlePreviewCalculatedDrum = useCallback(
    (drum: CalculatedKitDrum) => {
      void playSimulatedHit({
        batterHz: drum.targetHz,
        resoHz: drum.resoHz,
        drumType: drum.drumType,
        snareWires: drum.snareWires,
        wireTension: 'medium',
      });
    },
    [playSimulatedHit],
  );

  const handleCreateCalculatedKit = useCallback(
    (
      kitName: string,
      drums: readonly CalculatedKitDrum[],
      startImmediately: boolean,
    ): string | null => {
      try {
        const created = addKitWithPresets(state, {
          kitName,
          drums: drums.map((drum) => ({
            name: drum.name,
            targetHz: drum.targetHz,
            resoHz: drum.resoHz,
            drumType: drum.drumType,
            snareWires: drum.snareWires,
          })),
        });

        if (startImmediately && created.presets.length > 0) {
          const firstPreset = created.presets[0];
          clearTransientDrumOverrides();
          resetAllDrumMeasurements();
          setTunerMode('center');
          setState(
            updateLastSelection(created.state, {
              mode: 'kit',
              activeKitId: created.kit.id,
              activeKitIndex: 0,
              activePresetId: firstPreset.id,
              manualTargetHz: firstPreset.targetHz,
              manualResoHz: firstPreset.resoHz ?? null,
              manualDrumType: firstPreset.drumType ?? 'generic',
              manualSnareWires: firstPreset.snareWires ?? false,
              activeHead: 'batter',
            }),
          );
          setActiveTab('tuner');
        } else {
          setState(created.state);
        }
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state, clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  // Audio analysis tab actions
  const handlePreviewCandidate = useCallback(
    (candidate: DetectedDrumCandidate) => {
      const isSnare = candidate.drumType === 'snare';
      void playSimulatedHit({
        batterHz: isSnare
          ? (candidate.suggestedBatterHz ?? candidate.estimatedHz)
          : candidate.estimatedHz,
        resoHz: isSnare ? (candidate.suggestedResoHz ?? null) : null,
        drumType: candidate.drumType,
        snareWires: isSnare,
        wireTension: 'medium',
      });
    },
    [playSimulatedHit],
  );

  const handleApplyCandidateToTuner = useCallback(
    (candidate: DetectedDrumCandidate) => {
      const isSnare = candidate.drumType === 'snare';
      const batterHz = isSnare
        ? (candidate.suggestedBatterHz ?? candidate.estimatedHz)
        : candidate.estimatedHz;
      const resoHz = isSnare ? (candidate.suggestedResoHz ?? null) : null;

      clearTransientDrumOverrides();
      resetAllDrumMeasurements();
      setTunerMode('center');
      setState((prev) =>
        updateLastSelection(prev, {
          mode: 'single',
          activePresetId: null,
          manualTargetHz: batterHz,
          manualResoHz: resoHz,
          manualDrumType: candidate.drumType,
          manualSnareWires: isSnare,
          activeHead: 'batter',
        }),
      );
      setActiveTab('tuner');
    },
    [clearTransientDrumOverrides, resetAllDrumMeasurements],
  );

  const handleSaveCandidatePreset = useCallback(
    (candidate: DetectedDrumCandidate): string | null => {
      const isSnare = candidate.drumType === 'snare';
      const batterHz = isSnare
        ? (candidate.suggestedBatterHz ?? candidate.estimatedHz)
        : candidate.estimatedHz;
      const resoHz = isSnare ? (candidate.suggestedResoHz ?? null) : null;

      try {
        const next = addPreset(state, {
          name: candidate.suggestedLabel,
          targetHz: batterHz,
          resoHz,
          drumType: candidate.drumType,
          snareWires: isSnare,
        });
        setState(next);
        return null;
      } catch (err) {
        return getErrorMessage(err);
      }
    },
    [state],
  );

  const activeTargetNote = frequencyToNote(activeTargetHz);
  const formattedTargetHz = Number.isInteger(activeTargetHz)
    ? String(activeTargetHz)
    : activeTargetHz.toFixed(1);

  return (
    <div className="app-shell">
      <main className="app-main">
        {availableUpdate && !isUpdateBannerDismissed && (
          <UpdateNoticeBanner
            update={availableUpdate}
            isNativeApp={isNativeApp}
            onDismiss={handleDismissUpdateBanner}
          />
        )}

        {activeTab !== 'analyze' && isInternalCapturing && (
          <div className="global-capture-banner" role="status" aria-live="polite">
            <div className="global-capture-info">
              <span className="yt-rec-dot" aria-hidden="true" />
              <span className="global-capture-text">유튜브 구간 오디오 캡처 중</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-compact global-capture-goto-btn"
              onClick={() => handleSelectTab('analyze')}
            >
              분석 탭으로 이동
            </button>
          </div>
        )}

        {activeTab !== 'tuner' && isTonePlaying && (
          <div className="global-tone-banner" role="status" aria-live="polite">
            <div className="global-tone-info">
              <span className="tone-live-dot" aria-hidden="true" />
              <span className="global-tone-text tabular">
                기준음 재생 중 ({formattedTargetHz} Hz · {activeTargetNote.label})
              </span>
            </div>
            <button
              type="button"
              className="btn btn-tone-stop-compact btn-compact"
              onClick={handleStopTone}
            >
              ■ 정지
            </button>
          </div>
        )}

        {activeTab === 'tuner' && (
          <div className="tab-stack tuner-tab-stack">
            {/* Top Slim 3-Mode & Tool Bar */}
            <div className="tuner-top-bar">
              <div
                className="tuner-mode-tabs"
                role="tablist"
                aria-label="튜너 측정 모드"
              >
                {TUNER_MODE_OPTIONS.map((option) => {
                  const isSelected = tunerMode === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      className={`tuner-mode-tab ${isSelected ? 'is-active' : ''}`}
                      onClick={() => handleSelectTunerMode(option.id)}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>

              <div className="tuner-top-tools">
                <button
                  type="button"
                  className="btn btn-ghost btn-compact tuner-guide-btn"
                  onClick={() => setGuideOpen(true)}
                >
                  ? 가이드
                </button>
              </div>
            </div>

            {isKitMode && activeKit && tunerMode !== 'free' && (
              <KitStepBar
                kit={activeKit}
                kitPresets={activeKitPresets}
                activeIndex={safeKitIndex}
                tunedPresetIds={tunedPresetIds}
                onSelectIndex={handleSelectKitIndex}
                onExitKitMode={handleExitKitMode}
              />
            )}

            <TargetHeader
              tunerMode={tunerMode}
              mode={isKitMode ? 'kit' : 'single'}
              activePresetName={activePreset?.name ?? null}
              targetHz={activeTargetHz}
              batterHz={activeBatterHz}
              resoHz={activeResoHz}
              activeHead={activeHead}
              drumType={activeDrumType}
              snareWires={activeSnareWires}
              wireTension={wireTension}
              isTemporaryOverride={isTemporaryOverride}
              isTonePlaying={isTonePlaying}
              toneError={toneError}
              simError={simError}
              onChangeTargetHz={handleChangeTargetHz}
              onChangeActiveHead={handleChangeActiveHead}
              onToggleDualHead={handleToggleDualHead}
              onToggleSnareWires={handleToggleSnareWires}
              onChangeWireTension={setWireTension}
              onPlayHitPreview={handlePlayCurrentHitPreview}
              onQuickSavePreset={handleQuickSavePreset}
              onToggleTone={() => {
                void handleToggleTone();
              }}
            />

            {tunerMode === 'lug' ? (
              <LugTunerPanel
                lugCount={lugCount}
                toleranceHz={lugToleranceHz}
                referenceMode={lugReferenceMode}
                focusFilterEnabled={lugFocusFilterEnabled}
                measurements={lugSession.measurements}
                selectedLug={lugSession.selectedLug}
                lastMeasuredLug={lugSession.lastMeasuredLug}
                canUndo={lugSession.history.length > 0}
                hitNotice={hitNotice}
                isMicRunning={micStatus === 'running'}
                activeBand={activeLugBand}
                onChangeLugCount={handleChangeLugCount}
                onChangeToleranceHz={setLugToleranceHz}
                onChangeReferenceMode={setLugReferenceMode}
                onToggleFocusFilter={() => setLugFocusFilterEnabled((prev) => !prev)}
                onSelectLug={handleSelectLugNode}
                onUndo={handleUndoLugHit}
                onReset={resetLugSession}
              />
            ) : (
              <TuningGauge
                tunerMode={tunerMode}
                targetHz={activeTargetHz}
                toleranceHz={state.settings.toleranceHz}
                heldHit={heldHit}
                recentHits={recentHits}
                hitNotice={hitNotice}
                isMicRunning={micStatus === 'running'}
                onResetMeasurement={clearMeasurement}
                onLockMeasuredAsTarget={handleLockMeasuredAsTarget}
              />
            )}

            <InputMeter
              micStatus={micStatus}
              micError={micError}
              levelDb={meter.levelDb}
              noiseFloorDb={meter.noiseFloorDb}
              gateThresholdDb={state.settings.gateThresholdDb}
              isCalibrating={isCalibrating}
              isWakeLockActive={isWakeLockActive}
              onToggleMic={() => {
                void handleToggleMic();
              }}
              onRetryMic={() => {
                void handleRetryMic();
              }}
            />

            <NoiseSettingsPanel
              settings={state.settings}
              targetHz={activeTargetHz}
              activeCustomBand={activeCustomBand}
              customBandModeLabel={customBandModeLabel}
              isCalibrating={isCalibrating}
              calibrationProgress={calibrationProgress}
              calibrationNotice={calibrationNotice}
              onStartCalibration={() => {
                void handleStartCalibration();
              }}
              onCancelCalibration={handleCancelCalibration}
              onUpdateSettings={handleUpdateSettings}
            />
          </div>
        )}

        {activeTab === 'presets' && (
          <PresetsTab
            presets={state.presets}
            kits={state.kits}
            activePresetId={
              isKitMode ? activeKitPreset?.id ?? null : state.lastSelection.activePresetId
            }
            onAddPreset={handleAddPreset}
            onUpdatePreset={handleUpdatePreset}
            onDeletePreset={handleDeletePreset}
            onSelectPreset={handleSelectPreset}
            onExportBackupJson={handleExportBackupJson}
            onImportBackupJson={handleImportBackupJson}
          />
        )}

        {activeTab === 'kits' && (
          <KitsTab
            kits={state.kits}
            presets={state.presets}
            activeKitId={state.lastSelection.activeKitId}
            isKitMode={isKitMode}
            lastMeasuredHz={lastValidDrumHz}
            simError={simError}
            onAddKit={handleAddKit}
            onUpdateKit={handleUpdateKit}
            onDeleteKit={handleDeleteKit}
            onStartKitTuning={handleStartKitTuning}
            onPreviewCalculatedDrum={handlePreviewCalculatedDrum}
            onCreateCalculatedKit={handleCreateCalculatedKit}
          />
        )}

        {(analyzeVisited || activeTab === 'analyze') && (
          <div className="analyze-tab-host" hidden={activeTab !== 'analyze'}>
            <AnalyzeTab
              onPreviewCandidate={handlePreviewCandidate}
              onApplyCandidateToTuner={handleApplyCandidateToTuner}
              onSaveCandidatePreset={handleSaveCandidatePreset}
              onBeforeStartCapture={handleBeforeStartInternalCapture}
              onCaptureStateChange={setIsInternalCapturing}
              simError={simError}
            />
          </div>
        )}
      </main>

      <TuningGuideModal
        isOpen={guideOpen}
        onClose={() => setGuideOpen(false)}
        currentVersion={CURRENT_APP_VERSION}
        availableUpdate={availableUpdate}
        isCheckingUpdate={isCheckingUpdate}
        updateCheckFeedback={updateCheckFeedback}
        isNativeApp={isNativeApp}
        onCheckForUpdates={() => {
          void handleManualCheckUpdate();
        }}
      />

      <BottomNav
        activeTab={activeTab}
        isMicRunning={micStatus === 'running'}
        presetCount={state.presets.length}
        kitCount={state.kits.length}
        onSelectTab={handleSelectTab}
      />
    </div>
  );
}

export default App;
