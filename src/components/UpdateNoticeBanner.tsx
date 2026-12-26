import type { NativeAppPlatform } from '../audio/internalAudioCapture.ts';
import {
  GITHUB_RELEASES_PAGE_URL,
  isTrustedGitHubReleaseUrl,
  type ReleaseUpdateInfo,
} from '../update/githubReleaseChecker.ts';

export interface UpdateNoticeBannerProps {
  update: ReleaseUpdateInfo;
  nativePlatform?: NativeAppPlatform;
  isNativeApp?: boolean;
  onDismiss: () => void;
}

export function UpdateNoticeBanner({
  update,
  nativePlatform,
  isNativeApp,
  onDismiss,
}: UpdateNoticeBannerProps) {
  const effectivePlatform: NativeAppPlatform =
    nativePlatform ?? (isNativeApp ? 'android' : 'web');
  const hasApkDownload =
    effectivePlatform === 'android' &&
    update.apkDownloadUrl !== null &&
    isTrustedGitHubReleaseUrl(update.apkDownloadUrl);
  const hasIpaDownload =
    effectivePlatform === 'ios' &&
    update.ipaDownloadUrl !== null &&
    isTrustedGitHubReleaseUrl(update.ipaDownloadUrl);
  const rawTargetUrl = hasApkDownload
    ? update.apkDownloadUrl!
    : hasIpaDownload
      ? update.ipaDownloadUrl!
      : update.htmlUrl;
  const targetUrl = isTrustedGitHubReleaseUrl(rawTargetUrl)
    ? rawTargetUrl
    : GITHUB_RELEASES_PAGE_URL;
  const ctaLabel = hasApkDownload
    ? '⬇ APK 받기'
    : hasIpaDownload
      ? '⬇ IPA 받기'
      : '릴리즈 보기';

  return (
    <div className="update-notice-banner" role="status" aria-live="polite">
      <div className="update-notice-info">
        <span className="update-notice-badge" aria-hidden="true">
          🆕
        </span>
        <span className="update-notice-text tabular">
          새 버전 <strong>v{update.latestVersion}</strong> 출시
        </span>
      </div>

      <div className="update-notice-actions">
        <a
          href={targetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-primary btn-compact update-notice-cta"
        >
          {ctaLabel}
        </a>
        <button
          type="button"
          className="btn btn-ghost btn-compact btn-icon update-notice-dismiss"
          aria-label="이번 버전 업데이트 알림 닫기"
          onClick={onDismiss}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
