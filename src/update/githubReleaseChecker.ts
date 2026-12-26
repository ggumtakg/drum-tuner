import pkg from '../../package.json';

export const CURRENT_APP_VERSION: string = pkg.version;

export const GITHUB_RELEASES_PAGE_URL =
  'https://github.com/ggumtakg/drum-tuner/releases/latest';
export const GITHUB_LATEST_RELEASE_API_URL =
  'https://api.github.com/repos/ggumtakg/drum-tuner/releases/latest';
export const UPDATE_CACHE_STORAGE_KEY = 'drum_tuner_update_check_v1';
export const AUTO_CHECK_TTL_MS = 6 * 60 * 60 * 1000;

const UPDATE_CHECK_ERROR_MESSAGE =
  '업데이트 정보를 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.';

const STABLE_SEMVER_REGEX =
  /^[vV]?(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$/;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export interface ReleaseUpdateInfo {
  latestVersion: string;
  tagName: string;
  releaseName: string;
  htmlUrl: string;
  apkDownloadUrl: string | null;
  ipaDownloadUrl: string | null;
  publishedAt: string | null;
}

export type UpdateCheckOutcome =
  | {
      status: 'update-available';
      update: ReleaseUpdateInfo;
      dismissed: boolean;
      fromCache: boolean;
    }
  | {
      status: 'up-to-date';
      latestVersion: string;
      fromCache: boolean;
    }
  | { status: 'offline' }
  | { status: 'error'; message: string };

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface CheckLatestReleaseOptions {
  force?: boolean;
  currentVersion?: string;
  nowMs?: number;
  timeoutMs?: number;
  isOnline?: boolean;
  fetchImpl?: typeof fetch;
  storage?: StorageLike;
}

interface PersistedUpdateCache {
  version: 1;
  checkedAt: number | null;
  latestRelease: ReleaseUpdateInfo | null;
  dismissedVersion: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatSemver(parsed: ParsedSemver): string {
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

export function parseSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const match = STABLE_SEMVER_REGEX.exec(raw.trim());
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch };
}

export function compareSemver(a: string, b: string): number | null {
  const parsedA = parseSemver(a);
  const parsedB = parseSemver(b);
  if (!parsedA || !parsedB) {
    return null;
  }
  if (parsedA.major !== parsedB.major) {
    return parsedA.major > parsedB.major ? 1 : -1;
  }
  if (parsedA.minor !== parsedB.minor) {
    return parsedA.minor > parsedB.minor ? 1 : -1;
  }
  if (parsedA.patch !== parsedB.patch) {
    return parsedA.patch > parsedB.patch ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(
  candidateTagOrVersion: string,
  currentVersion: string = CURRENT_APP_VERSION,
): boolean {
  return compareSemver(candidateTagOrVersion, currentVersion) === 1;
}

export function isTrustedGitHubReleaseUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (parsed.hostname === 'github.com') {
      return parsed.pathname.startsWith('/ggumtakg/drum-tuner/');
    }
    if (
      parsed.hostname === 'objects.githubusercontent.com' ||
      parsed.hostname === 'release-assets.githubusercontent.com'
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseGitHubLatestReleasePayload(
  payload: unknown,
): ReleaseUpdateInfo | null {
  if (!isRecord(payload)) {
    return null;
  }
  if (payload.draft === true || payload.prerelease === true) {
    return null;
  }
  if (typeof payload.tag_name !== 'string') {
    return null;
  }
  const tagName = payload.tag_name.trim();
  const semver = parseSemver(tagName);
  if (!semver) {
    return null;
  }

  const latestVersion = formatSemver(semver);
  const releaseName =
    typeof payload.name === 'string' && payload.name.trim().length > 0
      ? payload.name.trim()
      : tagName;
  const htmlUrl = isTrustedGitHubReleaseUrl(payload.html_url)
    ? payload.html_url
    : GITHUB_RELEASES_PAGE_URL;
  const publishedAt =
    typeof payload.published_at === 'string' &&
    payload.published_at.trim().length > 0
      ? payload.published_at.trim()
      : null;

  let preferredApkUrl: string | null = null;
  let fallbackApkUrl: string | null = null;
  let preferredIpaUrl: string | null = null;
  let fallbackIpaUrl: string | null = null;

  if (Array.isArray(payload.assets)) {
    for (const item of payload.assets) {
      if (!isRecord(item) || typeof item.name !== 'string') {
        continue;
      }
      if (!isTrustedGitHubReleaseUrl(item.browser_download_url)) {
        continue;
      }
      const lowerName = item.name.trim().toLowerCase();
      if (lowerName.endsWith('.apk')) {
        if (lowerName === 'drum-tuner.apk' && preferredApkUrl === null) {
          preferredApkUrl = item.browser_download_url;
        } else if (fallbackApkUrl === null) {
          fallbackApkUrl = item.browser_download_url;
        }
      } else if (lowerName.endsWith('.ipa')) {
        if (lowerName === 'drum-tuner-ios-unsigned.ipa' && preferredIpaUrl === null) {
          preferredIpaUrl = item.browser_download_url;
        } else if (fallbackIpaUrl === null) {
          fallbackIpaUrl = item.browser_download_url;
        }
      }
    }
  }

  return {
    latestVersion,
    tagName,
    releaseName,
    htmlUrl,
    apkDownloadUrl: preferredApkUrl ?? fallbackApkUrl,
    ipaDownloadUrl: preferredIpaUrl ?? fallbackIpaUrl,
    publishedAt,
  };
}

function resolveStorage(customStorage?: StorageLike): StorageLike | null {
  if (customStorage) {
    return customStorage;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null;
}

function sanitizeCachedRelease(raw: unknown): ReleaseUpdateInfo | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.latestVersion !== 'string') {
    return null;
  }
  const semver = parseSemver(raw.latestVersion);
  if (!semver) {
    return null;
  }
  const latestVersion = formatSemver(semver);
  const tagName =
    typeof raw.tagName === 'string' && raw.tagName.trim().length > 0
      ? raw.tagName.trim()
      : `v${latestVersion}`;
  const releaseName =
    typeof raw.releaseName === 'string' && raw.releaseName.trim().length > 0
      ? raw.releaseName.trim()
      : tagName;
  const htmlUrl = isTrustedGitHubReleaseUrl(raw.htmlUrl)
    ? raw.htmlUrl
    : GITHUB_RELEASES_PAGE_URL;
  const apkDownloadUrl = isTrustedGitHubReleaseUrl(raw.apkDownloadUrl)
    ? raw.apkDownloadUrl
    : null;
  const ipaDownloadUrl = isTrustedGitHubReleaseUrl(raw.ipaDownloadUrl)
    ? raw.ipaDownloadUrl
    : null;
  const publishedAt =
    typeof raw.publishedAt === 'string' && raw.publishedAt.trim().length > 0
      ? raw.publishedAt.trim()
      : null;

  return {
    latestVersion,
    tagName,
    releaseName,
    htmlUrl,
    apkDownloadUrl,
    ipaDownloadUrl,
    publishedAt,
  };
}

function readUpdateCache(storage: StorageLike | null): PersistedUpdateCache {
  const empty: PersistedUpdateCache = {
    version: 1,
    checkedAt: null,
    latestRelease: null,
    dismissedVersion: null,
  };
  if (!storage) {
    return empty;
  }
  try {
    const rawText = storage.getItem(UPDATE_CACHE_STORAGE_KEY);
    if (!rawText) {
      return empty;
    }
    const parsed: unknown = JSON.parse(rawText);
    if (!isRecord(parsed)) {
      return empty;
    }
    const checkedAt =
      typeof parsed.checkedAt === 'number' && Number.isFinite(parsed.checkedAt)
        ? parsed.checkedAt
        : null;
    const latestRelease = sanitizeCachedRelease(parsed.latestRelease);
    const dismissedSemver =
      typeof parsed.dismissedVersion === 'string'
        ? parseSemver(parsed.dismissedVersion)
        : null;

    return {
      version: 1,
      checkedAt,
      latestRelease,
      dismissedVersion: dismissedSemver ? formatSemver(dismissedSemver) : null,
    };
  } catch {
    return empty;
  }
}

function writeUpdateCache(
  storage: StorageLike | null,
  cache: PersistedUpdateCache,
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(UPDATE_CACHE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota or security errors
  }
}

export function dismissUpdateVersion(
  version: string,
  storage?: StorageLike,
): void {
  const parsed = parseSemver(version);
  if (!parsed) {
    return;
  }
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return;
  }
  const existing = readUpdateCache(resolvedStorage);
  writeUpdateCache(resolvedStorage, {
    ...existing,
    version: 1,
    dismissedVersion: formatSemver(parsed),
  });
}

export async function checkLatestGitHubRelease(
  options?: CheckLatestReleaseOptions,
): Promise<UpdateCheckOutcome> {
  const force = options?.force === true;
  const currentVersion = options?.currentVersion ?? CURRENT_APP_VERSION;
  const nowMs = options?.nowMs ?? Date.now();
  const timeoutMs = options?.timeoutMs ?? 5000;
  const storage = resolveStorage(options?.storage);
  const cached = readUpdateCache(storage);

  if (!force && cached.checkedAt !== null) {
    const ageMs = nowMs - cached.checkedAt;
    if (ageMs >= 0 && ageMs < AUTO_CHECK_TTL_MS) {
      if (cached.latestRelease !== null) {
        if (isNewerVersion(cached.latestRelease.latestVersion, currentVersion)) {
          return {
            status: 'update-available',
            update: cached.latestRelease,
            dismissed:
              cached.dismissedVersion === cached.latestRelease.latestVersion,
            fromCache: true,
          };
        }
        return {
          status: 'up-to-date',
          latestVersion: cached.latestRelease.latestVersion,
          fromCache: true,
        };
      }
      const parsedCurrent = parseSemver(currentVersion);
      return {
        status: 'up-to-date',
        latestVersion: parsedCurrent
          ? formatSemver(parsedCurrent)
          : currentVersion,
        fromCache: true,
      };
    }
  }

  const isOnline =
    options?.isOnline ??
    (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true);
  if (!isOnline) {
    return { status: 'offline' };
  }

  const fetchFn =
    options?.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchFn) {
    return { status: 'error', message: UPDATE_CHECK_ERROR_MESSAGE };
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(GITHUB_LATEST_RELEASE_API_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });

    if (response.status === 404) {
      const parsedCurrent = parseSemver(currentVersion);
      writeUpdateCache(storage, {
        version: 1,
        checkedAt: nowMs,
        latestRelease: null,
        dismissedVersion: force ? null : cached.dismissedVersion,
      });
      return {
        status: 'up-to-date',
        latestVersion: parsedCurrent
          ? formatSemver(parsedCurrent)
          : currentVersion,
        fromCache: false,
      };
    }

    if (!response.ok) {
      return { status: 'error', message: UPDATE_CHECK_ERROR_MESSAGE };
    }

    const payload: unknown = await response.json();
    const release = parseGitHubLatestReleasePayload(payload);
    if (!release) {
      return { status: 'error', message: UPDATE_CHECK_ERROR_MESSAGE };
    }

    const nextDismissedVersion = force ? null : cached.dismissedVersion;
    writeUpdateCache(storage, {
      version: 1,
      checkedAt: nowMs,
      latestRelease: release,
      dismissedVersion: nextDismissedVersion,
    });

    if (isNewerVersion(release.latestVersion, currentVersion)) {
      return {
        status: 'update-available',
        update: release,
        dismissed: force
          ? false
          : nextDismissedVersion === release.latestVersion,
        fromCache: false,
      };
    }

    return {
      status: 'up-to-date',
      latestVersion: release.latestVersion,
      fromCache: false,
    };
  } catch {
    return { status: 'error', message: UPDATE_CHECK_ERROR_MESSAGE };
  } finally {
    clearTimeout(timerId);
  }
}
