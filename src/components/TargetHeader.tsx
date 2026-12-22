import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  computeCoupledAcoustics,
  type SnareWireTension,
} from '../audio/drumSimulator.ts';
import {
  DRUM_SIZE_RECOMMENDATIONS,
  NOTE_NAMES,
  frequencyToNote,
  getRecommendationsByDrumType,
  getValidOctavesForNote,
  noteToFrequency,
  parseNoteInput,
  resolveNoteToTargetHz,
  type DrumSizeRecommendation,
  type NoteName,
} from '../dsp/index.ts';
import {
  MAX_NAME_LENGTH,
  MAX_TARGET_HZ,
  MIN_TARGET_HZ,
  type DrumHeadSide,
  type DrumType,
} from '../storage/tunerStore.ts';

export type TunerHeaderMode = 'center' | 'free' | 'lug';

export interface QuickSavePresetPayload {
  name: string;
  targetHz: number;
  resoHz: number | null;
  drumType: DrumType;
  snareWires: boolean;
}

export interface TargetHeaderProps {
  tunerMode?: TunerHeaderMode;
  mode: 'single' | 'kit';
  activePresetName: string | null;
  targetHz: number;
  batterHz: number;
  resoHz: number | null;
  activeHead: DrumHeadSide;
  drumType: DrumType;
  snareWires: boolean;
  wireTension: SnareWireTension;
  isTemporaryOverride: boolean;
  isTonePlaying: boolean;
  toneError?: string | null;
  simError?: string | null;
  onChangeTargetHz: (nextHz: number) => void;
  onChangeActiveHead: (head: DrumHeadSide) => void;
  onToggleDualHead: () => void;
  onToggleSnareWires: () => void;
  onChangeWireTension: (tension: SnareWireTension) => void;
  onPlayHitPreview: () => void;
  onQuickSavePreset: (payload: QuickSavePresetPayload) => string | null;
  onToggleTone: () => void;
}

const NUDGE_DELTAS = [-5, -1, 1, 5] as const;
const EXPLICIT_OCTAVE_NOTE_RE = /^[a-gA-G][#♯b♭]?-?\d+$/;

const WIRE_TENSION_OPTIONS: ReadonlyArray<{ value: SnareWireTension; label: string }> = [
  { value: 'loose', label: '느슨함' },
  { value: 'medium', label: '보통' },
  { value: 'tight', label: '팽팽함' },
];

const DRUM_TYPE_LABELS: Record<DrumType, string> = {
  generic: '일반',
  snare: '스네어',
  tom: '탐',
  kick: '킥',
};

function formatHzValue(hz: number): string {
  return Number.isInteger(hz) ? String(hz) : hz.toFixed(1);
}

function clampHz(hz: number): number {
  const clamped = Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, hz));
  return Math.round(clamped * 10) / 10;
}

function getNoteParseErrorMessage(raw: string): string {
  const compact = raw.replace(/\s+/g, '');
  if (EXPLICIT_OCTAVE_NOTE_RE.test(compact)) {
    return `해당 옥타브는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위를 벗어납니다. 다른 옥타브를 입력해 주세요.`;
  }
  return '인식할 수 없는 음이름입니다. 예: C#, A2, Bb3 형식으로 입력해 주세요.';
}

