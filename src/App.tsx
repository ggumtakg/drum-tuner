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
import { AnalyzeTab } from './components/AnalyzeTab.tsx';
import { BottomNav, type AppTab } from './components/BottomNav.tsx';
import { InputMeter } from './components/InputMeter.tsx';
import { KitsTab } from './components/KitsTab.tsx';
import { KitStepBar } from './components/KitStepBar.tsx';
import { NoiseSettingsPanel } from './components/NoiseSettingsPanel.tsx';
import { PresetsTab, type PresetFormPayload } from './components/PresetsTab.tsx';
import {
  TargetHeader,
  type QuickSavePresetPayload,
} from './components/TargetHeader.tsx';
import { TuningGauge, type HitNoticeKind } from './components/TuningGauge.tsx';
import {
  evaluateTuning,
  frequencyToNote,
  type DetectedDrumCandidate,
  type DrumHitResult,
  type FrameAnalysisResult,
} from './dsp/index.ts';
import {
  MAX_TARGET_HZ,
  MIN_TARGET_HZ,
  addKit,
  addPreset,
  deleteKit,
  deletePreset,
  loadState,
  saveState,
  updateKit,
  updateLastSelection,
  updatePreset,
  updateSettings,
  type DrumHeadSide,
  type DrumKit,
  type DrumPreset,
  type DrumType,
  type PersistedState,
  type TunerSettings,
} from './storage/tunerStore.ts';

const METER_THROTTLE_MS = 50;

interface LiveMeterState {
  levelDb: number;
  noiseFloorDb: number;
}

interface ActiveTuningContext {
  targetHz: number;
  toleranceHz: number;
  kitId: string | null;
  kitIndex: number | null;
  kitPresetId: string | null;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : '입력 값을 확인해 주세요.';
}

function suggestDualResoHz(batterHz: number, drumType: DrumType): number {
  const ratio = drumType === 'snare' ? 1.45 : 1.2;
  const clamped = Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, batterHz * ratio));
  return Math.round(clamped);
}

