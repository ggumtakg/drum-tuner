import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  remapTunedPresetIdsOnDelete,
  resolveTunerModeCustomBand,
} from '../../App.tsx';
import {
  DEFAULT_DRUM_BAND,
  DRUM_SIZE_RECOMMENDATIONS,
  LUG_DRUM_BAND,
  computeLugBandpassRange,
  evaluateLugMeasurements,
  type DrumHitResult,
} from '../../dsp/index.ts';
import { createDefaultState } from '../../storage/tunerStore.ts';
import { InputMeter } from '../InputMeter.tsx';
import {
  KitCalculatorPanel,
  validateCalculatorBaseHzText,
} from '../KitCalculatorPanel.tsx';
import { KitsTab } from '../KitsTab.tsx';
import { KitStepBar, isKitSlotTuned } from '../KitStepBar.tsx';
import {
  LugTunerPanel,
  computeLugNodePositionPct,
  formatLastLugActionText,
} from '../LugTunerPanel.tsx';
import {
  PresetsTab,
  applyRecommendationToPresetDraft,
} from '../PresetsTab.tsx';
import { TargetHeader } from '../TargetHeader.tsx';
import { TuningGauge, computeArcDialGeometry } from '../TuningGauge.tsx';
import {
  TuningGuideModal,
  attachModalBackHistoryGuard,
  type ModalHistoryWindowLike,
} from '../TuningGuideModal.tsx';
import { UpdateNoticeBanner } from '../UpdateNoticeBanner.tsx';
import type { ReleaseUpdateInfo } from '../../update/githubReleaseChecker.ts';

const noop = () => undefined;

