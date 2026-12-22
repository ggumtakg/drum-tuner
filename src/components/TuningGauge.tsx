import { useState } from 'react';
import {
  evaluateChromaticTuning,
  evaluateTuning,
  frequencyToNote,
  type ChromaticTuningEvaluation,
  type DrumHitResult,
  type TuningEvaluation,
} from '../dsp/index.ts';
import { MAX_TARGET_HZ, MIN_TARGET_HZ } from '../storage/tunerStore.ts';

export type HitNoticeKind = 'clipped' | 'low-confidence' | null;

export type GaugeTunerMode = 'center' | 'free';

export interface ArcDialGeometry {
  maxAngleDeg: number;
  toleranceHalfAngleDeg: number;
  needleAngleDeg: number;
}

export interface TuningGaugeProps {
  tunerMode?: GaugeTunerMode;
  targetHz: number;
  toleranceHz: number;
  heldHit: DrumHitResult | null;
  recentHits?: readonly number[];
  hitNotice: HitNoticeKind;
  isMicRunning: boolean;
  onResetMeasurement: () => void;
  onLockMeasuredAsTarget?: (lockedHz: number) => void;
}

const DIAL_CX = 140;
const DIAL_CY = 130;
const DIAL_RADIUS = 104;
const MAX_DIAL_ANGLE_DEG = 82;

export function computeArcDialGeometry(
  referenceHz: number,
  toleranceHz: number,
  deltaHz: number | null,
): ArcDialGeometry {
  const safeRefHz = Number.isFinite(referenceHz) && referenceHz > 0 ? referenceHz : 100;
  const safeTolHz = Number.isFinite(toleranceHz) && toleranceHz > 0 ? toleranceHz : 0;

  const fullScaleHz = Math.max(safeTolHz * 8, safeRefHz * 0.12, 8);
  const toleranceHalfAngleDeg =
    safeTolHz <= 0
      ? 0
      : Math.max(7, Math.min(34, (safeTolHz / fullScaleHz) * MAX_DIAL_ANGLE_DEG));

  if (deltaHz === null || !Number.isFinite(deltaHz)) {
    return {
      maxAngleDeg: MAX_DIAL_ANGLE_DEG,
      toleranceHalfAngleDeg,
      needleAngleDeg: 0,
    };
  }

  const absDelta = Math.abs(deltaHz);
  const sign = deltaHz < 0 ? -1 : deltaHz > 0 ? 1 : 0;

  let needleAngleDeg: number;
  if (absDelta <= safeTolHz) {
    needleAngleDeg = safeTolHz <= 0 ? 0 : (deltaHz / safeTolHz) * toleranceHalfAngleDeg;
  } else {
    const outerSpanHz = Math.max(fullScaleHz - safeTolHz, 1e-6);
    const outerFraction = Math.min(1, (absDelta - safeTolHz) / outerSpanHz);
    needleAngleDeg =
      sign *
      (toleranceHalfAngleDeg + outerFraction * (MAX_DIAL_ANGLE_DEG - toleranceHalfAngleDeg));
  }

  return {
    maxAngleDeg: MAX_DIAL_ANGLE_DEG,
    toleranceHalfAngleDeg,
    needleAngleDeg: needleAngleDeg === 0 ? 0 : needleAngleDeg,
  };
}

function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDegFromTop: number,
): { x: number; y: number } {
  const rad = (angleDegFromTop * Math.PI) / 180;
  return {
    x: cx + radius * Math.sin(rad),
    y: cy - radius * Math.cos(rad),
  };
}

function describeArcPath(
  cx: number,
  cy: number,
  radius: number,
  startAngleDeg: number,
  endAngleDeg: number,
): string {
  if (endAngleDeg <= startAngleDeg) {
    return '';
  }
  const start = polarToCartesian(cx, cy, radius, startAngleDeg);
  const end = polarToCartesian(cx, cy, radius, endAngleDeg);
  const largeArcFlag = endAngleDeg - startAngleDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function clampTargetRangeHz(hz: number): number {
  const clamped = Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, hz));
  return Math.round(clamped * 10) / 10;
}

