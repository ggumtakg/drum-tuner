import { useEffect, useRef, useState } from 'react';
import type { NativeAppPlatform } from '../audio/internalAudioCapture.ts';
import {
  CURRENT_APP_VERSION,
  GITHUB_RELEASES_PAGE_URL,
  isTrustedGitHubReleaseUrl,
  type ReleaseUpdateInfo,
} from '../update/githubReleaseChecker.ts';

export interface TuningGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentVersion?: string;
  availableUpdate?: ReleaseUpdateInfo | null;
  isCheckingUpdate?: boolean;
  updateCheckFeedback?: string | null;
  nativePlatform?: NativeAppPlatform;
  isNativeApp?: boolean;
  onCheckForUpdates?: () => void;
}

export interface ModalHistoryWindowLike {
  history?: {
    pushState?: (data: unknown, unused: string, url?: string | URL | null) => void;
    back?: () => void;
  };
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
}

interface ActiveModalGuardEntry {
  ignoreNextPopCount: number;
}

interface WinModalHistoryState {
  pendingProgrammaticBackCount: number;
  absorberAttached: boolean;
  activeGuards: Set<ActiveModalGuardEntry>;
  absorber: EventListener;
}

const modalHistoryStateByWin = new WeakMap<
  ModalHistoryWindowLike,
  WinModalHistoryState
>();

function getWinModalHistoryState(win: ModalHistoryWindowLike): WinModalHistoryState {
  let state = modalHistoryStateByWin.get(win);
  if (!state) {
    const created: WinModalHistoryState = {
      pendingProgrammaticBackCount: 0,
      absorberAttached: false,
      activeGuards: new Set(),
      absorber: () => {
        if (created.pendingProgrammaticBackCount <= 0) {
          if (created.absorberAttached) {
            created.absorberAttached = false;
            win.removeEventListener('popstate', created.absorber);
          }
          return;
        }
        created.pendingProgrammaticBackCount--;
        if (created.pendingProgrammaticBackCount === 0 && created.absorberAttached) {
          created.absorberAttached = false;
          win.removeEventListener('popstate', created.absorber);
        }
        for (const guard of created.activeGuards) {
          guard.ignoreNextPopCount++;
        }
      },
    };
    modalHistoryStateByWin.set(win, created);
    state = created;
  }
  return state;
}

export function attachModalBackHistoryGuard(
  onPopClose: () => void,
  win: ModalHistoryWindowLike | undefined = typeof window !== 'undefined' ? window : undefined,
): () => void {
  if (!win) {
    return () => undefined;
  }

  const winState = getWinModalHistoryState(win);
  const guardEntry: ActiveModalGuardEntry = { ignoreNextPopCount: 0 };
  winState.activeGuards.add(guardEntry);

  let closedByPopState = false;
  let cleanedUp = false;
  const canPushHistory = typeof win.history?.pushState === 'function';

  if (canPushHistory) {
    win.history!.pushState!({ drumTunerModal: 'guide' }, '');
  }

  const handlePopState: EventListener = () => {
    if (guardEntry.ignoreNextPopCount > 0) {
      guardEntry.ignoreNextPopCount--;
      return;
    }
    closedByPopState = true;
    onPopClose();
  };

  win.addEventListener('popstate', handlePopState);

  return () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    winState.activeGuards.delete(guardEntry);
    win.removeEventListener('popstate', handlePopState);
    if (
      canPushHistory &&
      !closedByPopState &&
      typeof win.history?.back === 'function'
    ) {
      winState.pendingProgrammaticBackCount++;
      if (!winState.absorberAttached) {
        winState.absorberAttached = true;
        win.addEventListener('popstate', winState.absorber);
      }
      win.history.back();
    }
  };
}

type GuideSectionId = 'basics' | 'dual-snare' | 'lug-noise';

const GUIDE_TABS: ReadonlyArray<{ id: GuideSectionId; label: string }> = [
  { id: 'basics', label: '① 기본 순서' },
  { id: 'dual-snare', label: '② 양면·스네어' },
  { id: 'lug-noise', label: '③ 러그·소음 팁' },
];

