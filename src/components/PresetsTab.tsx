import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  isAndroidNativeApp,
  saveNativeJsonFile,
} from '../audio/internalAudioCapture.ts';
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
  type BackupImportMode,
  type DrumKit,
  type DrumPreset,
  type DrumType,
} from '../storage/tunerStore.ts';

export interface PresetFormPayload {
  name: string;
  targetHz: number;
  resoHz: number | null;
  drumType: DrumType;
  snareWires: boolean;
}

export interface BackupImportFeedback {
  error: string | null;
  importedPresetCount: number;
  importedKitCount: number;
}

export interface PresetRecommendationDraft {
  name: string;
  hzText: string;
  resoHzText: string;
  drumType: DrumType;
  dualHead: boolean;
  snareWires: boolean;
}

export function applyRecommendationToPresetDraft(
  current: PresetRecommendationDraft,
  rec: DrumSizeRecommendation,
  mode: 'create' | 'edit',
): PresetRecommendationDraft {
  const isSnare = rec.drumType === 'snare';
  const trimmedName = current.name.trim();
  const shouldUpdateName =
    trimmedName === '' ||
    (mode === 'create' &&
      DRUM_SIZE_RECOMMENDATIONS.some((item) => item.label === trimmedName));

  return {
    name: shouldUpdateName ? rec.label : current.name,
    hzText: String(rec.batterHz),
    resoHzText: String(rec.resoHz),
    drumType: rec.drumType,
    dualHead: mode === 'create' ? isSnare : isSnare ? true : current.dualHead,
    snareWires: isSnare,
  };
}

export interface PresetsTabProps {
  presets: DrumPreset[];
  kits: DrumKit[];
  activePresetId: string | null;
  onAddPreset: (payload: PresetFormPayload) => string | null;
  onUpdatePreset: (id: string, payload: PresetFormPayload) => string | null;
  onDeletePreset: (id: string) => void;
  onSelectPreset: (preset: DrumPreset) => void;
  onExportBackupJson: () => string;
  onImportBackupJson: (rawJson: string, mode: BackupImportMode) => BackupImportFeedback;
}

