import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  computeCoupledAcoustics,
  type SnareWireTension,
} from '../audio/drumSimulator.ts';
import {
  NOTE_NAMES,
  frequencyToNote,
  getValidOctavesForNote,
  noteToFrequency,
  parseNoteInput,
  resolveNoteToTargetHz,
  type NoteName,
} from '../dsp/index.ts';
import {
  MAX_NAME_LENGTH,
  MAX_TARGET_HZ,
  MIN_TARGET_HZ,
  type DrumHeadSide,
  type DrumType,
} from '../storage/tunerStore.ts';

export interface QuickSavePresetPayload {
  name: string;
  targetHz: number;
  resoHz: number | null;
  drumType: DrumType;
  snareWires: boolean;
}

export interface TargetHeaderProps {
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
    if (!saveNotice) {
      return;
    }
    const timer = window.setTimeout(() => setSaveNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [saveNotice]);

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

  const headGuideText = isDualHead
    ? activeHead === 'batter'
      ? '상피 조율: 하피를 뮤트하고 타격하세요'
      : drumType === 'snare'
        ? '하피 조율: 상피를 뮤트하고 스네어 스트랜드를 끄세요'
        : '하피 조율: 상피를 뮤트하고 타격하세요'
    : null;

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
    const normalized = clampHz(parsed);
    setInputError(null);
    setInputText(formatHzValue(normalized));
    onChangeTargetHz(normalized);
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
    const nextHz = clampHz(targetHz + delta);
    setInputError(null);
    setInputText(formatHzValue(nextHz));
    onChangeTargetHz(nextHz);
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
    setNoteInputError(null);
    setNoteInputText('');
    setInputError(null);
    setInputText(formatHzValue(resolved.frequencyHz));
    onChangeTargetHz(resolved.frequencyHz);
  };

  const handleSelectNoteName = (nextName: NoteName) => {
    const resolved = resolveNoteToTargetHz(
      nextName,
      targetNote.octave,
      MIN_TARGET_HZ,
      MAX_TARGET_HZ,
    );
    setNoteInputError(null);
    setInputError(null);
    setInputText(formatHzValue(resolved.frequencyHz));
    onChangeTargetHz(resolved.frequencyHz);
  };

  const handleSelectOctave = (nextOctave: number) => {
    const nextHz = clampHz(noteToFrequency(currentNoteName, nextOctave));
    setNoteInputError(null);
    setInputError(null);
    setInputText(formatHzValue(nextHz));
    onChangeTargetHz(nextHz);
  };

  const handleOpenQuickSave = () => {
    setSaveName(activePresetName ? `${activePresetName} (${formatHzValue(batterHz)}Hz)` : '');
    setSaveBatterHzText(formatHzValue(batterHz));
    setSaveResoHzText(resoHz !== null ? formatHzValue(resoHz) : '');
    setSaveError(null);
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

  return (
    <section className="card target-header" aria-label="목표 주파수 설정">
      <div className="target-title-row">
        <div className="target-identity">
          <span className="target-label">
            현재 목표
            {isDualHead ? (activeHead === 'batter' ? ' · 상피 (Batter)' : ' · 하피 (Reso)') : ''}
          </span>
          <div className="target-name-line">
            <h1 className="target-name">{activePresetName ?? '직접 입력'}</h1>
            {drumType !== 'generic' && (
              <span className="badge badge-drum-type">{DRUM_TYPE_LABELS[drumType]}</span>
            )}
            {isTemporaryOverride && (
              <span className="badge badge-warn">임시 변경</span>
            )}
            <span className="badge badge-note" aria-label={`참고 음이름 ${targetNote.label}`}>
              {targetNote.label}
            </span>
          </div>
        </div>

        <div className="target-header-actions">
          {mode === 'single' && (
            <button
              type="button"
              className={`btn btn-compact ${isDualHead ? 'btn-ghost' : 'btn-secondary'}`}
              onClick={onToggleDualHead}
            >
              {isDualHead ? '단일로 전환' : '양면 조율 켜기'}
            </button>
          )}
          {showQuickSaveTrigger && !saveOpen && (
            <button
              type="button"
              className="btn btn-accent-outline btn-compact"
              onClick={handleOpenQuickSave}
            >
              프리셋으로 저장
            </button>
          )}
        </div>
      </div>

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
          {headGuideText && (
            <p className="head-guide-line" role="status">
              {headGuideText}
            </p>
          )}
        </div>
      )}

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

      <button
        type="button"
        className={`btn btn-tone ${isTonePlaying ? 'btn-tone-stop' : 'btn-tone-play'}`}
        onClick={onToggleTone}
        aria-pressed={isTonePlaying}
      >
        {isTonePlaying ? (
          <>
            <span className="tone-btn-main">
              <span className="tone-live-dot" aria-hidden="true" />
              ■ 정지
            </span>
            <span className="tone-btn-meta">
              <span className="badge badge-tone-live">재생 중</span>
              <span className="tone-btn-sub tabular">
                {formatHzValue(targetHz)} Hz · {targetNote.label}
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="tone-btn-main">▶ 기준음 듣기</span>
            <span className="tone-btn-sub tabular">
              {formatHzValue(targetHz)} Hz · {targetNote.label}
            </span>
          </>
        )}
      </button>

      {toneError && (
        <p className="field-error" role="alert">
          {toneError}
        </p>
      )}

      <div className="hit-preview-card" aria-label="드럼 타격 미리듣기">
        <div className="hit-preview-top">
          <button
            type="button"
            className="btn btn-hit-preview"
            onClick={onPlayHitPreview}
          >
            <span className="hit-preview-btn-main">
              {isDualHead ? '🥁 양면 타격 미리듣기' : '🥁 타격 미리듣기'}
            </span>
            <span className="hit-preview-btn-sub">
              {snareWires ? '스트랜드 ON' : '개방 울림'}
            </span>
          </button>

          {coupledAcoustics && coupledNote && (
            <div className="coupled-info-line tabular">
              <span className="coupled-info-label">뮤트 해제</span>
              <strong>
                결합 기본음 ~{coupledAcoustics.coupledFundamentalHz.toFixed(1)} Hz ({coupledNote.label})
              </strong>
            </div>
          )}
        </div>

        <div className="wire-control-block">
          <div className="wire-toggle-row">
            <span className="wire-control-label">스네어 스트랜드</span>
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

        {simError && (
          <p className="field-error" role="alert">
            {simError}
          </p>
        )}
      </div>

      {saveNotice && (
        <p className="field-success" role="status">
          {saveNotice}
        </p>
      )}

      {saveOpen && (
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
    </section>
  );
}
