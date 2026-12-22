import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  KIT_TEMPLATES,
  RESO_FEELS,
  TOM_INTERVALS,
  calculateDrumKitPlan,
  frequencyToNote,
  type CalculatedKitDrum,
  type KitTemplateId,
  type ResoFeelId,
  type TomIntervalId,
} from '../dsp/index.ts';
import {
  MAX_NAME_LENGTH,
  MAX_TARGET_HZ,
  MIN_TARGET_HZ,
} from '../storage/tunerStore.ts';

export interface KitCalculatorPanelProps {
  lastMeasuredHz: number | null;
  simError?: string | null;
  onPreviewDrum: (drum: CalculatedKitDrum) => void;
  onSaveCalculatedKit: (
    kitName: string,
    drums: readonly CalculatedKitDrum[],
    startImmediately: boolean,
  ) => string | null;
  onClose: () => void;
}

const BASE_TOM_RECOMMENDATIONS: ReadonlyArray<{ hz: number; note: string }> = [
  { hz: 73.4, note: 'D2' },
  { hz: 82.4, note: 'E2' },
  { hz: 87.3, note: 'F2' },
  { hz: 98.0, note: 'G2' },
];

const NUDGE_STEPS = [-5, -1, 1, 5] as const;
const DEMO_STEP_INTERVAL_MS = 500;

const SHORT_TEMPLATE_LABELS: Record<KitTemplateId, string> = {
  '4pc': '4기통',
  '5pc': '5기통',
  '6pc': '6기통',
};

const SHORT_INTERVAL_NAMES: Record<TomIntervalId, string> = {
  minor3: '단3도',
  major3: '장3도',
  perfect4: '완전4도',
  perfect5: '완전5도',
};

function clampHz(hz: number): number {
  const clamped = Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, hz));
  return Math.round(clamped * 10) / 10;
}

export function validateCalculatorBaseHzText(
  raw: string,
): { valid: true; hz: number } | { valid: false; error: string } {
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  if (
    trimmed === '' ||
    !Number.isFinite(parsed) ||
    parsed < MIN_TARGET_HZ ||
    parsed > MAX_TARGET_HZ
  ) {
    return {
      valid: false,
      error: `기준음은 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위여야 합니다.`,
    };
  }
  return { valid: true, hz: clampHz(parsed) };
}

function formatHzText(hz: number): string {
  return Number.isInteger(hz) ? String(hz) : hz.toFixed(1);
}

function buildDefaultKitName(templateId: KitTemplateId, intervalId: TomIntervalId): string {
  return `${SHORT_TEMPLATE_LABELS[templateId]} ${SHORT_INTERVAL_NAMES[intervalId]} 세트`;
}

