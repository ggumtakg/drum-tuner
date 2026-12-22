import {
  LUG_COUNTS,
  evaluateLugMeasurements,
  getStarPatternOrder,
  type BandpassRange,
  type LugCount,
  type LugMeasurementsEvaluation,
  type LugReferenceMode,
} from '../dsp/index.ts';
import type { HitNoticeKind } from './TuningGauge.tsx';

export const LUG_TOLERANCE_OPTIONS = [1.0, 1.5, 2.0] as const;

export interface LugTunerPanelProps {
  lugCount: LugCount;
  toleranceHz: number;
  referenceMode: LugReferenceMode;
  focusFilterEnabled: boolean;
  measurements: Readonly<Record<number, number>>;
  selectedLug: number;
  lastMeasuredLug: number | null;
  canUndo: boolean;
  hitNotice: HitNoticeKind;
  isMicRunning: boolean;
  activeBand: BandpassRange;
  onChangeLugCount: (nextCount: LugCount) => void;
  onChangeToleranceHz: (nextTol: number) => void;
  onChangeReferenceMode: (nextMode: LugReferenceMode) => void;
  onToggleFocusFilter: () => void;
  onSelectLug: (lugIndex: number) => void;
  onUndo: () => void;
  onReset: () => void;
}

const LUG_RING_RADIUS_PCT = 39.5;
const SVG_SIZE = 240;
const SVG_CENTER = SVG_SIZE / 2;
const SVG_STAR_RADIUS = 92;

export function computeLugNodePositionPct(
  lugIndex: number,
  lugCount: LugCount,
): { leftPct: number; topPct: number; angleDeg: number } {
  const angleDeg = (((lugIndex - 1) % lugCount) / lugCount) * 360;
  const angleRad = (angleDeg * Math.PI) / 180;
  return {
    leftPct: 50 + LUG_RING_RADIUS_PCT * Math.sin(angleRad),
    topPct: 50 - LUG_RING_RADIUS_PCT * Math.cos(angleRad),
    angleDeg,
  };
}

export function formatLastLugActionText(
  evaluation: LugMeasurementsEvaluation,
  lastMeasuredLug: number | null,
  nextSelectedLug: number,
  toleranceHz: number,
): string | null {
  if (lastMeasuredLug === null) {
    return null;
  }
  const item = evaluation.lugs.find((lug) => lug.lugIndex === lastMeasuredLug);
  if (!item || item.measuredHz === null) {
    return null;
  }

  if (evaluation.measuredCount <= 1) {
    return `${item.lugIndex}번 러그 ${item.measuredHz.toFixed(1)} Hz 기록 완료 → 다음 대각선 ${nextSelectedLug}번 러그 앞을 치세요`;
  }

  const hasLug1Measured =
    evaluation.lugs.find((lug) => lug.lugIndex === 1)?.measuredHz !== null;
  const refLabel =
    evaluation.referenceMode === 'lug1' && hasLug1Measured ? '1번 러그' : '평균';
  const delta = item.deltaHz ?? 0;
  const absDelta = Math.abs(delta);

  if (item.status === 'in-tune') {
    return `${item.lugIndex}번 러그 ${item.measuredHz.toFixed(1)} Hz · ${refLabel}과 균등 일치 (±${toleranceHz.toFixed(1)} Hz 이내 ✓)`;
  }

  if (item.status === 'low') {
    return `${item.lugIndex}번 러그 ${item.measuredHz.toFixed(1)} Hz · ${refLabel}보다 ${absDelta.toFixed(1)} Hz 낮음 → 조금 조이세요 (↑)`;
  }

  return `${item.lugIndex}번 러그 ${item.measuredHz.toFixed(1)} Hz · ${refLabel}보다 ${absDelta.toFixed(1)} Hz 높음 → 조금 푸세요 (↓)`;
}

function getStatusMark(status: 'unmeasured' | 'low' | 'in-tune' | 'high'): string {
  switch (status) {
    case 'low':
      return '↑';
    case 'in-tune':
      return '✓';
    case 'high':
      return '↓';
    default:
      return '';
  }
}

