import { useEffect, useRef } from 'react';
import type { DrumKit, DrumPreset } from '../storage/tunerStore.ts';

export interface KitStepBarProps {
  kit: DrumKit;
  kitPresets: DrumPreset[];
  activeIndex: number;
  tunedPresetIds: ReadonlySet<string>;
  onSelectIndex: (index: number) => void;
  onExitKitMode: () => void;
}

export function isKitSlotTuned(
  tunedPresetIds: ReadonlySet<string>,
  kitId: string,
  index: number,
  preset: DrumPreset,
): boolean {
  const baseKey = `${kitId}:${index}:${preset.id}`;
  if (preset.resoHz != null) {
    return (
      tunedPresetIds.has(`${baseKey}:batter`) &&
      tunedPresetIds.has(`${baseKey}:reso`)
    );
  }
  return tunedPresetIds.has(`${baseKey}:batter`) || tunedPresetIds.has(baseKey);
}

export function KitStepBar({
  kit,
  kitPresets,
  activeIndex,
  tunedPresetIds,
  onSelectIndex,
  onExitKitMode,
}: KitStepBarProps) {
  const activeChipRef = useRef<HTMLButtonElement | null>(null);
  const total = kitPresets.length;
  const canPrev = activeIndex > 0;
  const canNext = activeIndex < total - 1;
  const tunedCount = kitPresets.reduce(
    (count, preset, index) =>
      isKitSlotTuned(tunedPresetIds, kit.id, index, preset) ? count + 1 : count,
    0,
  );

  useEffect(() => {
    const el = activeChipRef.current;
    if (typeof el?.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [activeIndex, kit.id]);

  return (
    <section className="card kit-step-bar" aria-label="드럼셋 순차 조율">
      <div className="kit-step-header">
        <div className="kit-step-title-group">
          <span className="badge badge-kit">드럼셋</span>
          <strong className="kit-step-name">{kit.name}</strong>
          <span className="kit-step-progress">
            {activeIndex + 1}/{total} · 완료 {tunedCount}/{total}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-compact kit-exit-btn"
          onClick={onExitKitMode}
        >
          단일 모드
        </button>
      </div>

      <div className="kit-step-carousel">
        <button
          type="button"
          className="btn btn-secondary kit-carousel-arrow"
          aria-label="이전 드럼"
          disabled={!canPrev}
          onClick={() => onSelectIndex(activeIndex - 1)}
        >
          ‹
        </button>

        <div className="kit-chips" role="tablist" aria-label="드럼셋 구성 드럼">
          {kitPresets.map((preset, index) => {
            const isActive = index === activeIndex;
            const isTuned = isKitSlotTuned(tunedPresetIds, kit.id, index, preset);
            return (
              <button
                key={`${preset.id}-${index}`}
                ref={isActive ? activeChipRef : undefined}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`kit-chip ${isActive ? 'is-active' : ''} ${isTuned ? 'is-tuned' : ''}`}
                onClick={() => onSelectIndex(index)}
              >
                <span className="kit-chip-index">
                  {isTuned ? '✓' : index + 1}
                </span>
                <span className="kit-chip-name">{preset.name}</span>
                <span className="kit-chip-hz">
                  {preset.resoHz != null
                    ? `${preset.targetHz.toFixed(preset.targetHz % 1 === 0 ? 0 : 1)}/${preset.resoHz.toFixed(preset.resoHz % 1 === 0 ? 0 : 1)}Hz`
                    : `${preset.targetHz.toFixed(preset.targetHz % 1 === 0 ? 0 : 1)}Hz`}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="btn btn-secondary kit-carousel-arrow"
          aria-label="다음 드럼"
          disabled={!canNext}
          onClick={() => onSelectIndex(activeIndex + 1)}
        >
          ›
        </button>
      </div>
    </section>
  );
}