export function KitCalculatorPanel({
  lastMeasuredHz,
  simError = null,
  onPreviewDrum,
  onSaveCalculatedKit,
  onClose,
}: KitCalculatorPanelProps) {
  const initialTemplate = KIT_TEMPLATES[1]; // 5pc standard
  const [templateId, setTemplateId] = useState<KitTemplateId>(initialTemplate.id);
  const [baseFloorTomHz, setBaseFloorTomHz] = useState<number>(
    initialTemplate.defaultBaseFloorTomHz,
  );
  const [baseHzText, setBaseHzText] = useState<string>(() =>
    formatHzText(initialTemplate.defaultBaseFloorTomHz),
  );
  const [baseHzError, setBaseHzError] = useState<string | null>(null);

  const [intervalId, setIntervalId] = useState<TomIntervalId>(
    initialTemplate.defaultIntervalId,
  );
  const [resoFeelId, setResoFeelId] = useState<ResoFeelId>('reso-higher');

  const [kitName, setKitName] = useState<string>(() =>
    buildDefaultKitName(initialTemplate.id, initialTemplate.defaultIntervalId),
  );
  const [nameEditedManually, setNameEditedManually] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [playingIndex, setPlayingIndex] = useState<number | null>(null);
  const demoTimersRef = useRef<number[]>([]);

  const stopSequenceDemo = useCallback(() => {
    for (const timerId of demoTimersRef.current) {
      window.clearTimeout(timerId);
    }
    demoTimersRef.current = [];
    setPlayingIndex(null);
  }, []);

  useEffect(() => {
    return () => {
      stopSequenceDemo();
    };
  }, [stopSequenceDemo]);

  const activeTemplate = useMemo(
    () => KIT_TEMPLATES.find((t) => t.id === templateId) ?? KIT_TEMPLATES[0],
    [templateId],
  );
  const activeInterval = useMemo(
    () => TOM_INTERVALS.find((i) => i.id === intervalId) ?? TOM_INTERVALS[0],
    [intervalId],
  );
  const activeResoFeel = useMemo(
    () => RESO_FEELS.find((r) => r.id === resoFeelId) ?? RESO_FEELS[0],
    [resoFeelId],
  );

  const calculatedPlan = useMemo(
    () =>
      calculateDrumKitPlan({
        templateId,
        baseFloorTomHz,
        intervalId,
        resoFeelId,
      }),
    [templateId, baseFloorTomHz, intervalId, resoFeelId],
  );

  const baseNote = frequencyToNote(baseFloorTomHz);

  const validMeasuredCandidateHz =
    lastMeasuredHz !== null &&
    Number.isFinite(lastMeasuredHz) &&
    lastMeasuredHz >= MIN_TARGET_HZ &&
    lastMeasuredHz <= MAX_TARGET_HZ
      ? clampHz(lastMeasuredHz)
      : null;

  const applyBaseHz = (nextRawHz: number) => {
    const clamped = clampHz(nextRawHz);
    setBaseFloorTomHz(clamped);
    setBaseHzText(formatHzText(clamped));
    setBaseHzError(null);
  };

  const handleSelectTemplate = (nextId: KitTemplateId) => {
    stopSequenceDemo();
    const tpl = KIT_TEMPLATES.find((t) => t.id === nextId);
    if (!tpl) {
      return;
    }
    setTemplateId(tpl.id);
    applyBaseHz(tpl.defaultBaseFloorTomHz);
    setIntervalId(tpl.defaultIntervalId);
    if (!nameEditedManually) {
      setKitName(buildDefaultKitName(tpl.id, tpl.defaultIntervalId));
    }
  };

  const handleSelectInterval = (nextId: TomIntervalId) => {
    stopSequenceDemo();
    setIntervalId(nextId);
    if (!nameEditedManually) {
      setKitName(buildDefaultKitName(templateId, nextId));
    }
  };

  const handleSelectResoFeel = (nextId: ResoFeelId) => {
    stopSequenceDemo();
    setResoFeelId(nextId);
  };

  const handleBaseInputChange = (raw: string) => {
    setBaseHzText(raw);
    if (raw.trim() === '') {
      setBaseHzError(null);
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      if (parsed >= MIN_TARGET_HZ && parsed <= MAX_TARGET_HZ) {
        setBaseFloorTomHz(clampHz(parsed));
        setBaseHzError(null);
      } else {
        setBaseHzError(`기준음은 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위여야 합니다.`);
      }
    }
  };

  const commitBaseInput = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === '') {
      setBaseHzText(formatHzText(baseFloorTomHz));
      setBaseHzError(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < MIN_TARGET_HZ || parsed > MAX_TARGET_HZ) {
      setBaseHzError(`기준음은 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위여야 합니다.`);
      return;
    }
    applyBaseHz(parsed);
  };

  const handleToggleSequenceDemo = () => {
    if (playingIndex !== null) {
      stopSequenceDemo();
      return;
    }
    if (calculatedPlan.length === 0) {
      return;
    }

    stopSequenceDemo();
    setPlayingIndex(0);
    onPreviewDrum(calculatedPlan[0]);

    const timers: number[] = [];
    for (let idx = 1; idx < calculatedPlan.length; idx++) {
      const drum = calculatedPlan[idx];
      const timerId = window.setTimeout(() => {
        setPlayingIndex(idx);
        onPreviewDrum(drum);
      }, idx * DEMO_STEP_INTERVAL_MS);
      timers.push(timerId);
    }

    const endTimerId = window.setTimeout(() => {
      demoTimersRef.current = [];
      setPlayingIndex(null);
    }, calculatedPlan.length * DEMO_STEP_INTERVAL_MS + 80);
    timers.push(endTimerId);

    demoTimersRef.current = timers;
  };

  const handleSave = (startImmediately: boolean) => {
    stopSequenceDemo();
    setSaveError(null);

    const validation = validateCalculatorBaseHzText(baseHzText);
    if (!validation.valid) {
      setBaseHzError(validation.error);
      return;
    }

    setBaseHzError(null);
    const planToSave =
      Math.abs(validation.hz - baseFloorTomHz) >= 0.05
        ? calculateDrumKitPlan({
            templateId,
            baseFloorTomHz: validation.hz,
            intervalId,
            resoFeelId,
          })
        : calculatedPlan;

    const err = onSaveCalculatedKit(kitName, planToSave, startImmediately);
    if (err) {
      setSaveError(err);
    }
  };

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    handleSave(true);
  };

  return (
    <section className="card kit-calc-panel" aria-label="드럼셋 음정 간격 계산기">
      <div className="kit-editor-header">
        <div>
          <h2 className="section-title">⚡ 드럼셋 음정 간격 계산기</h2>
          <p className="setting-help">
            최저 탐 기준음과 음정 간격으로 세트 전체 상·하피 목표 주파수를 자동 산출합니다.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-compact"
          onClick={() => {
            stopSequenceDemo();
            onClose();
          }}
        >
          닫기
        </button>
      </div>

      <form className="kit-calc-form" onSubmit={handleFormSubmit}>
        {/* 1. Kit piece count template */}
        <div className="kit-calc-group">
          <span className="setting-label">1. 기통 구성 템플릿</span>
          <div className="kit-template-grid" role="group" aria-label="기통 템플릿 선택">
            {KIT_TEMPLATES.map((tpl) => {
              const isSelected = tpl.id === templateId;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  className={`btn btn-chip btn-compact ${isSelected ? 'is-selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectTemplate(tpl.id)}
                >
                  {SHORT_TEMPLATE_LABELS[tpl.id]}
                </button>
              );
            })}
          </div>
          <p className="kit-calc-desc">{activeTemplate.description}</p>
        </div>

        {/* 2. Lowest Floor Tom Reference Hz */}
        <div className="kit-calc-group">
          <div className="setting-row-between">
            <span className="setting-label">2. 최저 플로어탐 기준음</span>
            <span className="badge badge-note tabular">
              {baseFloorTomHz.toFixed(1)} Hz · {baseNote.label}
            </span>
          </div>

          <div className="target-controls-row">
            <label className="hz-input-box">
              <span className="sr-only">최저 플로어탐 기준 주파수 (Hz)</span>
              <input
                type="number"
                inputMode="decimal"
                min={MIN_TARGET_HZ}
                max={MAX_TARGET_HZ}
                step="0.1"
                value={baseHzText}
                onChange={(e) => handleBaseInputChange(e.target.value)}
                onBlur={(e) => commitBaseInput(e.target.value)}
                aria-label="최저 플로어탐 기준 주파수 (Hz)"
                className="hz-number-input"
              />
              <span className="hz-unit">Hz</span>
            </label>

            <div className="nudge-group" role="group" aria-label="기준음 미세조정">
              {NUDGE_STEPS.map((delta) => (
                <button
                  key={delta}
                  type="button"
                  className="btn btn-nudge"
                  onClick={() => applyBaseHz(baseFloorTomHz + delta)}
                >
                  {delta > 0 ? `+${delta}` : delta}
                </button>
              ))}
            </div>
          </div>

          {baseHzError && (
            <p className="field-error" role="alert">
              {baseHzError}
            </p>
          )}

          <div className="calc-rec-chips" role="group" aria-label="플로어탐 추천 기준음">
            {BASE_TOM_RECOMMENDATIONS.map((rec) => {
              const isSelected = Math.abs(baseFloorTomHz - rec.hz) < 0.15;
              return (
                <button
                  key={rec.note}
                  type="button"
                  className={`btn btn-chip btn-compact tabular ${
                    isSelected ? 'is-selected' : ''
                  }`}
                  onClick={() => applyBaseHz(rec.hz)}
                >
                  {rec.hz.toFixed(1)}Hz {rec.note}
                </button>
              );
            })}
          </div>

          {validMeasuredCandidateHz !== null && (
            <button
              type="button"
              className="btn btn-accent-outline btn-compact tabular"
              onClick={() => applyBaseHz(validMeasuredCandidateHz)}
            >
              🎯 직전 실측값({validMeasuredCandidateHz.toFixed(1)} Hz) 적용
            </button>
          )}
        </div>

        {/* 3. Tom Musical Interval */}
        <div className="kit-calc-group">
          <span className="setting-label">3. 탐 음정 간격</span>
          <div className="kit-option-2col" role="group" aria-label="탐 음정 간격 선택">
            {TOM_INTERVALS.map((interval) => {
              const isSelected = interval.id === intervalId;
              return (
                <button
                  key={interval.id}
                  type="button"
                  className={`btn btn-chip btn-compact ${isSelected ? 'is-selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectInterval(interval.id)}
                >
                  {interval.label}
                </button>
              );
            })}
          </div>
          <p className="kit-calc-desc">{activeInterval.description}</p>
        </div>

        {/* 4. Resonant Head Feel */}
        <div className="kit-calc-group">
          <span className="setting-label">4. 하피 (레조넌트) 성향</span>
          <div className="kit-option-2col" role="group" aria-label="하피 성향 선택">
            {RESO_FEELS.map((feel) => {
              const isSelected = feel.id === resoFeelId;
              return (
                <button
                  key={feel.id}
                  type="button"
                  className={`btn btn-chip btn-compact ${isSelected ? 'is-selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectResoFeel(feel.id)}
                >
                  {feel.label}
                </button>
              );
            })}
          </div>
          <p className="kit-calc-desc">{activeResoFeel.description}</p>
        </div>

        {/* 5. Real-time Calculated Plan Preview + Demo Playback */}
        <div className="kit-calc-group">
          <div className="setting-row-between">
            <span className="setting-label">
              5. 산출 결과 미리보기 ({calculatedPlan.length}개)
            </span>
            <button
              type="button"
              className={`btn btn-compact ${
                playingIndex !== null ? 'btn-tone-stop-compact' : 'btn-secondary'
              }`}
              onClick={handleToggleSequenceDemo}
            >
              {playingIndex !== null ? '■ 시연 중지' : '▶ 세트 연속 시연'}
            </button>
          </div>

          <ol className="calc-plan-list">
            {calculatedPlan.map((drum, idx) => {
              const isDemoActive = playingIndex === idx;
              return (
                <li
                  key={`${drum.name}-${idx}`}
                  className={`calc-plan-row ${isDemoActive ? 'is-playing' : ''}`}
                >
                  <span className="selected-drum-order">{idx + 1}</span>
                  <div className="calc-plan-info">
                    <div className="calc-plan-name-line">
                      <strong>{drum.name}</strong>
                      {drum.snareWires && (
                        <span className="badge badge-wires">스트랜드</span>
                      )}
                    </div>
                    <div className="calc-plan-hz-line tabular">
                      <span>
                        상피 <strong>{drum.targetHz.toFixed(1)}Hz</strong> (
                        {drum.batterNoteLabel})
                      </span>
                      {drum.resoHz !== null && drum.resoNoteLabel !== null && (
                        <span>
                          · 하피 <strong>{drum.resoHz.toFixed(1)}Hz</strong> (
                          {drum.resoNoteLabel})
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-compact calc-preview-btn"
                    onClick={() => {
                      stopSequenceDemo();
                      onPreviewDrum(drum);
                    }}
                  >
                    🥁 들어보기
                  </button>
                </li>
              );
            })}
          </ol>

          {simError && (
            <p className="field-error" role="alert">
              {simError}
            </p>
          )}
        </div>

        {/* Kit Name & Save Actions */}
        <label className="form-field">
          <span>저장할 드럼셋 이름</span>
          <input
            type="text"
            maxLength={MAX_NAME_LENGTH}
            placeholder="예: 5기통 장3도 세트"
            value={kitName}
            onChange={(e) => {
              setKitName(e.target.value);
              setNameEditedManually(true);
              if (saveError) {
                setSaveError(null);
              }
            }}
          />
        </label>

        {saveError && (
          <p className="field-error" role="alert">
            {saveError}
          </p>
        )}

        <div className="kit-calc-save-actions">
          <button type="submit" className="btn btn-primary">
            저장 후 바로 조율 시작
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => handleSave(false)}
          >
            드럼셋 저장
          </button>
        </div>
      </form>
    </section>
  );
}