export function LugTunerPanel({
  lugCount,
  toleranceHz,
  referenceMode,
  focusFilterEnabled,
  measurements,
  selectedLug,
  lastMeasuredLug,
  canUndo,
  hitNotice,
  isMicRunning,
  activeBand,
  onChangeLugCount,
  onChangeToleranceHz,
  onChangeReferenceMode,
  onToggleFocusFilter,
  onSelectLug,
  onUndo,
  onReset,
}: LugTunerPanelProps) {
  const evaluation = evaluateLugMeasurements({
    lugCount,
    measurements,
    toleranceHz,
    referenceMode,
  });

  const starOrder = getStarPatternOrder(lugCount);
  const starOrderPos = starOrder.indexOf(selectedLug);
  const currentStarStep = starOrderPos === -1 ? 1 : starOrderPos + 1;

  const hasLug1Measured =
    evaluation.lugs.find((lug) => lug.lugIndex === 1)?.measuredHz !== null;
  const activeRefLabel =
    referenceMode === 'lug1' && hasLug1Measured ? '1번 기준' : '평균 기준';

  const starPolygonPoints = starOrder
    .map((lugIdx) => {
      const rad = (((lugIdx - 1) / lugCount) * 360 * Math.PI) / 180;
      const x = SVG_CENTER + SVG_STAR_RADIUS * Math.sin(rad);
      const y = SVG_CENTER - SVG_STAR_RADIUS * Math.cos(rad);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const lastActionText = formatLastLugActionText(
    evaluation,
    lastMeasuredLug,
    selectedLug,
    toleranceHz,
  );
  const lastLugItem =
    lastMeasuredLug !== null
      ? evaluation.lugs.find((l) => l.lugIndex === lastMeasuredLug) ?? null
      : null;

  const panelStatusClass = evaluation.isAllInTune
    ? 'is-all-intune'
    : lastLugItem && lastLugItem.status !== 'unmeasured'
      ? `last-${lastLugItem.status}`
      : '';

  const currentTolIdx = LUG_TOLERANCE_OPTIONS.findIndex(
    (tol) => Math.abs(toleranceHz - tol) < 0.05,
  );
  const nextToleranceHz =
    LUG_TOLERANCE_OPTIONS[(currentTolIdx + 1) % LUG_TOLERANCE_OPTIONS.length];

  return (
    <section
      className={`card lug-tuner-panel ${panelStatusClass}`}
      aria-label="원형 러그 균등 조율"
    >
      {/* Top Bar: Title + Undo / Reset */}
      <div className="lug-panel-header">
        <div className="lug-panel-title-wrap">
          <strong className="lug-panel-title">러그 균등 조율</strong>
          <span className="lug-band-badge tabular">
            대역 {Math.round(activeBand.lowHz)}~{Math.round(activeBand.highHz)}Hz
          </span>
        </div>

        <div className="lug-history-actions">
          <button
            type="button"
            className="btn btn-ghost btn-compact"
            disabled={!canUndo}
            onClick={onUndo}
          >
            ↶ 되돌리기
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-compact"
            disabled={evaluation.measuredCount === 0 && !hitNotice}
            onClick={onReset}
          >
            초기화
          </button>
        </div>
      </div>

      {/* Single-Row 4-Column Controls: Lug Count + Tolerance Cycle + Reference Toggle + Focus Filter */}
      <div className="lug-options-row" role="group" aria-label="러그 측정 옵션">
        <select
          className="lug-count-select tabular"
          aria-label="러그 개수 선택"
          value={lugCount}
          onChange={(e) => onChangeLugCount(Number(e.target.value) as LugCount)}
        >
          {LUG_COUNTS.map((count) => (
            <option key={count} value={count}>
              {count}러그
            </option>
          ))}
        </select>

        <button
          type="button"
          aria-label="러그 허용 오차 순환"
          className="btn btn-chip btn-compact tabular lug-option-btn is-selected"
          onClick={() => onChangeToleranceHz(nextToleranceHz)}
        >
          ±{toleranceHz.toFixed(1)}Hz
        </button>

        <button
          type="button"
          className="btn btn-chip btn-compact lug-option-btn is-selected"
          onClick={() =>
            onChangeReferenceMode(referenceMode === 'average' ? 'lug1' : 'average')
          }
        >
          {referenceMode === 'average' ? '평균 기준' : '1번 기준'}
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={focusFilterEnabled}
          aria-label="러그 집중 필터"
          className={`btn btn-chip btn-compact lug-option-btn lug-focus-btn ${
            focusFilterEnabled ? 'is-selected' : ''
          }`}
          onClick={onToggleFocusFilter}
        >
          필터 {focusFilterEnabled ? 'ON' : 'OFF'}
        </button>
      </div>

      {hitNotice === 'clipped' && (
        <div className="hit-notice hit-notice-clip" role="alert">
          클리핑 — 마이크를 조금 멀리 두고 일정한 세기로 가볍게 타격하세요
        </div>
      )}

      {hitNotice === 'low-confidence' && (
        <div className="hit-notice hit-notice-low" role="status">
          신뢰도 낮음 — 중앙에 손가락을 살짝 얹고 러그 2~3cm 안쪽을 다시 타격해 주세요
        </div>
      )}

      {/* Circular Drumhead & Interactive Lug Nodes */}
      <div className="lug-drumhead-stage">
        <div className="lug-drumhead-circle">
          <svg
            className="lug-drumhead-svg"
            viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
            aria-hidden="true"
          >
            <circle cx={SVG_CENTER} cy={SVG_CENTER} r="108" className="lug-svg-hoop" />
            <circle cx={SVG_CENTER} cy={SVG_CENTER} r="92" className="lug-svg-membrane" />
            <polygon points={starPolygonPoints} className="lug-svg-star-path" />
            <circle cx={SVG_CENTER} cy={SVG_CENTER} r="54" className="lug-svg-center-ring" />
          </svg>

          {/* Center Prompt & Metrics */}
          <div className="lug-center-hud" role="status" aria-live="polite">
            {evaluation.isAllInTune ? (
              <>
                <span className="lug-center-complete">모든 러그 균등 완료!</span>
                <span className="lug-center-step tabular">
                  전체 {lugCount}/{lugCount} 일치 ✓
                </span>
              </>
            ) : (
              <>
                <strong className="lug-center-prompt">
                  {selectedLug}번 러그 앞을 치세요
                </strong>
                <span className="lug-center-step tabular">
                  별 패턴 {currentStarStep}/{lugCount} · 측정 {evaluation.measuredCount}/{lugCount}
                </span>
              </>
            )}

            <div className="lug-center-metrics tabular">
              <div className="lug-center-metric-line">
                <span>{activeRefLabel}</span>
                <strong>
                  {evaluation.referenceHz !== null
                    ? `${evaluation.referenceHz.toFixed(1)} Hz`
                    : '---.- Hz'}
                </strong>
              </div>
              <div className="lug-center-metric-line">
                <span>최대 편차</span>
                <strong>
                  {evaluation.maxAbsDeltaHz !== null
                    ? `±${evaluation.maxAbsDeltaHz.toFixed(1)} Hz`
                    : '--'}
                </strong>
              </div>
            </div>
          </div>

          {/* 1..N Clockwise Interactive Lug Nodes starting from 12 o'clock */}
          {evaluation.lugs.map((item) => {
            const pos = computeLugNodePositionPct(item.lugIndex, lugCount);
            const isSelected = item.lugIndex === selectedLug;
            const mark = getStatusMark(item.status);
            const statusText =
              item.status === 'in-tune'
                ? '균등 일치'
                : item.status === 'low'
                  ? '낮음 조이기'
                  : item.status === 'high'
                    ? '높음 풀기'
                    : '미측정';

            return (
              <button
                key={item.lugIndex}
                type="button"
                className={`lug-node lug-status-${item.status} ${
                  isSelected ? 'is-selected-lug' : ''
                }`}
                style={{
                  left: `${pos.leftPct.toFixed(2)}%`,
                  top: `${pos.topPct.toFixed(2)}%`,
                }}
                aria-pressed={isSelected}
                aria-label={`${item.lugIndex}번 러그, ${
                  item.measuredHz !== null ? `${item.measuredHz.toFixed(1)} Hz, ` : ''
                }${statusText}${isSelected ? ', 현재 측정 대상' : ''}`}
                onClick={() => onSelectLug(item.lugIndex)}
              >
                <span className="lug-node-num">
                  {item.lugIndex}
                  {mark ? ` ${mark}` : ''}
                </span>
                <span className="lug-node-hz tabular">
                  {item.measuredHz !== null ? item.measuredHz.toFixed(1) : '--'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Specific Action Guidance (Integrated Strike Tip) */}
      {lastActionText ? (
        <div
          className={`lug-action-banner ${
            lastLugItem ? `lug-action-${lastLugItem.status}` : ''
          } tabular`}
          role="status"
          aria-live="polite"
        >
          {lastActionText}
        </div>
      ) : (
        <div className="lug-action-banner lug-action-waiting" role="status">
          {isMicRunning
            ? `중앙을 살짝 짚고 ${selectedLug}번 러그 안쪽(2~3cm)을 치세요.`
            : '🎙 마이크 시작 후 중앙을 살짝 짚고 1번 러그 앞을 치세요.'}
        </div>
      )}
    </section>
  );
}