export function TuningGuideModal({
  isOpen,
  onClose,
  currentVersion,
  availableUpdate = null,
  isCheckingUpdate = false,
  updateCheckFeedback = null,
  nativePlatform,
  isNativeApp = false,
  onCheckForUpdates,
}: TuningGuideModalProps) {
  const [activeSection, setActiveSection] = useState<GuideSectionId>('basics');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      return;
    }

    const detachHistoryGuard = attachModalBackHistoryGuard(() => {
      onCloseRef.current();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    const hasBody = typeof document !== 'undefined' && Boolean(document.body);
    const prevOverflow = hasBody ? document.body.style.overflow : '';
    if (hasBody) {
      document.body.style.overflow = 'hidden';
    }
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      if (hasBody) {
        document.body.style.overflow = prevOverflow;
      }
      window.removeEventListener('keydown', handleKeyDown);
      detachHistoryGuard();
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tuning-guide-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="modal-kicker">오프라인 현장 매뉴얼</span>
            <h2 id="tuning-guide-modal-title" className="modal-title">
              실전 드럼 튜닝 가이드
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-compact modal-close-btn"
            aria-label="튜닝 가이드 닫기"
            onClick={onClose}
          >
            ✕ 닫기
          </button>
        </div>

        <div className="guide-tabs" role="tablist" aria-label="튜닝 가이드 주제">
          {GUIDE_TABS.map((tab) => {
            const isSelected = activeSection === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`guide-tab-btn ${isSelected ? 'is-active' : ''}`}
                onClick={() => setActiveSection(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="modal-body">
          {activeSection === 'basics' && (
            <div className="guide-section" role="tabpanel" aria-label="기본 조율 순서">
              <article className="guide-card">
                <h3 className="guide-card-title">1. 새 헤드 시팅 &amp; 손조임 (Finger-Tight)</h3>
                <p className="guide-card-text">
                  모든 텐션 로드를 완전히 풀고 후프를 얹은 뒤, 손가락 힘만으로 대각선 두 러그씩
                  동시에 돌려 후프가 헤드에 닿는 지점(주름이 막 펴지기 직전)을 균일하게 맞춥니다.
                </p>
              </article>

              <article className="guide-card">
                <h3 className="guide-card-title">2. 대각선 별 패턴 소폭 조임</h3>
                <p className="guide-card-text">
                  옆 러그로 바로 가지 말고 마주 보는 <strong>대각선 별 패턴</strong> 순서로 드럼키를{' '}
                  <strong>1/4 ~ 1/2바퀴</strong>씩 나누어 조입니다. 한쪽만 급격히 조이면 후프가
                  뒤틀려 배음이 흐려집니다.
                </p>
              </article>

              <article className="guide-card">
                <h3 className="guide-card-title">3. 음정을 내릴 때는 &apos;더 풀었다가 조이기&apos;</h3>
                <p className="guide-card-text">
                  실측값이 목표보다 높을 때는 목표보다 약간 더 낮게 풀었다가 다시 조금 조여
                  마무리하세요. 연주 중 텐션 로드가 풀리는 현상을 막아 줍니다.
                </p>
              </article>
            </div>
          )}

          {activeSection === 'dual-snare' && (
            <div className="guide-section" role="tabpanel" aria-label="양면 및 스네어 조율 요령">
              <article className="guide-card">
                <h3 className="guide-card-title">1. 반대편 헤드는 반드시 완전 뮤트</h3>
                <p className="guide-card-text">
                  상피(Batter)를 잴 때는 하피(Reso)를 방석·수건·무릎 위에 올려 막고, 하피를 잴 때는
                  상피를 막으세요. 양쪽이 동시에 울리면 공기 기둥 결합음 때문에 개별 헤드 주파수가
                  다르게 읽힙니다.
                </p>
              </article>

              <article className="guide-card">
                <h3 className="guide-card-title">2. 스네어 하피 조율 시 스트랜드 OFF 필수</h3>
                <p className="guide-card-text">
                  스네어 와이어(스트랜드)가 켜진 상태에서는 금속 버즈 노이즈가 피치 검출을
                  방해합니다. 레버를 내려 <strong>스트랜드 OFF</strong>로 바꾼 뒤 조율하고, 필요하면
                  와이어 아래에 스틱을 살짝 끼워 격리하세요.
                </p>
              </article>

              <article className="guide-card">
                <h3 className="guide-card-title">3. 상피 vs 하피 음정 성향</h3>
                <ul className="guide-list">
                  <li>
                    <strong>상·하피 동일</strong>: 가장 길고 맑은 서스테인
                  </li>
                  <li>
                    <strong>하피 높게 (+단3도 표준)</strong>: 또렷한 어택과 깔끔하게 정돈된 여운
                  </li>
                  <li>
                    <strong>하피 낮게</strong>: 타격 직후 음정이 떨어지는 묵직한 록 사운드
                  </li>
                </ul>
              </article>
            </div>
          )}

          {activeSection === 'lug-noise' && (
            <div className="guide-section" role="tabpanel" aria-label="센터 vs 러그 및 소음 팁">
              <article className="guide-card">
                <h3 className="guide-card-title">1. 센터 조율 vs 러그 균등 조율</h3>
                <p className="guide-card-text">
                  <strong>센터 조율</strong>은 헤드 정중앙을 쳐서 드럼의 근본음(Fundamental)을
                  목표 Hz에 맞추고, <strong>러그 균등</strong>은 각 러그 앞 엣지 배음(근본음의 약
                  1.5~1.8배)을 모두 같은 수치로 맞춰 불쾌한 맥놀이(울렁거림)를 없앱니다.
                </p>
              </article>

              <article className="guide-card">
                <h3 className="guide-card-title">2. 러그 타격 핵심: 중앙 터치 + 2~3cm 안쪽</h3>
                <p className="guide-card-text">
                  러그 균등 모드에서는 한 손가락을 <strong>헤드 정중앙에 가볍게 얹어</strong> 기본음
                  울림을 억제하고, 림에서 <strong>2~3cm 안쪽 러그 앞</strong>을 모든 러그마다 같은
                  세기로 톡톡 타격하세요.
                </p>
              </article>

              <article className="guide-card">
                <h3 className="guide-card-title">3. 마이크 위치 &amp; 합주실 2초 소음 측정</h3>
                <p className="guide-card-text">
                  휴대폰 마이크를 림 위 5~15cm 거리에 두면 클리핑 없이 가장 정확합니다. 시끄러운
                  합주실에서는 하단 <strong>소음 · 튜닝 설정 → 주변 소음 측정(2초)</strong>을 눌러
                  노이즈 게이트를 자동 보정하세요.
                </p>
              </article>
            </div>
          )}
        </div>

        {(onCheckForUpdates !== undefined ||
          currentVersion !== undefined ||
          availableUpdate !== null ||
          Boolean(updateCheckFeedback)) && (() => {
          const resolvedVersion = currentVersion ?? CURRENT_APP_VERSION;
          const effectivePlatform: NativeAppPlatform =
            nativePlatform ?? (isNativeApp ? 'android' : 'web');
          const hasApkDownload =
            effectivePlatform === 'android' &&
            availableUpdate !== null &&
            availableUpdate.apkDownloadUrl !== null &&
            isTrustedGitHubReleaseUrl(availableUpdate.apkDownloadUrl);
          const hasIpaDownload =
            effectivePlatform === 'ios' &&
            availableUpdate !== null &&
            availableUpdate.ipaDownloadUrl !== null &&
            isTrustedGitHubReleaseUrl(availableUpdate.ipaDownloadUrl);
          const rawUpdateUrl =
            availableUpdate !== null
              ? hasApkDownload
                ? availableUpdate.apkDownloadUrl!
                : hasIpaDownload
                  ? availableUpdate.ipaDownloadUrl!
                  : availableUpdate.htmlUrl
              : GITHUB_RELEASES_PAGE_URL;
          const safeUpdateUrl = isTrustedGitHubReleaseUrl(rawUpdateUrl)
            ? rawUpdateUrl
            : GITHUB_RELEASES_PAGE_URL;
          const updateCtaLabel = hasApkDownload
            ? '⬇ APK 받기'
            : hasIpaDownload
              ? '⬇ IPA 받기'
              : '릴리즈 열기';

          return (
            <div className="guide-version-bar">
              <div className="guide-version-row">
                <div className="guide-version-info tabular">
                  <span className="guide-version-label">
                    앱 버전 v{resolvedVersion}
                  </span>
                  {availableUpdate && (
                    <strong className="guide-version-update-tag">
                      → v{availableUpdate.latestVersion} 업데이트 가능
                    </strong>
                  )}
                </div>

                <div className="guide-version-actions">
                  {availableUpdate && (
                    <a
                      href={safeUpdateUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary btn-compact"
                    >
                      {updateCtaLabel}
                    </a>
                  )}
                  {onCheckForUpdates && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact"
                      disabled={isCheckingUpdate}
                      onClick={onCheckForUpdates}
                    >
                      {isCheckingUpdate ? '확인 중...' : '🔄 업데이트 확인'}
                    </button>
                  )}
                </div>
              </div>

              {updateCheckFeedback && (
                <p className="guide-update-feedback" role="status">
                  {updateCheckFeedback}
                </p>
              )}
            </div>
          );
        })()}

        <div className="modal-footer">
          {activeSection !== 'lug-noise' ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                setActiveSection(activeSection === 'basics' ? 'dual-snare' : 'lug-noise')
              }
            >
              다음 요령 보기 →
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setActiveSection('basics')}
            >
              ← 처음부터 보기
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={onClose}>
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