function formatDeltaHz(deltaHz: number): string {
  const rounded = Math.round(deltaHz * 10) / 10;
  if (Math.abs(rounded) < 0.05) {
    return '0.0 Hz';
  }
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)} Hz`;
}

function formatCents(cents: number): string {
  if (cents === 0) {
    return '0¢';
  }
  return cents > 0 ? `+${cents}¢` : `${cents}¢`;
}

export function TuningGauge({
  tunerMode = 'center',
  targetHz,
  toleranceHz,
  heldHit,
  recentHits = [],
  hitNotice,
  isMicRunning,
  onResetMeasurement,
  onLockMeasuredAsTarget,
}: TuningGaugeProps) {
  const [peaksOpen, setPeaksOpen] = useState(false);

  const isFreeMode = tunerMode === 'free';
  const validMeasuredHz =
    heldHit && heldHit.status === 'valid' && heldHit.measuredHz !== null
      ? heldHit.measuredHz
      : null;

  let evaluation: TuningEvaluation | null = null;
  let chromaticEval: ChromaticTuningEvaluation | null = null;

  if (validMeasuredHz !== null) {
    if (isFreeMode) {
      chromaticEval = evaluateChromaticTuning(validMeasuredHz, toleranceHz);
      evaluation = chromaticEval;
    } else {
      evaluation = evaluateTuning(validMeasuredHz, targetHz, toleranceHz);
    }
  }

  const effectiveReferenceHz =
    isFreeMode && chromaticEval ? chromaticEval.nearestTargetHz : targetHz;
  const effectiveTargetNote =
    isFreeMode && chromaticEval ? chromaticEval.targetNote : frequencyToNote(targetHz);

  const statusClass = evaluation ? `status-${evaluation.status}` : 'status-waiting';

  let statusLabel = isFreeMode ? '아무 드럼이나 타격하세요' : '드럼을 타격하세요';
  if (evaluation) {
    if (isFreeMode && chromaticEval) {
      if (evaluation.status === 'in-tune') {
        statusLabel = `${chromaticEval.targetNote.label} 정음 일치 ✓`;
      } else if (evaluation.status === 'low') {
        statusLabel = `${chromaticEval.targetNote.label}보다 낮음 · 조이세요 ↑`;
      } else {
        statusLabel = `${chromaticEval.targetNote.label}보다 높음 · 푸세요 ↓`;
      }
    } else if (evaluation.status === 'in-tune') {
      statusLabel = '잘 맞음 ✓';
    } else if (evaluation.status === 'low') {
      statusLabel = '낮음 · 조이세요 ↑';
    } else {
      statusLabel = '높음 · 푸세요 ↓';
    }
  }

  const dial = computeArcDialGeometry(
    effectiveReferenceHz,
    toleranceHz,
    evaluation ? evaluation.deltaHz : null,
  );

  const fullTrackPath = describeArcPath(
    DIAL_CX,
    DIAL_CY,
    DIAL_RADIUS,
    -dial.maxAngleDeg,
    dial.maxAngleDeg,
  );
  const lowZonePath = describeArcPath(
    DIAL_CX,
    DIAL_CY,
    DIAL_RADIUS,
    -dial.maxAngleDeg,
    -dial.toleranceHalfAngleDeg,
  );
  const toleranceZonePath =
    dial.toleranceHalfAngleDeg > 0
      ? describeArcPath(
          DIAL_CX,
          DIAL_CY,
          DIAL_RADIUS,
          -dial.toleranceHalfAngleDeg,
          dial.toleranceHalfAngleDeg,
        )
      : '';
  const highZonePath = describeArcPath(
    DIAL_CX,
    DIAL_CY,
    DIAL_RADIUS,
    dial.toleranceHalfAngleDeg,
    dial.maxAngleDeg,
  );

  const tickAngles = [
    { deg: -dial.maxAngleDeg, kind: 'outer' },
    { deg: -dial.maxAngleDeg / 2, kind: 'mid' },
    { deg: -dial.toleranceHalfAngleDeg, kind: 'tol' },
    { deg: 0, kind: 'center' },
    { deg: dial.toleranceHalfAngleDeg, kind: 'tol' },
    { deg: dial.maxAngleDeg / 2, kind: 'mid' },
    { deg: dial.maxAngleDeg, kind: 'outer' },
  ] as const;

  const lockedCandidateHz =
    validMeasuredHz !== null ? clampTargetRangeHz(validMeasuredHz) : null;
  const isClampedForTarget =
    validMeasuredHz !== null &&
    (validMeasuredHz < MIN_TARGET_HZ || validMeasuredHz > MAX_TARGET_HZ);
  const showCenterRetargetBtn =
    !isFreeMode &&
    lockedCandidateHz !== null &&
    onLockMeasuredAsTarget !== undefined &&
    Math.abs(lockedCandidateHz - targetHz) >= 0.1;

  const overtonePeaks = heldHit?.overtonePeaks ? heldHit.overtonePeaks.slice(0, 3) : [];
  const maxPeakAmp =
    overtonePeaks.length > 0
      ? Math.max(1, ...overtonePeaks.map((p) => p.relativeAmplitude))
      : 1;

  const hasResettableData =
    heldHit !== null || hitNotice !== null || recentHits.length > 0;

  return (
    <section className={`card tuning-gauge ${statusClass}`} aria-label="튜닝 게이지">
      <div className="gauge-status-bar">
        <span className={`status-pill ${statusClass}`} role="status" aria-live="polite">
          {statusLabel}
        </span>

        <button
          type="button"
          className="btn btn-ghost btn-compact"
          onClick={onResetMeasurement}
          disabled={!hasResettableData}
        >
          초기화
        </button>
      </div>

      {hitNotice === 'clipped' && (
        <div className="hit-notice hit-notice-clip" role="alert">
          클리핑 — 마이크를 조금 멀리 두세요
        </div>
      )}

      {hitNotice === 'low-confidence' && (
        <div className="hit-notice hit-notice-low" role="status">
          신뢰도 낮음 — 다시 또렷하게 타격해 주세요
        </div>
      )}

      {/* 180-degree Semicircle Arc Dial */}
      <div className="arc-dial-wrap" aria-hidden="true">
        <svg className="arc-dial-svg" viewBox="0 0 280 144">
          {/* Base arc track */}
          <path d={fullTrackPath} className="arc-track-bg" />
          {lowZonePath && <path d={lowZonePath} className="arc-zone-low" />}
          {highZonePath && <path d={highZonePath} className="arc-zone-high" />}
          {toleranceZonePath && <path d={toleranceZonePath} className="arc-zone-intune" />}

          {/* Scale ticks */}
          {tickAngles.map((tick, idx) => {
            const innerOffset =
              tick.kind === 'center' ? 14 : tick.kind === 'tol' ? 10 : 8;
            const outerOffset = tick.kind === 'center' ? 10 : 6;
            const p1 = polarToCartesian(
              DIAL_CX,
              DIAL_CY,
              DIAL_RADIUS - innerOffset,
              tick.deg,
            );
            const p2 = polarToCartesian(
              DIAL_CX,
              DIAL_CY,
              DIAL_RADIUS + outerOffset,
              tick.deg,
            );
            return (
              <line
                key={`${tick.kind}-${idx}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                className={`arc-tick arc-tick-${tick.kind}`}
              />
            );
          })}

          {/* Scale direction captions */}
          <text x="20" y="140" className="arc-caption arc-caption-low" textAnchor="start">
            낮음 ↑
          </text>
          <text x="140" y="14" className="arc-caption arc-caption-center" textAnchor="middle">
            ±{toleranceHz.toFixed(1)}Hz
          </text>
          <text x="260" y="140" className="arc-caption arc-caption-high" textAnchor="end">
            ↓ 높음
          </text>

          {/* Rotating needle */}
          <g
            className={`arc-needle-group ${statusClass}`}
            style={{
              transform: `rotate(${dial.needleAngleDeg.toFixed(2)}deg)`,
              transformOrigin: `${DIAL_CX}px ${DIAL_CY}px`,
            }}
          >
            <line
              x1={DIAL_CX}
              y1={DIAL_CY}
              x2={DIAL_CX}
              y2={DIAL_CY - (DIAL_RADIUS - 8)}
              className="arc-needle-line"
            />
            <circle
              cx={DIAL_CX}
              cy={DIAL_CY - (DIAL_RADIUS - 8)}
              r="4.5"
              className="arc-needle-tip"
            />
          </g>

          {/* Pivot hub */}
          <circle cx={DIAL_CX} cy={DIAL_CY} r="9" className={`arc-hub ${statusClass}`} />
          <circle cx={DIAL_CX} cy={DIAL_CY} r="3.5" className="arc-hub-core" />
        </svg>
      </div>

      {/* Extra-large frequency & note/delta readout */}
      <div className="readout-block">
        <div className="measured-hz-row">
          <span className="measured-hz-value">
            {validMeasuredHz !== null ? validMeasuredHz.toFixed(1) : '---.-'}
          </span>
          <span className="measured-hz-unit">Hz</span>
        </div>

        <div className="measured-sub-row">
          {evaluation ? (
            <>
              <span className="note-pill" title="측정 참고 음이름">
                {evaluation.measuredNote.label}
                <span className="note-cents">{formatCents(evaluation.measuredNote.cents)}</span>
              </span>
              <span className={`delta-pill ${statusClass}`}>
                {formatDeltaHz(evaluation.deltaHz)}
              </span>
            </>
          ) : (
            <span className="waiting-hint">
              {isMicRunning
                ? '타격 후 직전 측정값이 홀드됩니다'
                : '하단 🎙 마이크 시작을 눌러 타격하세요'}
            </span>
          )}
        </div>
      </div>

      {/* One-tap Lock Measured Hz as Target (Free Mode Primary CTA / Center Mode Helper) */}
      {isFreeMode && lockedCandidateHz !== null && onLockMeasuredAsTarget && (
        <div className="target-lock-block">
          <button
            type="button"
            className="btn btn-lock-target"
            onClick={() => onLockMeasuredAsTarget(lockedCandidateHz)}
          >
            🎯 이 측정값({lockedCandidateHz.toFixed(1)} Hz)을 목표로 고정
          </button>
          {isClampedForTarget && validMeasuredHz !== null && (
            <p className="target-lock-clamp-hint tabular" role="status">
              실측 {validMeasuredHz.toFixed(1)} Hz → 목표 허용 범위({MIN_TARGET_HZ}~
              {MAX_TARGET_HZ} Hz)로 클램프하여 고정합니다.
            </p>
          )}
        </div>
      )}

      {showCenterRetargetBtn && lockedCandidateHz !== null && onLockMeasuredAsTarget && (
        <button
          type="button"
          className="btn btn-ghost btn-compact btn-retarget-sub tabular"
          onClick={() => onLockMeasuredAsTarget(lockedCandidateHz)}
        >
          🎯 현재 실측값({lockedCandidateHz.toFixed(1)} Hz)으로 목표 변경
        </button>
      )}

      {/* Target / Nearest Pitch Summary */}
      <div className="target-summary-row tabular">
        {isFreeMode ? (
          chromaticEval ? (
            <>
              <span>
                가까운 음계 <strong>{chromaticEval.targetNote.label}</strong> (
                {chromaticEval.nearestTargetHz.toFixed(1)} Hz)
              </span>
              <span className="target-summary-sep">·</span>
              <span>
                전대역 <strong>30~600 Hz</strong>
              </span>
            </>
          ) : (
            <span>
              전대역 <strong>30~600 Hz</strong> 개방 · 가장 가까운 12평균율 음계 자동 판별
            </span>
          )
        ) : (
          <>
            <span>
              목표 <strong>{targetHz.toFixed(1)} Hz</strong> ({effectiveTargetNote.label})
            </span>
            <span className="target-summary-sep">·</span>
            <span>
              허용 오차 <strong>±{toleranceHz.toFixed(1)} Hz</strong>
            </span>
          </>
        )}
      </div>

      {/* Recent 5 Valid Hits Strip */}
      {recentHits.length > 0 && (
        <div className="recent-hits-strip" aria-label="최근 타격 이력">
          <span className="recent-hits-label">Hits</span>
          <div className="recent-hits-list tabular">
            {recentHits.map((hz, idx) => {
              const isLatest = idx === recentHits.length - 1;
              return (
                <span key={`${idx}-${hz}`} className="recent-hit-item">
                  {idx > 0 && (
                    <span className="recent-hit-arrow" aria-hidden="true">
                      →
                    </span>
                  )}
                  <span className={`recent-hit-chip ${isLatest ? 'is-latest' : ''}`}>
                    {hz.toFixed(1)}
                    {isLatest ? ' Hz' : ''}
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Snapshot Overtone Peaks */}
      {overtonePeaks.length > 0 && (
        <div className="overtone-peaks-section">
          <button
            type="button"
            className="btn btn-ghost btn-compact overtone-toggle-btn"
            aria-expanded={peaksOpen}
            onClick={() => setPeaksOpen((prev) => !prev)}
          >
            <span>스냅샷 배음 피크 ({overtonePeaks.length})</span>
            <span aria-hidden="true">{peaksOpen ? '접기 ▲' : '배음 피크 보기 ▼'}</span>
          </button>

          {peaksOpen && (
            <ul className="overtone-peaks-list tabular" aria-label="타격 공명 배음 피크">
              {overtonePeaks.map((peak, index) => {
                const pct = Math.round(peak.relativeAmplitude * 100);
                const barWidthPct = Math.max(
                  6,
                  Math.min(100, Math.round((peak.relativeAmplitude / maxPeakAmp) * 100)),
                );
                return (
                  <li key={`${index}-${peak.frequencyHz}`} className="overtone-peak-row">
                    <div className="overtone-peak-meta">
                      <span className={`overtone-peak-tag ${index === 0 ? 'is-fund' : ''}`}>
                        {index === 0 ? '기본음' : `배음 ${index}`}
                      </span>
                      <strong className="overtone-peak-hz">
                        {peak.frequencyHz.toFixed(1)} Hz
                      </strong>
                      <span className="overtone-peak-ratio">
                        {peak.ratioToFundamental.toFixed(2)}×
                      </span>
                      <span className="overtone-peak-pct">{pct}%</span>
                    </div>
                    <div className="overtone-bar-track" aria-hidden="true">
                      <div
                        className={`overtone-bar-fill ${index === 0 ? 'is-fund' : ''}`}
                        style={{ width: `${barWidthPct}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
