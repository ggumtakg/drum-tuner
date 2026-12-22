import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { CalculatedKitDrum } from '../dsp/index.ts';
import {
  MAX_NAME_LENGTH,
  type DrumKit,
  type DrumPreset,
} from '../storage/tunerStore.ts';
import { KitCalculatorPanel } from './KitCalculatorPanel.tsx';

export interface KitsTabProps {
  kits: DrumKit[];
  presets: DrumPreset[];
  activeKitId: string | null;
  isKitMode: boolean;
  lastMeasuredHz?: number | null;
  simError?: string | null;
  onAddKit: (name: string, presetIds: string[]) => string | null;
  onUpdateKit: (id: string, name: string, presetIds: string[]) => string | null;
  onDeleteKit: (id: string) => void;
  onStartKitTuning: (kit: DrumKit) => void;
  onPreviewCalculatedDrum: (drum: CalculatedKitDrum) => void;
  onCreateCalculatedKit: (
    kitName: string,
    drums: readonly CalculatedKitDrum[],
    startImmediately: boolean,
  ) => string | null;
}

function formatPresetHz(hz: number): string {
  return Number.isInteger(hz) ? hz.toFixed(0) : hz.toFixed(1);
}

export function KitsTab({
  kits,
  presets,
  activeKitId,
  isKitMode,
  lastMeasuredHz = null,
  simError = null,
  onAddKit,
  onUpdateKit,
  onDeleteKit,
  onStartKitTuning,
  onPreviewCalculatedDrum,
  onCreateCalculatedKit,
}: KitsTabProps) {
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingKitId, setEditingKitId] = useState<string | null>(null);
  const [kitName, setKitName] = useState('');
  const [selectedPresetIds, setSelectedPresetIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!savedNotice) {
      return;
    }
    const timer = window.setTimeout(() => setSavedNotice(null), 3200);
    return () => window.clearTimeout(timer);
  }, [savedNotice]);

  const presetMap = useMemo(
    () => new Map(presets.map((preset) => [preset.id, preset])),
    [presets],
  );

  const openCalculator = () => {
    setFormOpen(false);
    setEditingKitId(null);
    setConfirmDeleteId(null);
    setCalculatorOpen((prev) => !prev);
  };

  const openCreateForm = () => {
    setCalculatorOpen(false);
    setEditingKitId(null);
    setKitName('');
    setSelectedPresetIds([]);
    setFormError(null);
    setFormOpen(true);
    setConfirmDeleteId(null);
  };

  const openEditForm = (kit: DrumKit) => {
    setCalculatorOpen(false);
    setEditingKitId(kit.id);
    setKitName(kit.name);
    setSelectedPresetIds(kit.presetIds.filter((id) => presetMap.has(id)));
    setFormError(null);
    setFormOpen(true);
    setConfirmDeleteId(null);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingKitId(null);
    setFormError(null);
  };

  const handleAddPresetToSelection = (presetId: string) => {
    setSelectedPresetIds((prev) => [...prev, presetId]);
    setFormError(null);
  };

  const handleRemoveIndex = (index: number) => {
    setSelectedPresetIds((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleMoveIndex = (index: number, direction: -1 | 1) => {
    setSelectedPresetIds((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) {
        return prev;
      }
      const next = prev.slice();
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (selectedPresetIds.length === 0) {
      setFormError('드럼셋에 포함할 프리셋을 최소 1개 이상 선택해 주세요.');
      return;
    }

    const err = editingKitId
      ? onUpdateKit(editingKitId, kitName, selectedPresetIds)
      : onAddKit(kitName, selectedPresetIds);

    if (err) {
      setFormError(err);
      return;
    }

    closeForm();
  };

  const handleSaveCalculatedKit = (
    calcKitName: string,
    drums: readonly CalculatedKitDrum[],
    startImmediately: boolean,
  ): string | null => {
    const err = onCreateCalculatedKit(calcKitName, drums, startImmediately);
    if (err) {
      return err;
    }
    setCalculatorOpen(false);
    if (!startImmediately) {
      setSavedNotice(
        `"${calcKitName.trim()}" 드럼셋과 프리셋 ${drums.length}개가 함께 저장되었습니다.`,
      );
    }
    return null;
  };

  return (
    <div className="tab-stack">
      <header className="page-header kits-page-header">
        <div>
          <h1>드럼셋</h1>
          <p className="page-subtitle">음정 간격 계산기로 세트를 자동 설계하거나 직접 묶어 조율하세요.</p>
        </div>
        <div className="kits-header-actions">
          <button
            type="button"
            className={`btn btn-compact ${
              calculatorOpen ? 'btn-accent-outline' : 'btn-primary'
            }`}
            aria-expanded={calculatorOpen}
            onClick={openCalculator}
          >
            ⚡ 간격 계산기
          </button>
          <button
            type="button"
            className={`btn btn-compact ${
              formOpen && !editingKitId ? 'btn-accent-outline' : 'btn-secondary'
            }`}
            onClick={openCreateForm}
          >
            + 직접 만들기
          </button>
        </div>
      </header>

      {savedNotice && (
        <p className="field-success" role="status">
          {savedNotice}
        </p>
      )}

      {calculatorOpen && (
        <KitCalculatorPanel
          lastMeasuredHz={lastMeasuredHz}
          simError={simError}
          onPreviewDrum={onPreviewCalculatedDrum}
          onSaveCalculatedKit={handleSaveCalculatedKit}
          onClose={() => setCalculatorOpen(false)}
        />
      )}

      {formOpen && (
        <section
          className="card kit-editor"
          aria-label={editingKitId ? '드럼셋 수정' : '새 드럼셋 만들기'}
        >
          <div className="kit-editor-header">
            <h2 className="section-title">
              {editingKitId ? '드럼셋 수정' : '직접 드럼셋 만들기'}
            </h2>
            <button type="button" className="btn btn-ghost btn-compact" onClick={closeForm}>
              닫기
            </button>
          </div>

          <form className="kit-form" onSubmit={handleFormSubmit}>
            <label className="form-field">
              <span>드럼셋 이름</span>
              <input
                type="text"
                maxLength={MAX_NAME_LENGTH}
                placeholder="예: 공연용 5기통 세트"
                value={kitName}
                onChange={(e) => setKitName(e.target.value)}
                autoFocus
              />
            </label>

            <div className="kit-form-block">
              <div className="setting-label">
                조율 순서 ({selectedPresetIds.length}개 선택됨)
              </div>
              {selectedPresetIds.length === 0 ? (
                <p className="kit-empty-selection">
                  아래 저장된 프리셋에서 드럼을 탭해 순서대로 추가하세요.
                </p>
              ) : (
                <ol className="selected-drums-list">
                  {selectedPresetIds.map((presetId, index) => {
                    const preset = presetMap.get(presetId);
                    if (!preset) {
                      return null;
                    }
                    return (
                      <li key={`${presetId}-${index}`} className="selected-drum-row">
                        <span className="selected-drum-order">{index + 1}</span>
                        <span className="selected-drum-label">
                          <strong>{preset.name}</strong>
                          <span className="tabular">
                            {preset.resoHz != null
                              ? `상피 ${formatPresetHz(preset.targetHz)} / 하피 ${formatPresetHz(preset.resoHz)} Hz`
                              : `${formatPresetHz(preset.targetHz)} Hz`}
                          </span>
                        </span>
                        <div className="order-controls">
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            aria-label={`${preset.name} 위로 이동`}
                            disabled={index === 0}
                            onClick={() => handleMoveIndex(index, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            aria-label={`${preset.name} 아래로 이동`}
                            disabled={index === selectedPresetIds.length - 1}
                            onClick={() => handleMoveIndex(index, 1)}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-ghost btn-icon"
                            aria-label={`${preset.name} 제거`}
                            onClick={() => handleRemoveIndex(index)}
                          >
                            ✕
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div className="kit-form-block">
              <div className="setting-label">프리셋 추가</div>
              {presets.length === 0 ? (
                <p className="kit-empty-selection">
                  저장된 프리셋이 없습니다. 먼저 간격 계산기 또는 프리셋 탭에서 드럼을 등록해 주세요.
                </p>
              ) : (
                <div className="preset-picker-grid">
                  {presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="btn btn-chip preset-pick-btn"
                      onClick={() => handleAddPresetToSelection(preset.id)}
                    >
                      <span>+ {preset.name}</span>
                      <span className="tabular">{formatPresetHz(preset.targetHz)}Hz</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {formError && (
              <p className="field-error" role="alert">
                {formError}
              </p>
            )}

            <div className="inline-actions">
              <button type="submit" className="btn btn-primary">
                {editingKitId ? '드럼셋 수정 저장' : '드럼셋 저장'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={closeForm}>
                취소
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="list-section" aria-label="저장된 드럼셋 목록">
        <h2 className="section-title">저장된 드럼셋 ({kits.length})</h2>

        {kits.length === 0 ? (
          <div className="card empty-state">
            <p>
              저장된 드럼셋이 없습니다. 상단 &quot;⚡ 간격 계산기&quot; 또는 &quot;+ 직접
              만들기&quot;로 세트를 구성해 보세요.
            </p>
          </div>
        ) : (
          <ul className="item-list">
            {kits.map((kit) => {
              const resolvedPresets = kit.presetIds
                .map((id) => presetMap.get(id))
                .filter((p): p is DrumPreset => Boolean(p));
              const isActive = isKitMode && activeKitId === kit.id;
              const isConfirmingDelete = confirmDeleteId === kit.id;

              return (
                <li
                  key={kit.id}
                  className={`card kit-card ${isActive ? 'is-active-item' : ''}`}
                >
                  <div className="kit-card-top">
                    <div className="kit-card-title-row">
                      <strong className="kit-card-name">{kit.name}</strong>
                      <span className="badge badge-note">{resolvedPresets.length}개 드럼</span>
                      {isActive && <span className="badge badge-active">조율 중</span>}
                    </div>
                  </div>

                  {resolvedPresets.length === 0 ? (
                    <p className="kit-empty-selection">
                      포함된 프리셋이 없습니다. 수정 버튼을 눌러 드럼을 추가하세요.
                    </p>
                  ) : (
                    <div className="kit-summary-chips">
                      {resolvedPresets.map((preset, idx) => (
                        <span key={`${preset.id}-${idx}`} className="summary-chip">
                          {idx + 1}. {preset.name}{' '}
                          <strong className="tabular">
                            {preset.resoHz != null
                              ? `${formatPresetHz(preset.targetHz)}/${formatPresetHz(preset.resoHz)}Hz`
                              : `${formatPresetHz(preset.targetHz)}Hz`}
                          </strong>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="kit-card-footer">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={resolvedPresets.length === 0}
                      onClick={() => onStartKitTuning(kit)}
                    >
                      조율 시작
                    </button>
                    <div className="item-card-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-compact"
                        onClick={() => openEditForm(kit)}
                      >
                        수정
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-compact"
                        onClick={() =>
                          setConfirmDeleteId(isConfirmingDelete ? null : kit.id)
                        }
                      >
                        삭제
                      </button>
                    </div>
                  </div>

                  {isConfirmingDelete && (
                    <div className="delete-confirm-box" role="alert">
                      <p>
                        <strong>&quot;{kit.name}&quot;</strong> 드럼셋을 삭제할까요? (포함된 개별
                        프리셋은 유지됩니다.)
                      </p>
                      <div className="inline-actions">
                        <button
                          type="button"
                          className="btn btn-danger btn-compact"
                          onClick={() => {
                            onDeleteKit(kit.id);
                            setConfirmDeleteId(null);
                            if (editingKitId === kit.id) {
                              closeForm();
                            }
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
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