const EXPLICIT_OCTAVE_NOTE_RE = /^[a-gA-G][#♯b♭]?-?\d+$/;

const DRUM_TYPE_OPTIONS: ReadonlyArray<{ value: DrumType; label: string }> = [
  { value: 'generic', label: '일반' },
  { value: 'snare', label: '스네어' },
  { value: 'tom', label: '탐' },
  { value: 'kick', label: '킥' },
];

const DRUM_TYPE_BADGE_LABELS: Record<Exclude<DrumType, 'generic'>, string> = {
  snare: '스네어',
  tom: '탐',
  kick: '킥',
};

function clampHzRounded(hz: number): number {
  return Math.round(Math.max(MIN_TARGET_HZ, Math.min(MAX_TARGET_HZ, hz)) * 10) / 10;
}

function suggestResoHzText(batterHzText: string, drumType: DrumType): string {
  const parsed = Number(batterHzText);
  if (
    batterHzText.trim() !== '' &&
    Number.isFinite(parsed) &&
    parsed >= MIN_TARGET_HZ &&
    parsed <= MAX_TARGET_HZ
  ) {
    const ratio = drumType === 'snare' ? Math.pow(2, 7 / 12) : Math.pow(2, 3 / 12);
    const v = clampHzRounded(parsed * ratio);
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }
  return drumType === 'snare' ? '349.2' : '130.8';
}

function getPreviewNote(hzText: string) {
  const parsed = Number(hzText);
  if (
    hzText.trim() === '' ||
    !Number.isFinite(parsed) ||
    parsed < MIN_TARGET_HZ ||
    parsed > MAX_TARGET_HZ
  ) {
    return null;
  }
  return frequencyToNote(parsed);
}

function getNoteErrorMessage(raw: string): string {
  const compact = raw.replace(/\s+/g, '');
  if (EXPLICIT_OCTAVE_NOTE_RE.test(compact)) {
    return `해당 옥타브는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위를 벗어납니다.`;
  }
  return '인식할 수 없는 음이름입니다. 예: C#3, A2, Bb2';
}

function buildBackupFilename(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `drum-tuner-backup-${yyyy}-${mm}-${dd}.json`;
}

interface PresetNoteHelperProps {
  label?: string;
  hzText: string;
  onApplyHz: (nextHzText: string) => void;
}

function PresetNoteHelper({
  label = '음계로 빠르게 설정',
  hzText,
  onApplyHz,
}: PresetNoteHelperProps) {
  const [noteText, setNoteText] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);

  const previewNote = getPreviewNote(hzText);
  const currentNoteName: NoteName = previewNote?.name ?? 'C';
  const preferredOctave = previewNote?.octave ?? 3;
  const validOctaves = getValidOctavesForNote(currentNoteName, MIN_TARGET_HZ, MAX_TARGET_HZ);
  const selectedOctave = validOctaves.includes(preferredOctave)
    ? preferredOctave
    : validOctaves[0];

  const applyNoteText = () => {
    const trimmed = noteText.trim();
    if (trimmed.length === 0) {
      setNoteError('음이름을 입력해 주세요. 예: C#3, A2');
      return;
    }
    const resolved = parseNoteInput(trimmed, preferredOctave, MIN_TARGET_HZ, MAX_TARGET_HZ);
    if (!resolved) {
      setNoteError(getNoteErrorMessage(trimmed));
      return;
    }
    setNoteError(null);
    setNoteText('');
    onApplyHz(String(resolved.frequencyHz));
  };

  const handleSelectNote = (nextName: NoteName) => {
    const resolved = resolveNoteToTargetHz(
      nextName,
      preferredOctave,
      MIN_TARGET_HZ,
      MAX_TARGET_HZ,
    );
    setNoteError(null);
    onApplyHz(String(resolved.frequencyHz));
  };

  const handleSelectOctave = (nextOctave: number) => {
    const nextHz = noteToFrequency(currentNoteName, nextOctave);
    setNoteError(null);
    onApplyHz(String(nextHz));
  };

  return (
    <div className="preset-note-helper" aria-label={label}>
      <span className="preset-note-helper-label">{label}</span>
      <div className="note-select-row">
        <select
          className="note-select"
          aria-label={`${label} 음이름 선택`}
          value={currentNoteName}
          onChange={(e) => handleSelectNote(e.target.value as NoteName)}
        >
          {NOTE_NAMES.map((noteName) => (
            <option key={noteName} value={noteName}>
              {noteName}
            </option>
          ))}
        </select>

        <select
          className="note-select tabular"
          aria-label={`${label} 옥타브 선택`}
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
      </div>

      <div className="note-input-form">
        <input
          type="text"
          className="note-text-input"
          placeholder="음계 입력 (예: C#3, A2)"
          value={noteText}
          onChange={(e) => {
            setNoteText(e.target.value);
            if (noteError) {
              setNoteError(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyNoteText();
            }
          }}
          aria-label={`${label} 음이름 직접 입력`}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
        />
        <button
          type="button"
          className="btn btn-secondary btn-compact note-apply-btn"
          onClick={applyNoteText}
        >
          적용
        </button>
      </div>

      {noteError && (
        <p className="field-error" role="alert">
          {noteError}
        </p>
      )}
    </div>
  );
}

interface PresetFormFieldsProps {
  name: string;
  hzText: string;
  isDualHead: boolean;
  resoHzText: string;
  drumType: DrumType;
  snareWires: boolean;
  namePlaceholder?: string;
  autoFocusName?: boolean;
  onChangeName: (value: string) => void;
  onChangeHzText: (value: string) => void;
  onChangeDualHead: (dual: boolean) => void;
  onChangeResoHzText: (value: string) => void;
  onSelectDrumType: (type: DrumType) => void;
  onChangeSnareWires: (enabled: boolean) => void;
  onApplyRecommendation: (rec: DrumSizeRecommendation) => void;
}

function PresetFormFields({
  name,
  hzText,
  isDualHead,
  resoHzText,
  drumType,
  snareWires,
  namePlaceholder = '예: 스네어, 하이탐',
  autoFocusName = false,
  onChangeName,
  onChangeHzText,
  onChangeDualHead,
  onChangeResoHzText,
  onSelectDrumType,
  onChangeSnareWires,
  onApplyRecommendation,
}: PresetFormFieldsProps) {
  const [showAllRecs, setShowAllRecs] = useState(false);

  const batterNotePreview = getPreviewNote(hzText)?.label ?? null;
  const resoNotePreview = getPreviewNote(resoHzText)?.label ?? null;

  const visibleRecommendations: readonly DrumSizeRecommendation[] =
    drumType === 'generic' || showAllRecs
      ? DRUM_SIZE_RECOMMENDATIONS
      : getRecommendationsByDrumType(drumType);

  const parsedBatterHz = Number(hzText);

  return (
    <>
      <div className="form-field">
        <span>드럼 종류</span>
        <div className="drum-type-grid" role="group" aria-label="드럼 종류 선택">
          {DRUM_TYPE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`btn btn-chip btn-compact ${
                drumType === option.value ? 'is-selected' : ''
              }`}
              aria-pressed={drumType === option.value}
              onClick={() => onSelectDrumType(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {/* Size-based Recommended Frequency Chips */}
      <div className="size-rec-block" aria-label="크기별 권장 주파수 빠른 선택">
        <div className="size-rec-header">
          <span className="size-rec-title">📏 크기별 권장 주파수 빠른 선택</span>
          {drumType !== 'generic' && (
            <button
              type="button"
              className="btn btn-ghost btn-compact size-rec-filter-btn"
              onClick={() => setShowAllRecs((prev) => !prev)}
            >
              {showAllRecs ? `${DRUM_TYPE_BADGE_LABELS[drumType]}만 보기` : '전체 크기'}
            </button>
          )}
        </div>

        <div className="size-rec-chips" role="group" aria-label="크기별 권장 음역 칩">
          {visibleRecommendations.map((rec) => {
            const isSelected =
              Number.isFinite(parsedBatterHz) && Math.abs(parsedBatterHz - rec.batterHz) < 0.2;
            return (
              <button
                key={rec.id}
                type="button"
                className={`btn btn-chip btn-compact size-rec-chip ${
                  isSelected ? 'is-selected' : ''
                }`}
                onClick={() => onApplyRecommendation(rec)}
              >
                <span>{rec.label}</span>
                <strong className="tabular">
                  {isDualHead || rec.drumType === 'snare'
                    ? `${rec.batterHz}/${rec.resoHz}Hz`
                    : `${rec.batterHz}Hz`}
                </strong>
              </button>
            );
          })}
        </div>
      </div>

      <div className="form-field">
        <span>조율 방식</span>
        <div className="dual-mode-grid" role="group" aria-label="조율 방식 선택">
          <button
            type="button"
            className={`btn btn-chip btn-compact ${!isDualHead ? 'is-selected' : ''}`}
            aria-pressed={!isDualHead}
            onClick={() => onChangeDualHead(false)}
          >
            단일
          </button>
          <button
            type="button"
            className={`btn btn-chip btn-compact ${isDualHead ? 'is-selected' : ''}`}
            aria-pressed={isDualHead}
            onClick={() => onChangeDualHead(true)}
          >
            양면 (상피+하피)
          </button>
        </div>
      </div>

      <div className="form-row">
        <label className="form-field">
          <span>드럼 이름</span>
          <input
            type="text"
            maxLength={MAX_NAME_LENGTH}
            placeholder={namePlaceholder}
            value={name}
            onChange={(e) => onChangeName(e.target.value)}
            autoFocus={autoFocusName}
          />
        </label>
        <label className="form-field form-field-hz">
          <span>
            {isDualHead ? '상피 주파수 (Hz)' : '목표 주파수 (Hz)'}
            {batterNotePreview ? ` · ${batterNotePreview}` : ''}
          </span>
          <input
            type="number"
            inputMode="decimal"
            min={MIN_TARGET_HZ}
            max={MAX_TARGET_HZ}
            step="0.1"
            value={hzText}
            onChange={(e) => onChangeHzText(e.target.value)}
          />
        </label>
      </div>

      <PresetNoteHelper
        label={isDualHead ? '상피 음계로 빠르게 설정' : '음계로 빠르게 설정'}
        hzText={hzText}
        onApplyHz={onChangeHzText}
      />

      {isDualHead && (
        <div className="reso-field-group">
          <label className="form-field form-field-hz">
            <span>
              하피 (Reso) 주파수 (Hz)
              {resoNotePreview ? ` · ${resoNotePreview}` : ''}
            </span>
            <input
              type="number"
              inputMode="decimal"
              min={MIN_TARGET_HZ}
              max={MAX_TARGET_HZ}
              step="0.1"
              value={resoHzText}
              onChange={(e) => onChangeResoHzText(e.target.value)}
            />
          </label>
          <PresetNoteHelper
            label="하피 음계로 빠르게 설정"
            hzText={resoHzText}
            onApplyHz={onChangeResoHzText}
          />
        </div>
      )}

      {(drumType === 'snare' || isDualHead) && (
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={snareWires}
            onChange={(e) => onChangeSnareWires(e.target.checked)}
          />
          <span>스네어 스트랜드 기본 ON</span>
        </label>
      )}
    </>
  );
}

export function PresetsTab({
  presets,
  kits,
  activePresetId,
  onAddPreset,
  onUpdatePreset,
  onDeletePreset,
  onSelectPreset,
  onExportBackupJson,
  onImportBackupJson,
}: PresetsTabProps) {
  const [newName, setNewName] = useState('');
  const [newHzText, setNewHzText] = useState('110');
  const [newDualHead, setNewDualHead] = useState(false);
  const [newResoHzText, setNewResoHzText] = useState('130.8');
  const [newDrumType, setNewDrumType] = useState<DrumType>('generic');
  const [newSnareWires, setNewSnareWires] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editHzText, setEditHzText] = useState('');
  const [editDualHead, setEditDualHead] = useState(false);
  const [editResoHzText, setEditResoHzText] = useState('');
  const [editDrumType, setEditDrumType] = useState<DrumType>('generic');
  const [editSnareWires, setEditSnareWires] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Offline JSON Backup & Restore state
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const exportFallbackRef = useRef<HTMLTextAreaElement | null>(null);

  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteJsonText, setPasteJsonText] = useState('');
  const [exportFallbackJson, setExportFallbackJson] = useState<string | null>(null);
  const [pendingReplacePayload, setPendingReplacePayload] = useState<{
    rawJson: string;
    sourceLabel: string;
  } | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  const handleSelectNewDrumType = (nextType: DrumType) => {
    if (nextType === newDrumType) {
      return;
    }
    setNewDrumType(nextType);
    if (nextType === 'snare') {
      setNewDualHead(true);
      setNewResoHzText(suggestResoHzText(newHzText, 'snare'));
      setNewSnareWires(true);
    } else {
      setNewSnareWires(false);
    }
    if (createError) {
      setCreateError(null);
    }
  };

  const handleToggleNewDualHead = (dual: boolean) => {
    setNewDualHead(dual);
    if (dual && getPreviewNote(newResoHzText) === null) {
      setNewResoHzText(suggestResoHzText(newHzText, newDrumType));
    }
    if (createError) {
      setCreateError(null);
    }
  };

  const handleApplyNewRecommendation = (rec: DrumSizeRecommendation) => {
    const next = applyRecommendationToPresetDraft(
      {
        name: newName,
        hzText: newHzText,
        resoHzText: newResoHzText,
        drumType: newDrumType,
        dualHead: newDualHead,
        snareWires: newSnareWires,
      },
      rec,
      'create',
    );
    setNewName(next.name);
    setNewHzText(next.hzText);
    setNewResoHzText(next.resoHzText);
    setNewDrumType(next.drumType);
    setNewDualHead(next.dualHead);
    setNewSnareWires(next.snareWires);
    if (createError) {
      setCreateError(null);
    }
  };

  const handleSelectEditDrumType = (nextType: DrumType) => {
    if (nextType === editDrumType) {
      return;
    }
    setEditDrumType(nextType);
    if (nextType === 'snare') {
      setEditDualHead(true);
      setEditResoHzText(suggestResoHzText(editHzText, 'snare'));
      setEditSnareWires(true);
    } else {
      setEditSnareWires(false);
    }
    if (editError) {
      setEditError(null);
    }
  };

  const handleToggleEditDualHead = (dual: boolean) => {
    setEditDualHead(dual);
    if (dual && getPreviewNote(editResoHzText) === null) {
      setEditResoHzText(suggestResoHzText(editHzText, editDrumType));
    }
    if (editError) {
      setEditError(null);
    }
  };

  const handleApplyEditRecommendation = (rec: DrumSizeRecommendation) => {
    const next = applyRecommendationToPresetDraft(
      {
        name: editName,
        hzText: editHzText,
        resoHzText: editResoHzText,
        drumType: editDrumType,
        dualHead: editDualHead,
        snareWires: editSnareWires,
      },
      rec,
      'edit',
    );
    setEditName(next.name);
    setEditHzText(next.hzText);
    setEditResoHzText(next.resoHzText);
    setEditDrumType(next.drumType);
    setEditDualHead(next.dualHead);
    setEditSnareWires(next.snareWires);
    if (editError) {
      setEditError(null);
    }
  };

  const handleCreateSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsedHz = Number(newHzText);
    if (newHzText.trim() === '' || !Number.isFinite(parsedHz)) {
      setCreateError(
        `${newDualHead ? '상피' : '목표'} 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위의 숫자여야 합니다.`,
      );
      return;
    }

    let parsedReso: number | null = null;
    if (newDualHead) {
      const candidateReso = Number(newResoHzText);
      if (newResoHzText.trim() === '' || !Number.isFinite(candidateReso)) {
        setCreateError(
          `하피 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위의 숫자여야 합니다.`,
        );
        return;
      }
      parsedReso = candidateReso;
    }

    const err = onAddPreset({
      name: newName,
      targetHz: parsedHz,
      resoHz: parsedReso,
      drumType: newDrumType,
      snareWires: newDrumType === 'snare' || newDualHead ? newSnareWires : false,
    });
    if (err) {
      setCreateError(err);
      return;
    }
    setCreateError(null);
    setNewName('');
  };

  const handleStartEdit = (preset: DrumPreset) => {
    setConfirmDeleteId(null);
    setEditingId(preset.id);
    setEditName(preset.name);
    setEditHzText(String(preset.targetHz));
    const hasDual = preset.resoHz !== null && preset.resoHz !== undefined;
    const presetDrumType: DrumType = preset.drumType ?? 'generic';
    setEditDualHead(hasDual);
    setEditResoHzText(
      hasDual && preset.resoHz != null
        ? String(preset.resoHz)
        : suggestResoHzText(String(preset.targetHz), presetDrumType),
    );
    setEditDrumType(presetDrumType);
    setEditSnareWires(
      preset.snareWires !== undefined ? preset.snareWires : presetDrumType === 'snare',
    );
    setEditError(null);
  };

  const handleEditSubmit = (event: FormEvent, id: string) => {
    event.preventDefault();
    const parsedHz = Number(editHzText);
    if (editHzText.trim() === '' || !Number.isFinite(parsedHz)) {
      setEditError(
        `${editDualHead ? '상피' : '목표'} 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위의 숫자여야 합니다.`,
      );
      return;
    }

    let parsedReso: number | null = null;
    if (editDualHead) {
      const candidateReso = Number(editResoHzText);
      if (editResoHzText.trim() === '' || !Number.isFinite(candidateReso)) {
        setEditError(
          `하피 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위의 숫자여야 합니다.`,
        );
        return;
      }
      parsedReso = candidateReso;
    }

    const err = onUpdatePreset(id, {
      name: editName,
      targetHz: parsedHz,
      resoHz: parsedReso,
      drumType: editDrumType,
      snareWires: editDrumType === 'snare' || editDualHead ? editSnareWires : false,
    });
    if (err) {
      setEditError(err);
      return;
    }
    setEditError(null);
    setEditingId(null);
  };

  const handleDownloadBackupFile = async () => {
    setBackupError(null);
    const json = onExportBackupJson();
    const filename = buildBackupFilename();

    if (isAndroidNativeApp()) {
      setBackupNotice(null);
      try {
        const res = await saveNativeJsonFile(filename, json);
        if (res.saved) {
          setExportFallbackJson(null);
          setBackupNotice('JSON 백업 파일을 기기에 저장했습니다.');
          return;
        }
        if (res.cancelled) {
          return;
        }
      } catch {
        // Fall through to fallback textarea & copy guidance
      }
      setExportFallbackJson(json);
      setBackupError(
        '파일 다운로드가 제한된 환경입니다. 아래 표시된 백업 JSON 텍스트를 복사해 보관하거나 옆의 "백업 JSON 복사"를 이용해 주세요.',
      );
      return;
    }

    try {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1500);
      setBackupNotice(
        'JSON 백업 파일 저장을 실행했습니다. 앱 환경에서 다운로드가 제한될 경우 옆의 "백업 JSON 복사"를 이용해 주세요.',
      );
    } catch {
      setExportFallbackJson(json);
      setBackupError(
        '파일 다운로드가 제한된 환경입니다. 아래 표시된 백업 JSON 텍스트를 복사해 보관해 주세요.',
      );
    }
  };

  const handleCopyBackupJson = async () => {
    setBackupError(null);
    const json = onExportBackupJson();

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(json);
        setExportFallbackJson(null);
        setBackupNotice(
          '백업 JSON이 클립보드에 복사되었습니다. 메모장이나 메신저에 붙여넣어 안전하게 보관하세요.',
        );
        return;
      } catch {
        // Fall through to selectable textarea fallback
      }
    }

    setExportFallbackJson(json);
    setBackupNotice(
      '자동 클립보드 접근이 제한되어 아래 백업 텍스트를 준비했습니다. 전체 선택 후 복사해 주세요.',
    );
    window.setTimeout(() => {
      exportFallbackRef.current?.focus();
      exportFallbackRef.current?.select();
    }, 30);
  };

  const applyBackupImportNow = (rawJson: string, mode: BackupImportMode) => {
    setBackupError(null);
    setBackupNotice(null);
    const result = onImportBackupJson(rawJson, mode);
    setPendingReplacePayload(null);
    if (result.error) {
      setBackupError(result.error);
      return;
    }
    setEditingId(null);
    setConfirmDeleteId(null);
    setPasteJsonText('');
    setPasteOpen(false);
    setBackupNotice(
      mode === 'merge'
        ? `백업 병합 완료: 프리셋 ${result.importedPresetCount}개, 드럼셋 ${result.importedKitCount}개를 기존 목록에 추가했습니다.`
        : `전체 덮어쓰기 완료: 프리셋 ${result.importedPresetCount}개, 드럼셋 ${result.importedKitCount}개로 복원했습니다.`,
    );
  };

  const stageOrRunImport = (rawJson: string, sourceLabel: string) => {
    if (rawJson.trim().length === 0) {
      setBackupError('가져올 백업 JSON 데이터가 비어 있습니다.');
      return;
    }
    if (importMode === 'replace' && (presets.length > 0 || kits.length > 0)) {
      setBackupError(null);
      setBackupNotice(null);
      setPendingReplacePayload({ rawJson, sourceLabel });
      return;
    }
    applyBackupImportNow(rawJson, importMode);
  };

  const handleBackupFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      stageOrRunImport(text, file.name);
    } catch {
      setBackupError('선택한 백업 파일을 읽을 수 없습니다. 다시 시도해 주세요.');
    }
  };

  const handlePasteImportSubmit = (event: FormEvent) => {
    event.preventDefault();
    stageOrRunImport(pasteJsonText, '붙여넣은 JSON');
  };

  const getReferencingKitNames = (presetId: string): string[] =>
    kits.filter((kit) => kit.presetIds.includes(presetId)).map((kit) => kit.name);

  return (
    <div className="tab-stack">
      <header className="page-header">
        <h1>프리셋</h1>
        <p className="page-subtitle">
          드럼별 단일·양면 목표 주파수를 저장하고 오프라인으로 백업·복원하세요.
        </p>
      </header>

      <section className="card" aria-label="새 프리셋 추가">
        <h2 className="section-title">새 프리셋 저장</h2>
        <form className="preset-form" onSubmit={handleCreateSubmit}>
          <PresetFormFields
            name={newName}
            hzText={newHzText}
            isDualHead={newDualHead}
            resoHzText={newResoHzText}
            drumType={newDrumType}
            snareWires={newSnareWires}
            onChangeName={setNewName}
            onChangeHzText={(value) => {
              setNewHzText(value);
              if (createError) {
                setCreateError(null);
              }
            }}
            onChangeDualHead={handleToggleNewDualHead}
            onChangeResoHzText={(value) => {
              setNewResoHzText(value);
              if (createError) {
                setCreateError(null);
              }
            }}
            onSelectDrumType={handleSelectNewDrumType}
            onChangeSnareWires={setNewSnareWires}
            onApplyRecommendation={handleApplyNewRecommendation}
          />
          {createError && (
            <p className="field-error" role="alert">
              {createError}
            </p>
          )}
          <button type="submit" className="btn btn-primary">
            프리셋 저장
          </button>
        </form>
      </section>

      <section className="list-section" aria-label="저장된 프리셋 목록">
        <div className="list-section-header">
          <h2 className="section-title">저장된 프리셋 ({presets.length})</h2>
          <span className="list-hint">항목을 탭하면 튜너로 이동합니다</span>
        </div>

        {presets.length === 0 ? (
          <div className="card empty-state">
            <p>저장된 프리셋이 없습니다. 위에서 첫 드럼 프리셋을 추가해 보세요.</p>
          </div>
        ) : (
          <ul className="item-list">
            {presets.map((preset) => {
              const batterNote = frequencyToNote(preset.targetHz);
              const resoHz = preset.resoHz ?? null;
              const resoNote = resoHz !== null ? frequencyToNote(resoHz) : null;
              const drumType: DrumType = preset.drumType ?? 'generic';
              const hasWires = Boolean(preset.snareWires);
              const isEditing = editingId === preset.id;
              const isConfirmingDelete = confirmDeleteId === preset.id;
              const isActive = activePresetId === preset.id;
              const referencingKits = isConfirmingDelete ? getReferencingKitNames(preset.id) : [];

              return (
                <li
                  key={preset.id}
                  className={`card item-card ${isActive ? 'is-active-item' : ''}`}
                >
                  {isEditing ? (
                    <form
                      className="inline-edit-form"
                      onSubmit={(e) => handleEditSubmit(e, preset.id)}
                    >
                      <PresetFormFields
                        name={editName}
                        hzText={editHzText}
                        isDualHead={editDualHead}
                        resoHzText={editResoHzText}
                        drumType={editDrumType}
                        snareWires={editSnareWires}
                        autoFocusName
                        onChangeName={setEditName}
                        onChangeHzText={(value) => {
                          setEditHzText(value);
                          if (editError) {
                            setEditError(null);
                          }
                        }}
                        onChangeDualHead={handleToggleEditDualHead}
                        onChangeResoHzText={(value) => {
                          setEditResoHzText(value);
                          if (editError) {
                            setEditError(null);
                          }
                        }}
                        onSelectDrumType={handleSelectEditDrumType}
                        onChangeSnareWires={setEditSnareWires}
                        onApplyRecommendation={handleApplyEditRecommendation}
                      />
                      {editError && (
                        <p className="field-error" role="alert">
                          {editError}
                        </p>
                      )}
                      <div className="inline-actions">
                        <button type="submit" className="btn btn-primary btn-compact">
                          저장
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-compact"
                          onClick={() => {
                            setEditingId(null);
                            setEditError(null);
                          }}
                        >
                          취소
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="preset-row">
                        <button
                          type="button"
                          className="preset-load-btn"
                          onClick={() => onSelectPreset(preset)}
                        >
                          <div className="preset-main-info">
                            <span className="preset-name">{preset.name}</span>
                            {drumType !== 'generic' && (
                              <span className="badge badge-drum-type">
                                {DRUM_TYPE_BADGE_LABELS[drumType]}
                              </span>
                            )}
                            {hasWires && (
                              <span className="badge badge-wires">스트랜드</span>
                            )}
                            {isActive && <span className="badge badge-active">사용 중</span>}
                          </div>
                          {resoHz !== null && resoNote !== null ? (
                            <div className="preset-freq-info preset-freq-dual tabular">
                              <strong>
                                상피 {preset.targetHz.toFixed(1)} Hz · 하피 {resoHz.toFixed(1)} Hz
                              </strong>
                              <span className="badge badge-note">
                                {batterNote.label} / {resoNote.label}
                              </span>
                            </div>
                          ) : (
                            <div className="preset-freq-info tabular">
                              <strong>{preset.targetHz.toFixed(1)} Hz</strong>
                              <span className="badge badge-note">{batterNote.label}</span>
                            </div>
                          )}
                        </button>

                        <div className="item-card-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-compact"
                            onClick={() => handleStartEdit(preset)}
                          >
                            수정
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-ghost btn-compact"
                            onClick={() => {
                              setEditingId(null);
                              setConfirmDeleteId(
                                isConfirmingDelete ? null : preset.id,
                              );
                            }}
                          >
                            삭제
                          </button>
                        </div>
                      </div>

                      {isConfirmingDelete && (
                        <div className="delete-confirm-box" role="alert">
                          <p>
                            <strong>&quot;{preset.name}&quot;</strong> 프리셋을 삭제할까요?
                          </p>
                          {referencingKits.length > 0 && (
                            <p className="delete-ref-warning">
                              사용 중인 드럼셋: <strong>{referencingKits.join(', ')}</strong>
                              <br />
                              삭제하면 해당 드럼셋 목록에서도 자동으로 제외됩니다.
                            </p>
                          )}
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="btn btn-danger btn-compact"
                              onClick={() => {
                                onDeletePreset(preset.id);
                                setConfirmDeleteId(null);
                              }}
                            >
                              삭제 확인
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-compact"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              취소
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Offline JSON Backup & Restore Card */}
      <section className="card backup-card" aria-label="데이터 백업 및 복원">
        <div className="backup-card-header">
          <h2 className="section-title">데이터 백업 · 복원 (오프라인 JSON)</h2>
          <p className="setting-help">
            계정 연결 없이 프리셋({presets.length}개)과 드럼셋({kits.length}개)을 JSON 파일이나
            텍스트로 안전하게 보관하고 복원할 수 있습니다.
          </p>
        </div>

        <div className="backup-block">
          <span className="setting-sub-label">백업 내보내기</span>
          <div className="backup-export-grid">
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => {
                void handleDownloadBackupFile();
              }}
            >
              ⬇ JSON 파일 저장
            </button>
            <button
              type="button"
              className="btn btn-accent-outline btn-compact"
              onClick={() => {
                void handleCopyBackupJson();
              }}
            >
              📋 백업 JSON 복사
            </button>
          </div>

          {exportFallbackJson !== null && (
            <div className="backup-fallback-box">
              <div className="setting-row-between">
                <span className="setting-sub-label">백업 JSON 텍스트 (길게 눌러 전체 복사)</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-compact"
                  onClick={() => setExportFallbackJson(null)}
                >
                  닫기
                </button>
              </div>
              <textarea
                ref={exportFallbackRef}
                readOnly
                rows={4}
                className="backup-textarea"
                value={exportFallbackJson}
                aria-label="내보낸 백업 JSON 텍스트"
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
          )}
        </div>

        <div className="backup-block">
          <span className="setting-sub-label">백업 가져오기 (복원)</span>
          <div
            className="backup-mode-grid"
            role="radiogroup"
            aria-label="백업 가져오기 방식 선택"
          >
            <button
              type="button"
              role="radio"
              aria-checked={importMode === 'merge'}
              className={`btn btn-chip btn-compact ${
                importMode === 'merge' ? 'is-selected' : ''
              }`}
              onClick={() => {
                setImportMode('merge');
                setPendingReplacePayload(null);
              }}
            >
              기존 목록에 병합(추천)
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={importMode === 'replace'}
              className={`btn btn-chip btn-compact ${
                importMode === 'replace' ? 'is-selected' : ''
              }`}
              onClick={() => {
                setImportMode('replace');
                setPendingReplacePayload(null);
              }}
            >
              전체 덮어쓰기
            </button>
          </div>

          {importMode === 'replace' && (
            <p className="backup-replace-warning" role="status">
              ⚠ 전체 덮어쓰기 선택 시 현재 저장된 프리셋과 드럼셋이 백업 내용으로 완전히 교체됩니다.
            </p>
          )}

          <input
            ref={backupFileInputRef}
            type="file"
            accept=".json,application/json,text/plain"
            className="sr-only"
            onChange={(e) => {
              void handleBackupFileSelected(e);
            }}
          />

          <div className="backup-import-grid">
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => backupFileInputRef.current?.click()}
            >
              📂 .json 파일 불러오기
            </button>
            <button
              type="button"
              className={`btn btn-compact ${
                pasteOpen ? 'btn-accent-outline' : 'btn-ghost'
              }`}
              aria-expanded={pasteOpen}
              onClick={() => setPasteOpen((prev) => !prev)}
            >
              {pasteOpen ? '텍스트 입력 접기 ▲' : 'JSON 텍스트 붙여넣기 ▼'}
            </button>
          </div>

          {pasteOpen && (
            <form className="backup-paste-form" onSubmit={handlePasteImportSubmit}>
              <textarea
                rows={4}
                className="backup-textarea"
                placeholder='{"format":"drum_tuner_backup_v1", ...} 백업 JSON을 여기에 붙여넣으세요'
                value={pasteJsonText}
                onChange={(e) => {
                  setPasteJsonText(e.target.value);
                  if (backupError) {
                    setBackupError(null);
                  }
                }}
                aria-label="가져올 백업 JSON 텍스트 입력"
              />
              <button type="submit" className="btn btn-primary btn-compact">
                {importMode === 'merge' ? '병합하여 가져오기' : '전체 덮어쓰기로 가져오기'}
              </button>
            </form>
          )}

          {pendingReplacePayload && (
            <div className="delete-confirm-box" role="alert">
              <p>
                <strong>&quot;{pendingReplacePayload.sourceLabel}&quot;</strong> 데이터로 현재 모든
                프리셋({presets.length}개)과 드럼셋({kits.length}개)을 덮어쓸까요?
              </p>
              <div className="inline-actions">
                <button
                  type="button"
                  className="btn btn-danger btn-compact"
                  onClick={() =>
                    applyBackupImportNow(pendingReplacePayload.rawJson, 'replace')
                  }
                >
                  덮어쓰기 확인
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-compact"
                  onClick={() => setPendingReplacePayload(null)}
                >
                  취소
                </button>
              </div>
            </div>
          )}
        </div>

        {backupNotice && (
          <p className="field-success" role="status">
            {backupNotice}
          </p>
        )}

        {backupError && (
          <p className="field-error" role="alert">
            {backupError}
          </p>
        )}
      </section>
    </div>
  );
}