export function TargetHeader({
  tunerMode = 'center',
  mode,
  activePresetName,
  targetHz,
  batterHz,
  resoHz,
  activeHead,
  drumType,
  snareWires,
  wireTension,
  isTemporaryOverride,
  isTonePlaying,
  toneError = null,
  simError = null,
  onChangeTargetHz,
  onChangeActiveHead,
  onToggleDualHead,
  onToggleSnareWires,
  onChangeWireTension,
  onPlayHitPreview,
  onQuickSavePreset,
  onToggleTone,
}: TargetHeaderProps) {
  const [expanded, setExpanded] = useState(false);
  const [showAllSizes, setShowAllSizes] = useState(false);

  const [inputText, setInputText] = useState(() => formatHzValue(targetHz));
  const [inputError, setInputError] = useState<string | null>(null);
  const isEditingRef = useRef(false);

  const [noteInputText, setNoteInputText] = useState('');
  const [noteInputError, setNoteInputError] = useState<string | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveBatterHzText, setSaveBatterHzText] = useState(() => formatHzValue(batterHz));
  const [saveResoHzText, setSaveResoHzText] = useState(() =>
    resoHz !== null ? formatHzValue(resoHz) : '',
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isEditingRef.current) {
      setInputText(formatHzValue(targetHz));
      setInputError(null);
    }
    setNoteInputError(null);
  }, [targetHz, activeHead]);

  useEffect(() => {
    if (!expanded) {
      isEditingRef.current = false;
      setInputText(formatHzValue(targetHz));
      setInputError(null);
      setNoteInputError(null);
    }
  }, [expanded, targetHz]);

  useEffect(() => {
    setSaveBatterHzText(formatHzValue(batterHz));
  }, [batterHz]);

  useEffect(() => {
    setSaveResoHzText(resoHz !== null ? formatHzValue(resoHz) : '');
  }, [resoHz]);

  useEffect(() => {
    setSaveOpen(false);
    setSaveError(null);
  }, [activePresetName, mode]);

  useEffect(() => {
    if (!saveNotice) {
      return;
    }
    const timer = window.setTimeout(() => setSaveNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [saveNotice]);

  const handleToggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      if (!next) {
        isEditingRef.current = false;
        setInputText(formatHzValue(targetHz));
        setInputError(null);
        setNoteInputError(null);
      }
      return next;
    });
  };

  if (tunerMode === 'free') {
    const freeToneNote = frequencyToNote(targetHz);
    return (
      <section className="card target-header target-header-free" aria-label="자유 측정 안내">
        <div className="free-mode-banner">
          <p className="free-mode-banner-text">
            <strong>자유 측정</strong> · 아무 드럼이나 치면 현재 주파수와 가장 가까운 음계를 바로
            보여줍니다
          </p>
          {isTonePlaying && (
            <button
              type="button"
              className="btn btn-tone-stop-compact btn-compact"
              onClick={onToggleTone}
            >
              ■ 기준음 정지 ({formatHzValue(targetHz)}Hz · {freeToneNote.label})
            </button>
          )}
        </div>
      </section>
    );
  }

  const isDualHead = resoHz !== null;
  const targetNote = frequencyToNote(targetHz);
  const currentNoteName: NoteName = targetNote.name;
  const validOctaves = getValidOctavesForNote(currentNoteName, MIN_TARGET_HZ, MAX_TARGET_HZ);
  const selectedOctave = validOctaves.includes(targetNote.octave)
    ? targetNote.octave
    : validOctaves[0];

  const isManualSingle = mode === 'single' && activePresetName === null;
  const showQuickSaveTrigger = isManualSingle || isTemporaryOverride;

  const coupledAcoustics = isDualHead
    ? computeCoupledAcoustics(batterHz, resoHz, drumType)
    : null;
  const coupledNote = coupledAcoustics
    ? frequencyToNote(coupledAcoustics.coupledFundamentalHz)
    : null;

  const sizeRecommendations: readonly DrumSizeRecommendation[] =
    drumType === 'generic' || showAllSizes
      ? DRUM_SIZE_RECOMMENDATIONS
      : getRecommendationsByDrumType(drumType);

  const applyDirectHz = (nextRawHz: number) => {
    const normalized = clampHz(nextRawHz);
    setNoteInputError(null);
    setInputError(null);
    setInputText(formatHzValue(normalized));
    onChangeTargetHz(normalized);
  };

  const commitHzText = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      setInputText(formatHzValue(targetHz));
      setInputError(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < MIN_TARGET_HZ || parsed > MAX_TARGET_HZ) {
      setInputError(`목표 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위여야 합니다.`);
      return;
    }
    applyDirectHz(parsed);
  };

  const handleInputChange = (nextRaw: string) => {
    setInputText(nextRaw);
    if (nextRaw.trim() === '') {
      setInputError(null);
      return;
    }
    const parsed = Number(nextRaw);
    if (Number.isFinite(parsed)) {
      if (parsed >= MIN_TARGET_HZ && parsed <= MAX_TARGET_HZ) {
        setInputError(null);
        onChangeTargetHz(clampHz(parsed));
      } else {
        setInputError(`목표 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위여야 합니다.`);
      }
    }
  };

  const handleNudge = (delta: number) => {
    applyDirectHz(targetHz + delta);
  };

  const handleNoteTextSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = noteInputText.trim();
    if (trimmed.length === 0) {
      setNoteInputError('음이름을 입력해 주세요. 예: C#, A2, Bb3');
      return;
    }
    const resolved = parseNoteInput(trimmed, targetNote.octave, MIN_TARGET_HZ, MAX_TARGET_HZ);
    if (!resolved) {
      setNoteInputError(getNoteParseErrorMessage(trimmed));
      return;
    }
    setNoteInputText('');
    applyDirectHz(resolved.frequencyHz);
  };

  const handleSelectNoteName = (nextName: NoteName) => {
    const resolved = resolveNoteToTargetHz(
      nextName,
      targetNote.octave,
      MIN_TARGET_HZ,
      MAX_TARGET_HZ,
    );
    applyDirectHz(resolved.frequencyHz);
  };

  const handleSelectOctave = (nextOctave: number) => {
    applyDirectHz(noteToFrequency(currentNoteName, nextOctave));
  };

  const handleApplyRecommendation = (rec: DrumSizeRecommendation) => {
    const recommendedHz = isDualHead && activeHead === 'reso' ? rec.resoHz : rec.batterHz;
    applyDirectHz(recommendedHz);
  };

  const handleOpenQuickSave = () => {
    setSaveName(activePresetName ? `${activePresetName} (${formatHzValue(batterHz)}Hz)` : '');
    setSaveBatterHzText(formatHzValue(batterHz));
    setSaveResoHzText(resoHz !== null ? formatHzValue(resoHz) : '');
    setSaveError(null);
    setExpanded(true);
    setSaveOpen(true);
  };

  const handleQuickSaveSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsedBatter = Number(saveBatterHzText);
    if (saveBatterHzText.trim() === '' || !Number.isFinite(parsedBatter)) {
      setSaveError(
        `${isDualHead ? '상피' : '목표'} 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 숫자여야 합니다.`,
      );
      return;
    }

    let parsedReso: number | null = null;
    if (isDualHead) {
      const candidateReso = Number(saveResoHzText);
      if (saveResoHzText.trim() === '' || !Number.isFinite(candidateReso)) {
        setSaveError(`하피 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 숫자여야 합니다.`);
        return;
      }
      parsedReso = candidateReso;
    }

    const error = onQuickSavePreset({
      name: saveName,
      targetHz: parsedBatter,
      resoHz: parsedReso,
      drumType,
      snareWires,
    });
    if (error) {
      setSaveError(error);
      return;
    }
    setSaveError(null);
    setSaveOpen(false);
    setSaveNotice(`"${saveName.trim()}" 프리셋이 저장되었습니다.`);
  };

  if (tunerMode === 'lug' && !expanded) {
    const lugSummaryText = isDualHead
      ? `${activeHead === 'batter' ? '상피' : '하피'} ${targetHz.toFixed(1)} Hz`
      : `${targetHz.toFixed(1)} Hz · ${targetNote.label}`;

    return (
      <section
        className="card target-header target-header-compact target-header-lug-slim"
        aria-label="목표 주파수 설정"
      >
        <div className="target-lug-slim-row">
          <div className="target-lug-slim-info">
            <h1 className="target-name">{activePresetName ?? '직접 입력'}</h1>
            {drumType !== 'generic' && (
              <span className="badge badge-drum-type">{DRUM_TYPE_LABELS[drumType]}</span>
            )}
            <span className="badge badge-kit">러그 대상</span>
            <span className="target-lug-slim-hz tabular">{lugSummaryText}</span>
          </div>

          <div className="target-header-actions">
            {isTonePlaying && (
              <button
                type="button"
                className="btn btn-tone-stop-compact btn-compact"
                onClick={onToggleTone}
              >
                ■ 정지
              </button>
            )}
            {isDualHead && (
              <button
                type="button"
                className="btn btn-secondary btn-compact target-lug-head-btn"
                onClick={() =>
                  onChangeActiveHead(activeHead === 'batter' ? 'reso' : 'batter')
                }
              >
                {activeHead === 'batter' ? '하피로' : '상피로'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              aria-expanded={false}
              onClick={() => setExpanded(true)}
            >
              편집 ▼
            </button>
          </div>
        </div>

        {toneError && (
          <p className="field-error" role="alert">
            {toneError}
          </p>
        )}

        {simError && (
          <p className="field-error" role="alert">
            {simError}
          </p>
        )}

        {saveNotice && (
          <p className="field-success" role="status">
            {saveNotice}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="card target-header target-header-compact" aria-label="목표 주파수 설정">
      {/* Row 1: Drum identity & mode/edit toggles */}
      <div className="target-title-row">
        <div className="target-identity">
          <div className="target-name-line">
            <h1 className="target-name">{activePresetName ?? '직접 입력'}</h1>
            {drumType !== 'generic' && (
              <span className="badge badge-drum-type">{DRUM_TYPE_LABELS[drumType]}</span>
            )}
            {isTemporaryOverride && <span className="badge badge-warn">임시 변경</span>}
            {tunerMode === 'lug' && <span className="badge badge-kit">러그 대상</span>}
            {isDualHead && (
              <span className="badge badge-mute-tip" role="status">
                {activeHead === 'batter'
                  ? '하피 뮤트'
                  : drumType === 'snare'
                    ? '상피 뮤트·와이어 OFF'
                    : '상피 뮤트'}
              </span>
            )}
          </div>
        </div>

        <div className="target-header-actions">
          {mode === 'single' && (
            <button
              type="button"
              className={`btn btn-compact ${isDualHead ? 'btn-ghost' : 'btn-secondary'}`}
              onClick={onToggleDualHead}
            >
              {isDualHead ? '단일 전환' : '양면 켜기'}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-compact ${expanded ? 'btn-accent-outline' : 'btn-ghost'}`}
            aria-expanded={expanded}
            onClick={handleToggleExpanded}
          >
            {expanded ? '접기 ▲' : '편집 ▼'}
          </button>
        </div>
      </div>

      {/* Row 2 (Conditional): Slim Dual-Head Switcher */}
      {isDualHead && (
        <div className="dual-head-block">
          <div className="head-segment-switch" role="tablist" aria-label="상피/하피 선택">
            <button
              type="button"
              role="tab"
              aria-selected={activeHead === 'batter'}
              className={`head-segment-btn ${activeHead === 'batter' ? 'is-active' : ''}`}
              onClick={() => onChangeActiveHead('batter')}
            >
              <span className="head-segment-title">상피 (Batter)</span>
              <span className="head-segment-hz tabular">{formatHzValue(batterHz)} Hz</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeHead === 'reso'}
              className={`head-segment-btn ${activeHead === 'reso' ? 'is-active' : ''}`}
              onClick={() => onChangeActiveHead('reso')}
            >
              <span className="head-segment-title">하피 (Reso)</span>
              <span className="head-segment-hz tabular">{formatHzValue(resoHz)} Hz</span>
            </button>
          </div>
        </div>
      )}

      {/* Row 3: Quick Target Hz Readout + -1/+1 + Compact Reference Tone & Hit Preview */}
      <div className="target-quick-bar">
        <div className="target-quick-hz-row">
          <button
            type="button"
            className={`target-hz-readout-btn tabular ${expanded ? 'is-expanded' : ''}`}
            aria-expanded={expanded}
            aria-label={`현재 목표 ${targetHz.toFixed(1)} Hz, 참고 음이름 ${targetNote.label}. 탭하여 세부 편집 ${
              expanded ? '접기' : '열기'
            }`}
            onClick={handleToggleExpanded}
          >
            <span className="target-hz-main">{targetHz.toFixed(1)} Hz</span>
            <span className="target-hz-dot" aria-hidden="true">
              ·
            </span>
            <span className="target-hz-note">{targetNote.label}</span>
            <span className="target-hz-edit-hint" aria-hidden="true">
              ✎
            </span>
          </button>

          <div className="quick-nudge-pair" role="group" aria-label="1Hz 빠른 미세조정">
            <button
              type="button"
              className="btn btn-nudge quick-nudge-btn"
              aria-label="목표 주파수 1 Hz 내리기"
              onClick={() => handleNudge(-1)}
            >
              -1
            </button>
            <button
              type="button"
              className="btn btn-nudge quick-nudge-btn"
              aria-label="목표 주파수 1 Hz 올리기"
              onClick={() => handleNudge(1)}
            >
              +1
            </button>
          </div>
        </div>

        <div className="target-quick-audio-row">
          <button
            type="button"
            className={`btn btn-compact quick-audio-btn ${
              isTonePlaying ? 'btn-tone-stop' : 'btn-tone-play'
            }`}
            onClick={onToggleTone}
            aria-pressed={isTonePlaying}
          >
            {isTonePlaying ? (
              <>
                <span className="tone-live-dot" aria-hidden="true" />
                <span>■ 정지</span>
              </>
            ) : (
              <span>🔊 기준음</span>
            )}
          </button>

          <button
            type="button"
            className="btn btn-compact quick-audio-btn btn-hit-preview-compact"
            onClick={onPlayHitPreview}
          >
            <span>🥁 타격음</span>
          </button>
        </div>
      </div>

      {toneError && (
        <p className="field-error" role="alert">
          {toneError}
        </p>
      )}

      {simError && (
        <p className="field-error" role="alert">
          {simError}
        </p>
      )}

      {saveNotice && (
        <p className="field-success" role="status">
          {saveNotice}
        </p>
      )}

      {/* Expandable Detailed Edit Panel */}
      {expanded && (
        <div className="target-edit-drawer" aria-label="목표 주파수 세부 편집">
          <div className="target-controls-row">
            <label className="hz-input-box">
              <span className="sr-only">
                {isDualHead
                  ? activeHead === 'batter'
                    ? '상피 목표 주파수 (Hz)'
                    : '하피 목표 주파수 (Hz)'
                  : '목표 주파수 (Hz)'}
              </span>
              <input
                type="number"
                inputMode="decimal"
                min={MIN_TARGET_HZ}
                max={MAX_TARGET_HZ}
                step="0.1"
                value={inputText}
                onFocus={() => {
                  isEditingRef.current = true;
                }}
                onChange={(e) => handleInputChange(e.target.value)}
                onBlur={(e) => {
                  isEditingRef.current = false;
                  commitHzText(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                aria-label={
                  isDualHead
                    ? activeHead === 'batter'
                      ? '상피 목표 주파수 입력 (Hz)'
                      : '하피 목표 주파수 입력 (Hz)'
                    : '목표 주파수 입력 (Hz)'
                }
                className="hz-number-input"
              />
              <span className="hz-unit">Hz</span>
            </label>

            <div className="nudge-group" role="group" aria-label="주파수 미세조정">
              {NUDGE_DELTAS.map((delta) => (
                <button
                  key={delta}
                  type="button"
                  className="btn btn-nudge"
                  onClick={() => handleNudge(delta)}
                >
                  {delta > 0 ? `+${delta}` : delta}
                </button>
              ))}
            </div>
          </div>

          {inputError && (
            <p className="field-error" role="alert">
              {inputError}
            </p>
          )}

          {/* Note Dropdowns & Direct Note Input */}
          <div className="note-settings-block" aria-label="음계로 목표 설정">
            <div className="note-select-row">
              <label className="note-select-field">
                <span className="sr-only">음이름 선택</span>
                <select
                  className="note-select"
                  aria-label="음이름 선택"
                  value={currentNoteName}
                  onChange={(e) => handleSelectNoteName(e.target.value as NoteName)}
                >
                  {NOTE_NAMES.map((noteName) => (
                    <option key={noteName} value={noteName}>
                      {noteName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="note-select-field note-octave-field">
                <span className="sr-only">옥타브 선택</span>
                <select
                  className="note-select tabular"
                  aria-label="옥타브 선택"
                  value={selectedOctave}
                  onChange={(e) => handleSelectOctave(Number(e.target.value))}
                >
                  {validOctaves.map((oct) => {
                    const hz = noteToFrequency(currentNoteName, oct);
                    return (
                      <option key={oct} value={oct}>
                        {currentNoteName}
                        {oct} ({hz.toFixed(1)} Hz)
                      </option>
                    );
                  })}
                </select>
              </label>
            </div>

            <form className="note-input-form" onSubmit={handleNoteTextSubmit}>
              <label className="note-text-field">
                <span className="sr-only">음이름 직접 입력</span>
                <input
                  type="text"
                  className="note-text-input"
                  placeholder="음계 입력 (예: C#, A2, Bb3)"
                  value={noteInputText}
                  onChange={(e) => {
                    setNoteInputText(e.target.value);
                    if (noteInputError) {
                      setNoteInputError(null);
                    }
                  }}
                  aria-label="음이름 직접 입력"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </label>
              <button type="submit" className="btn btn-secondary btn-compact note-apply-btn">
                적용
              </button>
            </form>

            {noteInputError && (
              <p className="field-error" role="alert">
                {noteInputError}
              </p>
            )}
          </div>

          {/* Drum Size Recommended Pitch Chips */}
          <div className="size-rec-block" aria-label="드럼 크기별 권장 음역">
            <div className="size-rec-header">
              <span className="size-rec-title">
                📏 크기별 권장 {isDualHead ? (activeHead === 'reso' ? '하피' : '상피') : ''} 음역
              </span>
              {drumType !== 'generic' && (
                <button
                  type="button"
                  className="btn btn-ghost btn-compact size-rec-filter-btn"
                  onClick={() => setShowAllSizes((prev) => !prev)}
                >
                  {showAllSizes ? `${DRUM_TYPE_LABELS[drumType]}만 보기` : '전체 크기'}
                </button>
              )}
            </div>

            <div className="size-rec-chips" role="group" aria-label="크기별 권장 주파수 칩">
              {sizeRecommendations.map((rec) => {
                const recHz = isDualHead && activeHead === 'reso' ? rec.resoHz : rec.batterHz;
                const isSelected = Math.abs(targetHz - recHz) < 0.2;
                return (
                  <button
                    key={rec.id}
                    type="button"
                    className={`btn btn-chip btn-compact size-rec-chip ${
                      isSelected ? 'is-selected' : ''
                    }`}
                    onClick={() => handleApplyRecommendation(rec)}
                  >
                    <span>{rec.label}</span>
                    <strong className="tabular">{recHz}Hz</strong>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Coupled Acoustics & Snare Wire Strand Controls */}
          <div className="hit-preview-card" aria-label="양면 음향 및 스네어 스트랜드 설정">
            {coupledAcoustics && coupledNote && (
              <div className="coupled-info-line tabular">
                <span className="coupled-info-label">뮤트 해제</span>
                <strong>
                  결합 기본음 ~{coupledAcoustics.coupledFundamentalHz.toFixed(1)} Hz (
                  {coupledNote.label})
                </strong>
              </div>
            )}

            <div className="wire-control-block">
              <div className="wire-toggle-row">
                <span className="wire-control-label">스네어 스트랜드 (타격음 시연)</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={snareWires}
                  className={`toggle-switch ${snareWires ? 'is-on' : ''}`}
                  onClick={onToggleSnareWires}
                >
                  <span className="toggle-knob" aria-hidden="true" />
                  <span className="toggle-text">{snareWires ? 'ON' : 'OFF'}</span>
                </button>
              </div>

              {snareWires && (
                <div className="wire-tension-row" role="group" aria-label="스네어 스트랜드 장력">
                  {WIRE_TENSION_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={`btn btn-chip btn-compact ${
                        wireTension === option.value ? 'is-selected' : ''
                      }`}
                      aria-pressed={wireTension === option.value}
                      onClick={() => onChangeWireTension(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Quick-save as Preset */}
          {!saveOpen ? (
            <button
              type="button"
              className={`btn ${
                showQuickSaveTrigger ? 'btn-accent-outline' : 'btn-secondary'
              } btn-compact quick-save-open-btn`}
              onClick={handleOpenQuickSave}
            >
              💾 현재 설정을 새 프리셋으로 저장
            </button>
          ) : (
            <form className="quick-save-panel" onSubmit={handleQuickSaveSubmit}>
              <div className="quick-save-header">
                <strong>프리셋으로 저장</strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-compact"
                  onClick={() => {
                    setSaveOpen(false);
                    setSaveError(null);
                  }}
                >
                  취소
                </button>
              </div>
              <div className={`quick-save-fields ${isDualHead ? 'is-dual' : ''}`}>
                <label className="form-field quick-save-name-field">
                  <span>드럼 이름</span>
                  <input
                    type="text"
                    maxLength={MAX_NAME_LENGTH}
                    placeholder="예: 메인 스네어"
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    autoFocus
                  />
                </label>
                <label className="form-field form-field-hz">
                  <span>{isDualHead ? '상피 (Hz)' : '주파수 (Hz)'}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={MIN_TARGET_HZ}
                    max={MAX_TARGET_HZ}
                    step="0.1"
                    value={saveBatterHzText}
                    onChange={(e) => setSaveBatterHzText(e.target.value)}
                  />
                </label>
                {isDualHead && (
                  <label className="form-field form-field-hz">
                    <span>하피 (Hz)</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={MIN_TARGET_HZ}
                      max={MAX_TARGET_HZ}
                      step="0.1"
                      value={saveResoHzText}
                      onChange={(e) => setSaveResoHzText(e.target.value)}
                    />
                  </label>
                )}
              </div>
              {(isDualHead || drumType !== 'generic' || snareWires) && (
                <p className="quick-save-meta">
                  저장 설정: {DRUM_TYPE_LABELS[drumType]}
                  {isDualHead ? ' · 양면(상피+하피)' : ' · 단일'}
                  {snareWires ? ' · 스트랜드 ON' : ''}
                </p>
              )}
              {saveError && (
                <p className="field-error" role="alert">
                  {saveError}
                </p>
              )}
              <div className="quick-save-actions">
                <button type="submit" className="btn btn-primary btn-compact">
                  저장
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
