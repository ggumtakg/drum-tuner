import { useState, type FormEvent } from 'react';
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
  type DrumKit,
  type DrumPreset,
} from '../storage/tunerStore.ts';

export interface PresetsTabProps {
  presets: DrumPreset[];
  kits: DrumKit[];
  activePresetId: string | null;
  onAddPreset: (name: string, targetHz: number) => string | null;
  onUpdatePreset: (id: string, name: string, targetHz: number) => string | null;
  onDeletePreset: (id: string) => void;
  onSelectPreset: (preset: DrumPreset) => void;
}

const EXPLICIT_OCTAVE_NOTE_RE = /^[a-gA-G][#♯b♭]?-?\d+$/;

function getPreviewNote(hzText: string) {
  const parsed = Number(hzText);
  if (hzText.trim() === '' || !Number.isFinite(parsed) || parsed < MIN_TARGET_HZ || parsed > MAX_TARGET_HZ) {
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

interface PresetNoteHelperProps {
  hzText: string;
  onApplyHz: (nextHzText: string) => void;
}

function PresetNoteHelper({ hzText, onApplyHz }: PresetNoteHelperProps) {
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
    <div className="preset-note-helper" aria-label="음계로 주파수 빠른 설정">
      <span className="preset-note-helper-label">음계로 빠르게 설정</span>
      <div className="note-select-row">
        <select
          className="note-select"
          aria-label="프리셋 음이름 선택"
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
          aria-label="프리셋 옥타브 선택"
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
          aria-label="프리셋 음이름 직접 입력"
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

export function PresetsTab({
  presets,
  kits,
  activePresetId,
  onAddPreset,
  onUpdatePreset,
  onDeletePreset,
  onSelectPreset,
}: PresetsTabProps) {
  const [newName, setNewName] = useState('');
  const [newHzText, setNewHzText] = useState('120');
  const [createError, setCreateError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editHzText, setEditHzText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const createNotePreview = getPreviewNote(newHzText)?.label ?? null;
  const editNotePreview = getPreviewNote(editHzText)?.label ?? null;

  const handleCreateSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsedHz = Number(newHzText);
    if (newHzText.trim() === '' || !Number.isFinite(parsedHz)) {
      setCreateError(`목표 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위의 숫자여야 합니다.`);
      return;
    }
    const err = onAddPreset(newName, parsedHz);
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
    setEditError(null);
  };

  const handleEditSubmit = (event: FormEvent, id: string) => {
    event.preventDefault();
    const parsedHz = Number(editHzText);
    if (editHzText.trim() === '' || !Number.isFinite(parsedHz)) {
      setEditError(`목표 주파수는 ${MIN_TARGET_HZ}~${MAX_TARGET_HZ} Hz 범위의 숫자여야 합니다.`);
      return;
    }
    const err = onUpdatePreset(id, editName, parsedHz);
    if (err) {
      setEditError(err);
      return;
    }
    setEditError(null);
    setEditingId(null);
  };

  const getReferencingKitNames = (presetId: string): string[] =>
    kits.filter((kit) => kit.presetIds.includes(presetId)).map((kit) => kit.name);

  return (
    <div className="tab-stack">
      <header className="page-header">
        <h1>프리셋</h1>
        <p className="page-subtitle">드럼별 목표 주파수를 저장하고 탭 한 번으로 불러오세요.</p>
      </header>

      <section className="card" aria-label="새 프리셋 추가">
        <h2 className="section-title">새 프리셋 저장</h2>
        <form className="preset-form" onSubmit={handleCreateSubmit}>
          <div className="form-row">
            <label className="form-field">
              <span>드럼 이름</span>
              <input
                type="text"
                maxLength={MAX_NAME_LENGTH}
                placeholder="예: 스네어, 하이탐"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label className="form-field form-field-hz">
              <span>
                목표 주파수 (Hz)
                {createNotePreview ? ` · ${createNotePreview}` : ''}
              </span>
              <input
                type="number"
                inputMode="decimal"
                min={MIN_TARGET_HZ}
                max={MAX_TARGET_HZ}
                step="0.1"
                value={newHzText}
                onChange={(e) => setNewHzText(e.target.value)}
              />
            </label>
          </div>
          <PresetNoteHelper
            hzText={newHzText}
            onApplyHz={(nextHz) => {
              setNewHzText(nextHz);
              if (createError) {
                setCreateError(null);
              }
            }}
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
              const note = frequencyToNote(preset.targetHz);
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
                      <div className="form-row">
                        <label className="form-field">
                          <span>드럼 이름</span>
                          <input
                            type="text"
                            maxLength={MAX_NAME_LENGTH}
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            autoFocus
                          />
                        </label>
                        <label className="form-field form-field-hz">
                          <span>
                            주파수 (Hz)
                            {editNotePreview ? ` · ${editNotePreview}` : ''}
                          </span>
                          <input
                            type="number"
                            inputMode="decimal"
                            min={MIN_TARGET_HZ}
                            max={MAX_TARGET_HZ}
                            step="0.1"
                            value={editHzText}
                            onChange={(e) => setEditHzText(e.target.value)}
                          />
                        </label>
                      </div>
                      <PresetNoteHelper
                        hzText={editHzText}
                        onApplyHz={(nextHz) => {
                          setEditHzText(nextHz);
                          if (editError) {
                            setEditError(null);
                          }
                        }}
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
                            {isActive && <span className="badge badge-active">사용 중</span>}
                          </div>
                          <div className="preset-freq-info tabular">
                            <strong>{preset.targetHz.toFixed(1)} Hz</strong>
                            <span className="badge badge-note">{note.label}</span>
                          </div>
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
                            <strong>"{preset.name}"</strong> 프리셋을 삭제할까요?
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
    </div>
  );
}
