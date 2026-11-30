import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  NOTE_NAMES,
  frequencyToNote,
  getValidOctavesForNote,
  noteToFrequency,
  parseNoteInput,
  resolveNoteToTargetHz,
  type NoteName,
} from '../dsp/index.ts';
import { MAX_NAME_LENGTH, MAX_TARGET_HZ, MIN_TARGET_HZ } from '../storage/tunerStore.ts';

export interface TargetHeaderProps {
  mode: 'single' | 'kit';
  activePresetName: string | null;
  targetHz: number;
  isTemporaryOverride: boolean;
  isTonePlaying: boolean;
  toneError?: string | null;
  onChangeTargetHz: (nextHz: number) => void;
  onQuickSavePreset: (name: string, targetHz: number) => string | null;
  onToggleTone: () => void;
}

const NUDGE_DELTAS = [-5, -1, 1, 5] as const;
const EXPLICIT_OCTAVE_NOTE_RE = /^[a-gA-G][#♯b♭]?-?\d+$/;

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
  isTemporaryOverride,
  isTonePlaying,
  toneError = null,
  onChangeTargetHz,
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
  const [saveHzText, setSaveHzText] = useState(() => formatHzValue(targetHz));
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isEditingRef.current) {
      setInputText(formatHzValue(targetHz));
      setInputError(null);
    }
    setNoteInputError(null);
  }, [targetHz]);

  useEffect(() => {
    if (!saveNotice) {
      return;
    }
    const timer = window.setTimeout(() => setSaveNotice(null), 2500);
    return () => window.clearTimeout(timer);
  }, [saveNotice]);

  const targetNote = frequencyToNote(targetHz);
  const currentNoteName: NoteName = targetNote.name;
  const validOctaves = getValidOctavesForNote(currentNoteName, MIN_TARGET_HZ, MAX_TARGET_HZ);
  const selectedOctave = validOctaves.includes(targetNote.octave)
    ? targetNote.octave
    : validOctaves[0];

  const isManualSingle = mode === 'single' && activePresetName === null;
  const showQuickSaveTrigger = isManualSingle || isTemporaryOverride;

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
    setSaveName(activePresetName ? `${activePresetName} (${formatHzValue(targetHz)}Hz)` : '');
    setSaveHzText(formatHzValue(targetHz));
    setSaveError(null);
    setSaveOpen(true);
  };

  const handleQuickSaveSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsedHz = Number(saveHzText);
    if (!Number.isFinite(parsedHz)) {
      setSaveError(`목표 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 숫자여야 합니다.`);
      return;
    }
    const error = onQuickSavePreset(saveName, parsedHz);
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
          <span className="target-label">현재 목표</span>
          <div className="target-name-line">
            <h1 className="target-name">{activePresetName ?? '직접 입력'}</h1>
            {isTemporaryOverride && (
              <span className="badge badge-warn">임시 변경</span>
            )}
            <span className="badge badge-note" aria-label={`참고 음이름 ${targetNote.label}`}>
              {targetNote.label}
            </span>
          </div>
        </div>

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

      <div className="target-controls-row">
        <label className="hz-input-box">
          <span className="sr-only">목표 주파수 (Hz)</span>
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
            aria-label="목표 주파수 입력 (Hz)"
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
          <div className="quick-save-fields">
            <label className="form-field">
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
              <span>주파수 (Hz)</span>
              <input
                type="number"
                inputMode="decimal"
                min={MIN_TARGET_HZ}
                max={MAX_TARGET_HZ}
                step="0.1"
                value={saveHzText}
                onChange={(e) => setSaveHzText(e.target.value)}
              />
            </label>
          </div>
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
