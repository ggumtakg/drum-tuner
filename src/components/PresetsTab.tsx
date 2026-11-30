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
  type DrumType,
} from '../storage/tunerStore.ts';

export interface PresetFormPayload {
  name: string;
  targetHz: number;
  resoHz: number | null;
  drumType: DrumType;
  snareWires: boolean;
}

export interface PresetsTabProps {
  presets: DrumPreset[];
  kits: DrumKit[];
  activePresetId: string | null;
  onAddPreset: (payload: PresetFormPayload) => string | null;
  onUpdatePreset: (id: string, payload: PresetFormPayload) => string | null;
  onDeletePreset: (id: string) => void;
  onSelectPreset: (preset: DrumPreset) => void;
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
    const ratio = drumType === 'snare' ? 1.45 : 1.2;
    return String(Math.round(clampHzRounded(parsed * ratio)));
  }
  return drumType === 'snare' ? '340' : '150';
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
}: PresetFormFieldsProps) {
  const batterNotePreview = getPreviewNote(hzText)?.label ?? null;
  const resoNotePreview = getPreviewNote(resoHzText)?.label ?? null;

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
}: PresetsTabProps) {
  const [newName, setNewName] = useState('');
  const [newHzText, setNewHzText] = useState('120');
  const [newDualHead, setNewDualHead] = useState(false);
  const [newResoHzText, setNewResoHzText] = useState('174');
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

  const handleSelectNewDrumType = (nextType: DrumType) => {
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

  const handleSelectEditDrumType = (nextType: DrumType) => {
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

  const getReferencingKitNames = (presetId: string): string[] =>
    kits.filter((kit) => kit.presetIds.includes(presetId)).map((kit) => kit.name);

  return (
    <div className="tab-stack">
      <header className="page-header">
        <h1>프리셋</h1>
        <p className="page-subtitle">드럼별 단일·양면 목표 주파수를 저장하고 탭 한 번으로 불러오세요.</p>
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