describe('C10 Stage 2 UI boundaries and representative component paths', () => {
  it('resolves MicEngine customBand per tuner sub-mode (center / free / lug)', () => {
    expect(
      resolveTunerModeCustomBand({
        tunerMode: 'center',
        lugFocusFilterEnabled: true,
        lugReferenceHz: 320,
      }),
    ).toBeNull();

    expect(
      resolveTunerModeCustomBand({
        tunerMode: 'free',
        lugFocusFilterEnabled: true,
        lugReferenceHz: 320,
      }),
    ).toEqual(DEFAULT_DRUM_BAND);

    expect(
      resolveTunerModeCustomBand({
        tunerMode: 'lug',
        lugFocusFilterEnabled: true,
        lugReferenceHz: null,
      }),
    ).toEqual(LUG_DRUM_BAND);

    expect(
      resolveTunerModeCustomBand({
        tunerMode: 'lug',
        lugFocusFilterEnabled: false,
        lugReferenceHz: 360,
      }),
    ).toEqual(LUG_DRUM_BAND);

    expect(
      resolveTunerModeCustomBand({
        tunerMode: 'lug',
        lugFocusFilterEnabled: true,
        lugReferenceHz: 360,
      }),
    ).toEqual(computeLugBandpassRange(360, 35));
  });

  it('maps 180-degree arc dial needle angle strictly inside/outside tolerance arc', () => {
    const idle = computeArcDialGeometry(230, 1.0, null);
    expect(idle.needleAngleDeg).toBe(0);
    expect(idle.toleranceHalfAngleDeg).toBeGreaterThanOrEqual(7);

    const inTuneEdge = computeArcDialGeometry(230, 1.0, -1.0);
    expect(inTuneEdge.needleAngleDeg).toBeCloseTo(-inTuneEdge.toleranceHalfAngleDeg, 5);

    const slightlyLow = computeArcDialGeometry(230, 1.0, -1.5);
    expect(slightlyLow.needleAngleDeg).toBeLessThan(-slightlyLow.toleranceHalfAngleDeg);

    const farHigh = computeArcDialGeometry(230, 1.0, 200);
    expect(farHigh.needleAngleDeg).toBe(farHigh.maxAngleDeg);
  });

  it('renders TuningGauge in free mode with one-tap target lock, clamp notice, recent hits, and overtone toggle', () => {
    const sampleHit: DrumHitResult = {
      status: 'valid',
      measuredHz: 134.8,
      confidence: 0.94,
      rmsDb: -18,
      peak: 0.42,
      timestamp: 1000,
      overtonePeaks: [
        { frequencyHz: 134.8, relativeAmplitude: 1, ratioToFundamental: 1 },
        { frequencyHz: 214.3, relativeAmplitude: 0.52, ratioToFundamental: 1.59 },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(TuningGauge, {
        tunerMode: 'free',
        targetHz: 230,
        toleranceHz: 1.0,
        heldHit: sampleHit,
        recentHits: [131.5, 133.2, 134.8],
        hitNotice: null,
        isMicRunning: true,
        onResetMeasurement: noop,
        onLockMeasuredAsTarget: noop,
      }),
    );

    expect(html).toContain('134.8');
    expect(html).toContain('이 측정값(134.8 Hz)을 목표로 고정');
    expect(html).toContain('131.5');
    expect(html).toContain('133.2');
    expect(html).toContain('배음 피크 보기 ▼');

    // Out-of-bounds (> 600 Hz) hit shows 600.0 Hz clamp guidance
    const highHitHtml = renderToStaticMarkup(
      createElement(TuningGauge, {
        tunerMode: 'free',
        targetHz: 230,
        toleranceHz: 1.0,
        heldHit: { ...sampleHit, measuredHz: 618.4 },
        recentHits: [618.4],
        hitNotice: null,
        isMicRunning: true,
        onResetMeasurement: noop,
        onLockMeasuredAsTarget: noop,
      }),
    );
    expect(highHitHtml).toContain('이 측정값(600.0 Hz)을 목표로 고정');
    expect(highHitHtml).toContain('클램프하여 고정합니다');
  });

  it('renders TargetHeader in free mode banner and compact dual-head first-screen layout', () => {
    const baseProps = {
      mode: 'single' as const,
      activePresetName: '스네어',
      targetHz: 230,
      batterHz: 230,
      resoHz: 340,
      activeHead: 'batter' as const,
      drumType: 'snare' as const,
      snareWires: true,
      wireTension: 'medium' as const,
      isTemporaryOverride: false,
      isTonePlaying: false,
      onChangeTargetHz: noop,
      onChangeActiveHead: noop,
      onToggleDualHead: noop,
      onToggleSnareWires: noop,
      onChangeWireTension: noop,
      onPlayHitPreview: noop,
      onQuickSavePreset: () => null,
      onToggleTone: noop,
    };

    const freeHtml = renderToStaticMarkup(
      createElement(TargetHeader, {
        ...baseProps,
        tunerMode: 'free',
      }),
    );
    expect(freeHtml).toContain('아무 드럼이나 치면 현재 주파수와 가장 가까운 음계를 바로 보여줍니다');
    expect(freeHtml).not.toContain('편집 ▼');

    const compactCenterHtml = renderToStaticMarkup(
      createElement(TargetHeader, {
        ...baseProps,
        activePresetName: null,
        isTemporaryOverride: true,
        tunerMode: 'center',
      }),
    );
    expect(compactCenterHtml).toContain('편집 ▼');
    expect(compactCenterHtml).toContain('상피 (Batter)');
    expect(compactCenterHtml).toContain('하피 (Reso)');
    expect(compactCenterHtml).toContain('하피 뮤트');
    expect(compactCenterHtml).not.toContain('head-guide-line');
    expect(compactCenterHtml).not.toContain('프리셋 저장');
    expect(compactCenterHtml).toContain('230.0 Hz');
    expect(compactCenterHtml).toContain('🔊 기준음');
    expect(compactCenterHtml).toContain('🥁 타격음');
    // Detailed note dropdowns remain collapsed by default to preserve scroll-free first screen
    expect(compactCenterHtml).not.toContain('음이름 직접 입력');

    const resoSnareHtml = renderToStaticMarkup(
      createElement(TargetHeader, {
        ...baseProps,
        activeHead: 'reso',
        tunerMode: 'center',
      }),
    );
    expect(resoSnareHtml).toContain('상피 뮤트·와이어 OFF');

    const slimLugHtml = renderToStaticMarkup(
      createElement(TargetHeader, {
        ...baseProps,
        tunerMode: 'lug',
      }),
    );
    expect(slimLugHtml).toContain('러그 대상');
    expect(slimLugHtml).toContain('상피 230.0 Hz');
    expect(slimLugHtml).toContain('하피로');
    expect(slimLugHtml).toContain('편집 ▼');
    expect(slimLugHtml).not.toContain('🔊 기준음');
    expect(slimLugHtml).not.toContain('상피 (Batter)');
    expect(slimLugHtml).not.toContain('■ 정지');

    const slimLugTonePlayingHtml = renderToStaticMarkup(
      createElement(TargetHeader, {
        ...baseProps,
        tunerMode: 'lug',
        isTonePlaying: true,
      }),
    );
    expect(slimLugTonePlayingHtml).toContain('■ 정지');
  });

  it('positions clockwise lug nodes from 12 o’clock and renders star-pattern guidance & completion', () => {
    const lug1Pos = computeLugNodePositionPct(1, 8);
    expect(lug1Pos.leftPct).toBeCloseTo(50, 5);
    expect(lug1Pos.topPct).toBeLessThan(15);

    const lug3Pos = computeLugNodePositionPct(3, 8); // 3 o'clock (90 deg)
    expect(lug3Pos.leftPct).toBeGreaterThan(85);
    expect(lug3Pos.topPct).toBeCloseTo(50, 5);

    const partialEval = evaluateLugMeasurements({
      lugCount: 8,
      measurements: { 1: 368.0, 5: 362.5 },
      toleranceHz: 1.5,
      referenceMode: 'average',
    });
    const actionText = formatLastLugActionText(partialEval, 5, 3, 1.5);
    expect(actionText).toContain('5번 러그 362.5 Hz');
    expect(actionText).toContain('평균보다');
    expect(actionText).toContain('낮음 → 조금 조이세요 (↑)');

    const lugHtml = renderToStaticMarkup(
      createElement(LugTunerPanel, {
        lugCount: 8,
        toleranceHz: 1.5,
        referenceMode: 'average',
        focusFilterEnabled: true,
        measurements: { 1: 368.0, 5: 362.5 },
        selectedLug: 3,
        lastMeasuredLug: 5,
        canUndo: true,
        hitNotice: null,
        isMicRunning: true,
        activeBand: computeLugBandpassRange(365.25, 35),
        onChangeLugCount: noop,
        onChangeToleranceHz: noop,
        onChangeReferenceMode: noop,
        onToggleFocusFilter: noop,
        onSelectLug: noop,
        onUndo: noop,
        onReset: noop,
      }),
    );
    expect(lugHtml).toContain('3번 러그 앞을 치세요');
    expect(lugHtml).toContain('별 패턴 3/8');
    expect(lugHtml).toContain('↶ 되돌리기');
    expect(lugHtml).not.toContain('lug-count-grid');
    expect(lugHtml).toContain('<select');
    expect(lugHtml).toContain('aria-label="러그 개수 선택"');
    expect(lugHtml).toContain('8러그');
    expect(lugHtml).toContain('aria-label="러그 허용 오차 순환"');
    expect(lugHtml).toContain('±1.5Hz');
    expect(lugHtml).toContain('평균 기준');
    expect(lugHtml).toContain('aria-label="러그 집중 필터"');
    expect(lugHtml).toContain('필터 ON');

    const allBalancedHtml = renderToStaticMarkup(
      createElement(LugTunerPanel, {
        lugCount: 4,
        toleranceHz: 1.5,
        referenceMode: 'average',
        focusFilterEnabled: true,
        measurements: { 1: 320.0, 2: 320.4, 3: 319.8, 4: 320.2 },
        selectedLug: 1,
        lastMeasuredLug: 4,
        canUndo: true,
        hitNotice: null,
        isMicRunning: true,
        activeBand: computeLugBandpassRange(320.1, 35),
        onChangeLugCount: noop,
        onChangeToleranceHz: noop,
        onChangeReferenceMode: noop,
        onToggleFocusFilter: noop,
        onSelectLug: noop,
        onUndo: noop,
        onReset: noop,
      }),
    );
    expect(allBalancedHtml).toContain('모든 러그 균등 완료!');
  });

  it('renders KitCalculatorPanel, KitsTab, PresetsTab backup/recommendations, and TuningGuideModal', () => {
    const defaultState = createDefaultState(1700000000000);

    const kitsHtml = renderToStaticMarkup(
      createElement(KitsTab, {
        kits: defaultState.kits,
        presets: defaultState.presets,
        activeKitId: defaultState.kits[0].id,
        isKitMode: true,
        lastMeasuredHz: 84.6,
        onAddKit: () => null,
        onUpdateKit: () => null,
        onDeleteKit: noop,
        onStartKitTuning: noop,
        onPreviewCalculatedDrum: noop,
        onCreateCalculatedKit: () => null,
      }),
    );
    expect(kitsHtml).toContain('⚡ 간격 계산기');
    expect(kitsHtml).toContain('+ 직접 만들기');

    const calcHtml = renderToStaticMarkup(
      createElement(KitCalculatorPanel, {
        lastMeasuredHz: 84.6,
        onPreviewDrum: noop,
        onSaveCalculatedKit: () => null,
        onClose: noop,
      }),
    );
    expect(calcHtml).toContain('직전 실측값(84.6 Hz) 적용');
    expect(calcHtml).toContain('▶ 세트 연속 시연');
    expect(calcHtml).toContain('저장 후 바로 조율 시작');

    const presetsHtml = renderToStaticMarkup(
      createElement(PresetsTab, {
        presets: defaultState.presets,
        kits: defaultState.kits,
        activePresetId: defaultState.presets[0].id,
        onAddPreset: () => null,
        onUpdatePreset: () => null,
        onDeletePreset: noop,
        onSelectPreset: noop,
        onExportBackupJson: () => '{}',
        onImportBackupJson: () => ({
          error: null,
          importedPresetCount: 0,
          importedKitCount: 0,
        }),
      }),
    );
    expect(presetsHtml).toContain('크기별 권장 주파수 빠른 선택');
    expect(presetsHtml).toContain('데이터 백업 · 복원 (오프라인 JSON)');
    expect(presetsHtml).toContain('⬇ JSON 파일 저장');
    expect(presetsHtml).toContain('📋 백업 JSON 복사');
    expect(presetsHtml).toContain('기존 목록에 병합(추천)');

    expect(
      renderToStaticMarkup(createElement(TuningGuideModal, { isOpen: false, onClose: noop })),
    ).toBe('');
    const modalHtml = renderToStaticMarkup(
      createElement(TuningGuideModal, { isOpen: true, onClose: noop }),
    );
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('실전 드럼 튜닝 가이드');
    expect(modalHtml).toContain('① 기본 순서');
    expect(modalHtml).toContain('② 양면·스네어');
    expect(modalHtml).toContain('③ 러그·소음 팁');
  });

  it('renders InputMeter compact dock with/without Wake Lock badge and KitStepBar inline carousel', () => {
    const activeDockHtml = renderToStaticMarkup(
      createElement(InputMeter, {
        micStatus: 'running',
        micError: null,
        levelDb: -24.2,
        noiseFloorDb: -51.8,
        gateThresholdDb: -36,
        isCalibrating: false,
        isWakeLockActive: true,
        onToggleMic: noop,
        onRetryMic: noop,
      }),
    );
    expect(activeDockHtml).toContain('input-meter-dock');
    expect(activeDockHtml).toContain('입력');
    expect(activeDockHtml).toContain('게이트');
    expect(activeDockHtml).toContain('화면유지');
    expect(activeDockHtml).not.toContain('소음');
    expect(activeDockHtml).toContain('⏸ 일시정지');

    const idleDockHtml = renderToStaticMarkup(
      createElement(InputMeter, {
        micStatus: 'idle',
        micError: null,
        levelDb: -96,
        noiseFloorDb: -60,
        gateThresholdDb: -36,
        isCalibrating: false,
        isWakeLockActive: false,
        onToggleMic: noop,
        onRetryMic: noop,
      }),
    );
    expect(idleDockHtml).not.toContain('화면유지');
    expect(idleDockHtml).toContain('소음');
    expect(idleDockHtml).toContain('🎙 마이크 시작');

    const defaultState = createDefaultState(1700000000000);
    const kitStepHtml = renderToStaticMarkup(
      createElement(KitStepBar, {
        kit: defaultState.kits[0],
        kitPresets: defaultState.presets,
        activeIndex: 1,
        tunedPresetIds: new Set([`${defaultState.kits[0].id}:0:${defaultState.presets[0].id}`]),
        onSelectIndex: noop,
        onExitKitMode: noop,
      }),
    );
    expect(kitStepHtml).toContain('aria-label="이전 드럼"');
    expect(kitStepHtml).toContain('aria-label="다음 드럼"');
    expect(kitStepHtml).toContain('role="tablist"');
  });

  it('closes TuningGuideModal on Android popstate without extra back() and cleans up dummy history on UI close', () => {
    const createFakeWindow = () => {
      const listeners = new Set<EventListener>();
      const pushCalls: unknown[] = [];
      let backCalls = 0;
      const win: ModalHistoryWindowLike & {
        emitPopState: () => void;
        getListenerCount: () => number;
      } = {
        history: {
          pushState(data) {
            pushCalls.push(data);
          },
          back() {
            backCalls++;
            for (const fn of [...listeners]) {
              fn({} as Event);
            }
          },
        },
        addEventListener(type, fn) {
          if (type === 'popstate') {
            listeners.add(fn);
          }
        },
        removeEventListener(type, fn) {
          if (type === 'popstate') {
            listeners.delete(fn);
          }
        },
        emitPopState() {
          for (const fn of [...listeners]) {
            fn({} as Event);
          }
        },
        getListenerCount() {
          return listeners.size;
        },
      };
      return { win, pushCalls, getBackCalls: () => backCalls };
    };

    // 1. Hardware back (popstate): calls onClose once, cleanup must NOT call history.back()
    const env1 = createFakeWindow();
    let popClosed = 0;
    const detach1 = attachModalBackHistoryGuard(() => {
      popClosed++;
    }, env1.win);
    expect(env1.pushCalls).toEqual([{ drumTunerModal: 'guide' }]);
    env1.win.emitPopState();
    expect(popClosed).toBe(1);
    detach1();
    expect(env1.getBackCalls()).toBe(0);
    expect(env1.win.getListenerCount()).toBe(0);

    // 2. UI close (✕ / 확인 / Escape): unsubscribes popstate first, then calls history.back() once
    const env2 = createFakeWindow();
    let uiPopTriggered = 0;
    const detach2 = attachModalBackHistoryGuard(() => {
      uiPopTriggered++;
    }, env2.win);
    expect(env2.pushCalls).toHaveLength(1);
    detach2();
    expect(env2.getBackCalls()).toBe(1);
    expect(uiPopTriggered).toBe(0);
    expect(env2.win.getListenerCount()).toBe(0);

    // 3. Regression: UI close with async browser popstate followed by immediate modal reopen
    // must NOT let the delayed popstate from the closed modal dismiss the newly reopened modal.
    const asyncListeners = new Set<EventListener>();
    const pendingBackQueue: Array<() => void> = [];
    let asyncBackCalls = 0;
    const asyncWin: ModalHistoryWindowLike & {
      emitHardwareBack: () => void;
      flushNextAsyncBack: () => void;
      getListenerCount: () => number;
    } = {
      history: {
        pushState() {
          // no-op
        },
        back() {
          asyncBackCalls++;
          pendingBackQueue.push(() => {
            for (const fn of [...asyncListeners]) {
              fn({} as Event);
            }
          });
        },
      },
      addEventListener(type, fn) {
        if (type === 'popstate') {
          asyncListeners.add(fn);
        }
      },
      removeEventListener(type, fn) {
        if (type === 'popstate') {
          asyncListeners.delete(fn);
        }
      },
      emitHardwareBack() {
        for (const fn of [...asyncListeners]) {
          fn({} as Event);
        }
      },
      flushNextAsyncBack() {
        const next = pendingBackQueue.shift();
        next?.();
      },
      getListenerCount() {
        return asyncListeners.size;
      },
    };

    let firstClosedByPop = 0;
    const detachFirst = attachModalBackHistoryGuard(() => {
      firstClosedByPop++;
    }, asyncWin);
    // Close first modal via UI button (history.back() queues async popstate)
    detachFirst();
    expect(asyncBackCalls).toBe(1);
    expect(firstClosedByPop).toBe(0);

    // Immediately reopen modal BEFORE the async popstate from detachFirst arrives
    let reopenedClosedByPop = 0;
    const detachReopened = attachModalBackHistoryGuard(() => {
      reopenedClosedByPop++;
    }, asyncWin);

    // Delayed popstate from first modal's history.back() arrives now: must NOT close reopened modal
    asyncWin.flushNextAsyncBack();
    expect(reopenedClosedByPop).toBe(0);

    // Real hardware Back press now arrives: MUST close reopened modal cleanly
    asyncWin.emitHardwareBack();
    expect(reopenedClosedByPop).toBe(1);
    detachReopened();
    expect(asyncBackCalls).toBe(1);
    expect(asyncWin.getListenerCount()).toBe(0);
  });

  it('enforces >= 44px touch targets and sticky InputMeter dock in app.css', () => {
    const css = readFileSync(new URL('../../styles/app.css', import.meta.url), 'utf8');

    const protectedSelectors = [
      '.btn',
      '.kit-exit-btn',
      '.kit-carousel-arrow',
      '.quick-nudge-btn',
      '.lug-node',
      '.lug-count-select',
      '.lug-option-btn',
      '.quick-audio-btn',
      '.target-hz-readout-btn',
      '.tuner-mode-tab',
      '.tuner-guide-btn',
      '.update-notice-cta',
      '.update-notice-dismiss',
      '.btn-tone-stop-compact',
      '.global-capture-goto-btn',
    ];

    const ruleRegex = /([^{}@]+)\{([^{}]+)\}/g;
    let match: RegExpExecArray | null;
    const matchedTargets = new Set<string>();

    while ((match = ruleRegex.exec(css)) !== null) {
      const selectorList = match[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const body = match[2];

      for (const target of protectedSelectors) {
        if (selectorList.includes(target)) {
          matchedTargets.add(target);
          const dimRegex = /(?:^|;)\s*(min-width|min-height|width|height)\s*:\s*([0-9.]+)px\b/g;
          let dimMatch: RegExpExecArray | null;
          while ((dimMatch = dimRegex.exec(body)) !== null) {
            const pxValue = Number(dimMatch[2]);
            expect(
              pxValue,
              `${target} ${dimMatch[1]} must be >= 44px (found ${pxValue}px)`,
            ).toBeGreaterThanOrEqual(44);
          }
        }
      }
    }

    for (const requiredSelector of [
      '.kit-exit-btn',
      '.kit-carousel-arrow',
      '.quick-nudge-btn',
      '.lug-node',
      '.lug-count-select',
      '.btn-tone-stop-compact',
      '.global-capture-goto-btn',
    ]) {
      expect(matchedTargets.has(requiredSelector)).toBe(true);
    }

    const stickyDockMatch = css.match(
      /\.tuner-tab-stack\s+\.input-meter-card\s*\{([^}]+)\}/,
    );
    expect(stickyDockMatch).not.toBeNull();
    expect(stickyDockMatch![1]).toContain('position: sticky');
    expect(css).toContain('repeat(4, minmax(0, 1fr))');
    expect(css).toContain('@media (max-width: 349px)');
    expect(css).toContain('max-width: 206px');
    expect(css).toContain('width: 108px');
    expect(css).toContain(
      'calc(100dvh - 28px - env(safe-area-inset-top) - env(safe-area-inset-bottom))',
    );
  });

  it('verifies C12 Group B boundaries: 10-lug concise HUD, dual-head kit completion & delete remapping, calculator validation, and recommendation sync', () => {
    // 1) 10-lug center HUD concise single-line step readout
    const tenLugHtml = renderToStaticMarkup(
      createElement(LugTunerPanel, {
        lugCount: 10,
        toleranceHz: 1.5,
        referenceMode: 'average',
        focusFilterEnabled: true,
        measurements: { 1: 370.0, 6: 369.2 },
        selectedLug: 10,
        lastMeasuredLug: 6,
        canUndo: true,
        hitNotice: null,
        isMicRunning: true,
        activeBand: computeLugBandpassRange(369.6, 35),
        onChangeLugCount: noop,
        onChangeToleranceHz: noop,
        onChangeReferenceMode: noop,
        onToggleFocusFilter: noop,
        onSelectLug: noop,
        onUndo: noop,
        onReset: noop,
      }),
    );
    expect(tenLugHtml).toContain('10번 러그 앞을 치세요');
    expect(tenLugHtml).toContain(' · 2/10');
    expect(tenLugHtml).not.toContain('측정 2/10');

    // 2) Dual-head vs single-head kit completion & index remapping on preset deletion
    const defaultState = createDefaultState(1700000000000);
    const kit = defaultState.kits[0];
    const [kick, floorTom, rackTom12, rackTom10, snare] = defaultState.presets;
    expect(kit.id).toBe('kit-default-5pc');
    expect(kick.resoHz).toBeNull();
    expect(snare.resoHz).toBe(349.2);

    // Single-head drum supports both legacy 3-token and new 4-token `:batter`
    expect(
      isKitSlotTuned(new Set([`${kit.id}:0:${kick.id}`]), kit.id, 0, kick),
    ).toBe(true);
    expect(
      isKitSlotTuned(new Set([`${kit.id}:0:${kick.id}:batter`]), kit.id, 0, kick),
    ).toBe(true);

    // Dual-head snare (index 4 in 5pc default kit) requires BOTH `:batter` and `:reso`
    expect(
      isKitSlotTuned(new Set([`${kit.id}:4:${snare.id}:batter`]), kit.id, 4, snare),
    ).toBe(false);
    expect(
      isKitSlotTuned(new Set([`${kit.id}:4:${snare.id}:reso`]), kit.id, 4, snare),
    ).toBe(false);
    expect(
      isKitSlotTuned(
        new Set([`${kit.id}:4:${snare.id}:batter`, `${kit.id}:4:${snare.id}:reso`]),
        kit.id,
        4,
        snare,
      ),
    ).toBe(true);

    // Deleting floorTom (index 1) shifts rackTom12 (2 -> 1), rackTom10 (3 -> 2), and dual-head snare (4 -> 3)
    const initialTuned = new Set([
      `${kit.id}:0:${kick.id}:batter`,
      `${kit.id}:1:${floorTom.id}:batter`,
      `${kit.id}:2:${rackTom12.id}:batter`,
      `${kit.id}:3:${rackTom10.id}:batter`,
      `${kit.id}:4:${snare.id}:batter`,
      `${kit.id}:4:${snare.id}:reso`,
    ]);
    const remapped = remapTunedPresetIdsOnDelete(
      initialTuned,
      defaultState.kits,
      defaultState.presets,
      floorTom.id,
    );
    expect([...remapped].sort()).toEqual(
      [
        `${kit.id}:0:${kick.id}:batter`,
        `${kit.id}:1:${rackTom12.id}:batter`,
        `${kit.id}:2:${rackTom10.id}:batter`,
        `${kit.id}:3:${snare.id}:batter`,
        `${kit.id}:3:${snare.id}:reso`,
      ].sort(),
    );

    // 3) KitCalculatorPanel baseHzText validation before save
    expect(validateCalculatorBaseHzText('').valid).toBe(false);
    expect(validateCalculatorBaseHzText('   ').valid).toBe(false);
    expect(validateCalculatorBaseHzText('29.9').valid).toBe(false);
    expect(validateCalculatorBaseHzText('600.1').valid).toBe(false);
    expect(validateCalculatorBaseHzText('82.4')).toEqual({ valid: true, hz: 82.4 });

    // 4) PresetsTab recommendation chip syncs drumType, snareWires, dualHead, and non-custom name
    const snareRec = DRUM_SIZE_RECOMMENDATIONS.find((r) => r.drumType === 'snare')!;
    const kickRec = DRUM_SIZE_RECOMMENDATIONS.find((r) => r.drumType === 'kick')!;
    const afterSnare = applyRecommendationToPresetDraft(
      {
        name: '',
        hzText: '110',
        resoHzText: '130.8',
        drumType: 'generic',
        dualHead: false,
        snareWires: false,
      },
      snareRec,
      'create',
    );
    expect(afterSnare).toEqual({
      name: snareRec.label,
      hzText: String(snareRec.batterHz),
      resoHzText: String(snareRec.resoHz),
      drumType: 'snare',
      dualHead: true,
      snareWires: true,
    });

    // Switching from Snare chip to Kick chip resets dualHead/snareWires and updates recommendation label
    const afterKick = applyRecommendationToPresetDraft(afterSnare, kickRec, 'create');
    expect(afterKick).toEqual({
      name: kickRec.label,
      hzText: String(kickRec.batterHz),
      resoHzText: String(kickRec.resoHz),
      drumType: 'kick',
      dualHead: false,
      snareWires: false,
    });

    // Custom user-typed name is preserved when clicking another recommendation chip
    const customNamed = applyRecommendationToPresetDraft(
      { ...afterSnare, name: '내 메인 킥' },
      kickRec,
      'create',
    );
    expect(customNamed.name).toBe('내 메인 킥');
    expect(customNamed.drumType).toBe('kick');
    expect(customNamed.snareWires).toBe(false);
  });

  it('renders UpdateNoticeBanner and TuningGuideModal version/manual update check bar across android, ios, and web platforms', () => {
    const sampleUpdate: ReleaseUpdateInfo = {
      latestVersion: '2.1.0',
      tagName: 'v2.1.0',
      releaseName: 'v2.1.0',
      htmlUrl: 'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.1.0',
      apkDownloadUrl:
        'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner.apk',
      ipaDownloadUrl:
        'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner-ios-unsigned.ipa',
      publishedAt: '2026-12-22T00:00:00Z',
    };

    // Android native platform -> APK download CTA
    const androidBannerHtml = renderToStaticMarkup(
      createElement(UpdateNoticeBanner, {
        update: sampleUpdate,
        nativePlatform: 'android',
        onDismiss: noop,
      }),
    );
    expect(androidBannerHtml).toContain('update-notice-banner');
    expect(androidBannerHtml).toContain('v2.1.0');
    expect(androidBannerHtml).toContain('⬇ APK 받기');
    expect(androidBannerHtml).toContain(sampleUpdate.apkDownloadUrl);
    expect(androidBannerHtml).toContain('aria-label="이번 버전 업데이트 알림 닫기"');

    // Legacy isNativeApp: true prop backward compatibility -> defaults to android APK CTA
    const legacyNativeBannerHtml = renderToStaticMarkup(
      createElement(UpdateNoticeBanner, {
        update: sampleUpdate,
        isNativeApp: true,
        onDismiss: noop,
      }),
    );
    expect(legacyNativeBannerHtml).toContain('⬇ APK 받기');
    expect(legacyNativeBannerHtml).toContain(sampleUpdate.apkDownloadUrl);

    // iOS native platform -> IPA download CTA
    const iosBannerHtml = renderToStaticMarkup(
      createElement(UpdateNoticeBanner, {
        update: sampleUpdate,
        nativePlatform: 'ios',
        onDismiss: noop,
      }),
    );
    expect(iosBannerHtml).toContain('⬇ IPA 받기');
    expect(iosBannerHtml).toContain(sampleUpdate.ipaDownloadUrl);
    expect(iosBannerHtml).not.toContain('⬇ APK 받기');

    // iOS native platform when ipaDownloadUrl is absent -> falls back to htmlUrl release page
    const iosFallbackBannerHtml = renderToStaticMarkup(
      createElement(UpdateNoticeBanner, {
        update: { ...sampleUpdate, ipaDownloadUrl: null },
        nativePlatform: 'ios',
        onDismiss: noop,
      }),
    );
    expect(iosFallbackBannerHtml).toContain('릴리즈 보기');
    expect(iosFallbackBannerHtml).toContain(sampleUpdate.htmlUrl);

    // Web / iOS Safari PWA platform -> Release page CTA even when APK & IPA assets exist
    const webBannerHtml = renderToStaticMarkup(
      createElement(UpdateNoticeBanner, {
        update: sampleUpdate,
        nativePlatform: 'web',
        onDismiss: noop,
      }),
    );
    expect(webBannerHtml).toContain('릴리즈 보기');
    expect(webBannerHtml).toContain(sampleUpdate.htmlUrl);
    expect(webBannerHtml).not.toContain('⬇ APK 받기');
    expect(webBannerHtml).not.toContain('⬇ IPA 받기');

    // TuningGuideModal on Android -> '⬇ APK 받기'
    const guideAndroidHtml = renderToStaticMarkup(
      createElement(TuningGuideModal, {
        isOpen: true,
        onClose: noop,
        currentVersion: '2.0.0',
        availableUpdate: sampleUpdate,
        isCheckingUpdate: false,
        updateCheckFeedback: '새 버전 v2.1.0이(가) 출시되었습니다.',
        nativePlatform: 'android',
        onCheckForUpdates: noop,
      }),
    );
    expect(guideAndroidHtml).toContain('guide-version-bar');
    expect(guideAndroidHtml).toContain('앱 버전 v2.0.0');
    expect(guideAndroidHtml).toContain('→ v2.1.0 업데이트 가능');
    expect(guideAndroidHtml).toContain('⬇ APK 받기');
    expect(guideAndroidHtml).toContain(sampleUpdate.apkDownloadUrl);
    expect(guideAndroidHtml).toContain('🔄 업데이트 확인');
    expect(guideAndroidHtml).toContain('새 버전 v2.1.0이(가) 출시되었습니다.');

    // TuningGuideModal on iOS -> '⬇ IPA 받기'
    const guideIosHtml = renderToStaticMarkup(
      createElement(TuningGuideModal, {
        isOpen: true,
        onClose: noop,
        currentVersion: '2.0.0',
        availableUpdate: sampleUpdate,
        nativePlatform: 'ios',
        onCheckForUpdates: noop,
      }),
    );
    expect(guideIosHtml).toContain('⬇ IPA 받기');
    expect(guideIosHtml).toContain(sampleUpdate.ipaDownloadUrl);

    // TuningGuideModal on Web/PWA -> '릴리즈 열기'
    const guideWebHtml = renderToStaticMarkup(
      createElement(TuningGuideModal, {
        isOpen: true,
        onClose: noop,
        currentVersion: '2.0.0',
        availableUpdate: sampleUpdate,
        nativePlatform: 'web',
        onCheckForUpdates: noop,
      }),
    );
    expect(guideWebHtml).toContain('릴리즈 열기');
    expect(guideWebHtml).toContain(sampleUpdate.htmlUrl);
  });
});