export function App() {
  const [state, setState] = useState<PersistedState>(() => loadState());
  const [activeTab, setActiveTab] = useState<AppTab>('tuner');

  // Temporary Hz overrides when nudging frequency inside kit mode without mutating the preset
  const [kitTempTargetHz, setKitTempTargetHz] = useState<number | null>(null);
  const [kitTempResoHz, setKitTempResoHz] = useState<number | null>(null);

  // Ephemeral drum hit simulator controls
  const [wireTension, setWireTension] = useState<SnareWireTension>('medium');
  const [snareWiresOverride, setSnareWiresOverride] = useState<boolean | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  // Ephemeral session state for tuner feedback and kit completion checkmarks
  const [heldHit, setHeldHit] = useState<DrumHitResult | null>(null);
  const [hitNotice, setHitNotice] = useState<HitNoticeKind>(null);
  const [tunedPresetIds, setTunedPresetIds] = useState<Set<string>>(() => new Set());

  // Mic & live meter state
  const [micStatus, setMicStatus] = useState<MicEngineStatus>('idle');
  const [micError, setMicError] = useState<MicEngineError | null>(null);
  const [meter, setMeter] = useState<LiveMeterState>({ levelDb: -96, noiseFloorDb: -60 });
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationProgress, setCalibrationProgress] = useState(0);
  const [calibrationNotice, setCalibrationNotice] = useState<string | null>(null);

  // Continuous reference tone playback state
  const [isTonePlaying, setIsTonePlaying] = useState(false);
  const [toneError, setToneError] = useState<string | null>(null);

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

  // Keep latest tuning context accessible to audio callbacks without recreating the engine
  const tuningContextRef = useRef<ActiveTuningContext>({
    targetHz: activeTargetHz,
    toleranceHz: state.settings.toleranceHz,
    kitId: isKitMode && activeKit ? activeKit.id : null,
    kitIndex: isKitMode && activeKit ? safeKitIndex : null,
    kitPresetId: activeKitPreset?.id ?? null,
  });

  tuningContextRef.current = {
    targetHz: activeTargetHz,
    toleranceHz: state.settings.toleranceHz,
    kitId: isKitMode && activeKit ? activeKit.id : null,
    kitIndex: isKitMode && activeKit ? safeKitIndex : null,
    kitPresetId: activeKitPreset?.id ?? null,
  };

  const lastMeterUpdateRef = useRef<number>(0);
  const micEngineRef = useRef<MicEngine | null>(null);
  const tonePlayerRef = useRef<TonePlayer | null>(null);
  const drumSimulatorRef = useRef<DrumSoundSimulator | null>(null);

  const handleAudioFrame = useCallback((frame: FrameAnalysisResult) => {
    const now = performance.now();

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

    if (frame.hit) {
      if (frame.hit.status === 'valid' && frame.hit.measuredHz !== null) {
        setHeldHit(frame.hit);
        setHitNotice(null);

        const ctx = tuningContextRef.current;
        if (ctx.kitId && ctx.kitPresetId && ctx.kitIndex !== null) {
          const evalResult = evaluateTuning(
            frame.hit.measuredHz,
            ctx.targetHz,
            ctx.toleranceHz,
          );
          if (evalResult.status === 'in-tune') {
            const key = `${ctx.kitId}:${ctx.kitIndex}:${ctx.kitPresetId}`;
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
      } else if (frame.hit.status === 'clipped') {
        setHitNotice('clipped');
      } else if (frame.hit.status === 'low-confidence') {
        setHitNotice('low-confidence');
      }
    }

    if (now - lastMeterUpdateRef.current >= METER_THROTTLE_MS) {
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

  const playSimulatedHit = useCallback(async (params: DrumHitSimParams) => {
    const simulator = drumSimulatorRef.current;
    if (!simulator) {
      return;
    }
    setSimError(null);
    const played = await simulator.playHit(params);
    if (!played) {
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
    setIsTonePlaying(false);
  }, []);

  // Sync DSP analyzer configuration whenever target Hz or settings change
  useEffect(() => {
    micEngineRef.current?.updateConfig({
      targetHz: activeTargetHz,
      gateThresholdDb: state.settings.gateThresholdDb,
      targetFilterEnabled: state.settings.targetFilterEnabled,
      targetFilterSpanPct: state.settings.targetFilterSpanPct,
    });
  }, [
    activeTargetHz,
    state.settings.gateThresholdDb,
    state.settings.targetFilterEnabled,
    state.settings.targetFilterSpanPct,
  ]);

  const clearMeasurement = useCallback(() => {
    setHeldHit(null);
    setHitNotice(null);
    micEngineRef.current?.clearCapture();
  }, []);

  const clearTransientDrumOverrides = useCallback(() => {
    setKitTempTargetHz(null);
    setKitTempResoHz(null);
    setSnareWiresOverride(null);
    setSimError(null);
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
  }, []);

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

  const handleChangeActiveHead = useCallback(
    (nextHead: DrumHeadSide) => {
      if (!isDualHead || nextHead === activeHead) {
        return;
      }
      clearMeasurement();
      setState((prev) => updateLastSelection(prev, { activeHead: nextHead }));
    },
    [isDualHead, activeHead, clearMeasurement],
  );

  const handleToggleDualHead = useCallback(() => {
    if (isKitMode) {
      return;
    }
    clearMeasurement();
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
    clearMeasurement,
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
      clearMeasurement();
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
    [activeKit, activeKitPresets, clearTransientDrumOverrides, clearMeasurement],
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

  // Preset CRUD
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
        clearTransientDrumOverrides();
        // Clear session tuned checkmarks for this preset since its target may have changed
        setTunedPresetIds((prev) => {
          let changed = false;
          const updated = new Set<string>();
          for (const key of prev) {
            if (key.endsWith(`:${id}`)) {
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
    [state, clearTransientDrumOverrides],
  );

  const handleDeletePreset = useCallback(
    (id: string) => {
      clearTransientDrumOverrides();
      setState((prev) => deletePreset(prev, id));
    },
    [clearTransientDrumOverrides],
  );

  const handleSelectPreset = useCallback(
    (preset: DrumPreset) => {
      clearTransientDrumOverrides();
      clearMeasurement();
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
    [clearTransientDrumOverrides, clearMeasurement],
  );

  // Kit CRUD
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
    [state],
  );

  const handleDeleteKit = useCallback(
    (id: string) => {
      clearTransientDrumOverrides();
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
    [clearTransientDrumOverrides],
  );

  const handleStartKitTuning = useCallback(
    (kit: DrumKit) => {
      const firstPresetId = kit.presetIds.find((id) => presetMap.has(id));
      if (!firstPresetId) {
        return;
      }
      const firstPreset = presetMap.get(firstPresetId)!;
      clearTransientDrumOverrides();
      clearMeasurement();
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
    [presetMap, clearTransientDrumOverrides, clearMeasurement],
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
      clearMeasurement();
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
    [clearTransientDrumOverrides, clearMeasurement],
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
          <div className="tab-stack">
            {isKitMode && activeKit && (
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

            <TuningGauge
              targetHz={activeTargetHz}
              toleranceHz={state.settings.toleranceHz}
              heldHit={heldHit}
              hitNotice={hitNotice}
              isMicRunning={micStatus === 'running'}
              onResetMeasurement={clearMeasurement}
            />

            <InputMeter
              micStatus={micStatus}
              micError={micError}
              levelDb={meter.levelDb}
              noiseFloorDb={meter.noiseFloorDb}
              gateThresholdDb={state.settings.gateThresholdDb}
              isCalibrating={isCalibrating}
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
            activePresetId={isKitMode ? activeKitPreset?.id ?? null : state.lastSelection.activePresetId}
            onAddPreset={handleAddPreset}
            onUpdatePreset={handleUpdatePreset}
            onDeletePreset={handleDeletePreset}
            onSelectPreset={handleSelectPreset}
          />
        )}

        {activeTab === 'kits' && (
          <KitsTab
            kits={state.kits}
            presets={state.presets}
            activeKitId={state.lastSelection.activeKitId}
            isKitMode={isKitMode}
            onAddKit={handleAddKit}
            onUpdateKit={handleUpdateKit}
            onDeleteKit={handleDeleteKit}
            onStartKitTuning={handleStartKitTuning}
          />
        )}

        {activeTab === 'analyze' && (
          <AnalyzeTab
            onPreviewCandidate={handlePreviewCandidate}
            onApplyCandidateToTuner={handleApplyCandidateToTuner}
            onSaveCandidatePreset={handleSaveCandidatePreset}
            simError={simError}
          />
        )}
      </main>

      <BottomNav
        activeTab={activeTab}
        isMicRunning={micStatus === 'running'}
        presetCount={state.presets.length}
        kitCount={state.kits.length}
        onSelectTab={setActiveTab}
      />
    </div>
  );
}

export default App;
