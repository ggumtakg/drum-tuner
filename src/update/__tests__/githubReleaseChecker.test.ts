import { describe, expect, it } from 'vitest';
import {
  AUTO_CHECK_TTL_MS,
  CURRENT_APP_VERSION,
  GITHUB_LATEST_RELEASE_API_URL,
  GITHUB_RELEASES_PAGE_URL,
  UPDATE_CACHE_STORAGE_KEY,
  checkLatestGitHubRelease,
  compareSemver,
  dismissUpdateVersion,
  isNewerVersion,
  isTrustedGitHubReleaseUrl,
  parseGitHubLatestReleasePayload,
  parseSemver,
  type StorageLike,
} from '../githubReleaseChecker.ts';

function createMemoryStorage(initial?: Record<string, string>): StorageLike & {
  dump: () => Record<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('C11 GitHub release update checker & boundary validation', () => {
  it('parses and compares stable semver tags numerically while rejecting prereleases', () => {
    expect(CURRENT_APP_VERSION).toBe('2.1.0');
    expect(UPDATE_CACHE_STORAGE_KEY).toBe('drum_tuner_update_check_v1');
    expect(UPDATE_CACHE_STORAGE_KEY).not.toBe('drum_tuner_v1');

    expect(parseSemver('v2.1.0')).toEqual({ major: 2, minor: 1, patch: 0 });
    expect(parseSemver('  V2.10.3+build.7 ')).toEqual({
      major: 2,
      minor: 10,
      patch: 3,
    });
    expect(parseSemver('v2.1.0-beta.1')).toBeNull();
    expect(parseSemver('2.1.0-rc.1')).toBeNull();
    expect(parseSemver('2.1')).toBeNull();
    expect(parseSemver('latest')).toBeNull();

    expect(compareSemver('v2.10.0', 'v2.2.0')).toBe(1);
    expect(compareSemver('2.0.0', 'v2.0.0')).toBe(0);
    expect(compareSemver('1.9.9', '2.0.0')).toBe(-1);
    expect(compareSemver('2.1.0-beta.1', '2.0.0')).toBeNull();

    expect(isNewerVersion('v2.10.0', '2.2.0')).toBe(true);
    expect(isNewerVersion('v2.0.0', '2.0.0')).toBe(false);
    expect(isNewerVersion('v2.1.0-beta.1', '2.0.0')).toBe(false);
  });

  it('validates trusted GitHub release and asset URLs and blocks arbitrary origins/schemes', () => {
    expect(
      isTrustedGitHubReleaseUrl(
        'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.1.0',
      ),
    ).toBe(true);
    expect(
      isTrustedGitHubReleaseUrl(
        'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner.apk',
      ),
    ).toBe(true);
    expect(
      isTrustedGitHubReleaseUrl(
        'https://objects.githubusercontent.com/github-production-release-asset/drum-tuner.apk',
      ),
    ).toBe(true);
    expect(
      isTrustedGitHubReleaseUrl(
        'https://release-assets.githubusercontent.com/github-production-release-asset/drum-tuner.apk',
      ),
    ).toBe(true);

    expect(
      isTrustedGitHubReleaseUrl(
        'https://github.com/other-owner/drum-tuner/releases/tag/v9.9.9',
      ),
    ).toBe(false);
    expect(
      isTrustedGitHubReleaseUrl(
        'http://github.com/ggumtakg/drum-tuner/releases/tag/v2.1.0',
      ),
    ).toBe(false);
    expect(
      isTrustedGitHubReleaseUrl('https://evil.example.com/drum-tuner.apk'),
    ).toBe(false);
    expect(isTrustedGitHubReleaseUrl('javascript:alert(1)')).toBe(false);
    expect(
      isTrustedGitHubReleaseUrl(
        'https://attacker@github.com/ggumtakg/drum-tuner/releases/latest',
      ),
    ).toBe(false);
    expect(isTrustedGitHubReleaseUrl(null)).toBe(false);
  });

  it('filters draft/prerelease payloads and prioritizes trusted drum-tuner.apk & drum-tuner-ios-unsigned.ipa assets simultaneously', () => {
    expect(
      parseGitHubLatestReleasePayload({
        tag_name: 'v2.1.0',
        draft: true,
        prerelease: false,
      }),
    ).toBeNull();

    expect(
      parseGitHubLatestReleasePayload({
        tag_name: 'v2.1.0',
        draft: false,
        prerelease: true,
      }),
    ).toBeNull();

    const parsed = parseGitHubLatestReleasePayload({
      tag_name: 'v2.1.0',
      name: 'v2.1.0 정식 릴리즈',
      draft: false,
      prerelease: false,
      html_url: 'https://evil.example.com/phishing',
      published_at: '2026-12-22T00:00:00Z',
      assets: [
        {
          name: 'untrusted.apk',
          browser_download_url: 'https://evil.example.com/untrusted.apk',
        },
        {
          name: 'untrusted.ipa',
          browser_download_url: 'https://evil.example.com/drum-tuner-ios-unsigned.ipa',
        },
        {
          name: 'other-build.APK',
          browser_download_url:
            'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/other-build.APK',
        },
        {
          name: 'drum-tuner.apk',
          browser_download_url:
            'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner.apk',
        },
        {
          name: 'other-ios.IPA',
          browser_download_url:
            'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/other-ios.IPA',
        },
        {
          name: 'drum-tuner-ios-unsigned.ipa',
          browser_download_url:
            'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner-ios-unsigned.ipa',
        },
      ],
    });

    expect(parsed).toEqual({
      latestVersion: '2.1.0',
      tagName: 'v2.1.0',
      releaseName: 'v2.1.0 정식 릴리즈',
      htmlUrl: GITHUB_RELEASES_PAGE_URL,
      apkDownloadUrl:
        'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner.apk',
      ipaDownloadUrl:
        'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner-ios-unsigned.ipa',
      publishedAt: '2026-12-22T00:00:00Z',
    });

    const fallbackIpaOnly = parseGitHubLatestReleasePayload({
      tag_name: 'v2.2.0',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.2.0',
      assets: [
        {
          name: 'custom-ios-build.ipa',
          browser_download_url:
            'https://github.com/ggumtakg/drum-tuner/releases/download/v2.2.0/custom-ios-build.ipa',
        },
      ],
    });
    expect(fallbackIpaOnly?.apkDownloadUrl).toBeNull();
    expect(fallbackIpaOnly?.ipaDownloadUrl).toBe(
      'https://github.com/ggumtakg/drum-tuner/releases/download/v2.2.0/custom-ios-build.ipa',
    );
  });

  it('detects new release, serves 6-hour cache without refetching, and resolves up-to-date after app upgrade', async () => {
    const storage = createMemoryStorage({
      drum_tuner_v1: '{"schema":"protected"}',
    });
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return createJsonResponse({
        tag_name: 'v2.1.0',
        name: 'v2.1.0',
        draft: false,
        prerelease: false,
        html_url:
          'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.1.0',
        published_at: '2026-12-22T01:00:00Z',
        assets: [
          {
            name: 'drum-tuner.apk',
            browser_download_url:
              'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner.apk',
          },
        ],
      });
    };

    const t0 = 1_700_000_000_000;
    const first = await checkLatestGitHubRelease({
      currentVersion: '2.0.0',
      nowMs: t0,
      isOnline: true,
      fetchImpl,
      storage,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GITHUB_LATEST_RELEASE_API_URL);
    expect(calls[0].init?.headers).toEqual({
      Accept: 'application/vnd.github+json',
    });
    expect(first).toEqual({
      status: 'update-available',
      update: {
        latestVersion: '2.1.0',
        tagName: 'v2.1.0',
        releaseName: 'v2.1.0',
        htmlUrl: 'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.1.0',
        apkDownloadUrl:
          'https://github.com/ggumtakg/drum-tuner/releases/download/v2.1.0/drum-tuner.apk',
        ipaDownloadUrl: null,
        publishedAt: '2026-12-22T01:00:00Z',
      },
      dismissed: false,
      fromCache: false,
    });

    // Within 6h TTL: served from cache without calling fetch again
    const cachedHit = await checkLatestGitHubRelease({
      currentVersion: '2.0.0',
      nowMs: t0 + AUTO_CHECK_TTL_MS - 1,
      isOnline: true,
      fetchImpl,
      storage,
    });
    expect(calls).toHaveLength(1);
    expect(cachedHit.status).toBe('update-available');
    if (cachedHit.status === 'update-available') {
      expect(cachedHit.fromCache).toBe(true);
    }

    // After user upgrades app to 2.1.0: cached 2.1.0 immediately resolves to up-to-date!
    const upgraded = await checkLatestGitHubRelease({
      currentVersion: '2.1.0',
      nowMs: t0 + 60_000,
      isOnline: true,
      fetchImpl,
      storage,
    });
    expect(calls).toHaveLength(1);
    expect(upgraded).toEqual({
      status: 'up-to-date',
      latestVersion: '2.1.0',
      fromCache: true,
    });

    // User backup storage key remains completely untouched
    expect(storage.dump().drum_tuner_v1).toBe('{"schema":"protected"}');
  });

  it('persists dismissedVersion for auto checks and restores dismissed: false on manual force check', async () => {
    const storage = createMemoryStorage();
    let fetchCount = 0;

    const fetchImpl: typeof fetch = async () => {
      fetchCount++;
      return createJsonResponse({
        tag_name: 'v2.2.0',
        draft: false,
        prerelease: false,
        html_url:
          'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.2.0',
        assets: [],
      });
    };

    const t0 = 1_700_100_000_000;
    await checkLatestGitHubRelease({
      currentVersion: '2.0.0',
      nowMs: t0,
      isOnline: true,
      fetchImpl,
      storage,
    });
    expect(fetchCount).toBe(1);

    dismissUpdateVersion('v2.2.0', storage);

    const autoCached = await checkLatestGitHubRelease({
      currentVersion: '2.0.0',
      nowMs: t0 + 10_000,
      isOnline: true,
      fetchImpl,
      storage,
    });
    expect(fetchCount).toBe(1);
    expect(autoCached.status).toBe('update-available');
    if (autoCached.status === 'update-available') {
      expect(autoCached.dismissed).toBe(true);
    }

    // Manual check (force: true) bypasses TTL, clears dismissedVersion, and returns dismissed: false
    const manualRes = await checkLatestGitHubRelease({
      force: true,
      currentVersion: '2.0.0',
      nowMs: t0 + 20_000,
      isOnline: true,
      fetchImpl,
      storage,
    });
    expect(fetchCount).toBe(2);
    expect(manualRes.status).toBe('update-available');
    if (manualRes.status === 'update-available') {
      expect(manualRes.dismissed).toBe(false);
      expect(manualRes.fromCache).toBe(false);
    }

    // Subsequent auto check also sees cleared dismissedVersion
    const afterManualCached = await checkLatestGitHubRelease({
      currentVersion: '2.0.0',
      nowMs: t0 + 30_000,
      isOnline: true,
      fetchImpl,
      storage,
    });
    expect(afterManualCached.status).toBe('update-available');
    if (afterManualCached.status === 'update-available') {
      expect(afterManualCached.dismissed).toBe(false);
    }
  });

  it('handles offline, 404 (no published release), HTTP errors, and timeouts safely without throwing', async () => {
    const storage = createMemoryStorage();

    const offlineRes = await checkLatestGitHubRelease({
      force: true,
      currentVersion: '2.0.0',
      isOnline: false,
      fetchImpl: async () => {
        throw new Error('must not be called while offline');
      },
      storage,
    });
    expect(offlineRes).toEqual({ status: 'offline' });

    let notFoundFetchCalls = 0;
    const t404 = 1_700_200_000_000;
    const notFoundRes = await checkLatestGitHubRelease({
      force: true,
      currentVersion: '2.0.1',
      nowMs: t404,
      isOnline: true,
      fetchImpl: async () => {
        notFoundFetchCalls++;
        return new Response('Not Found', { status: 404 });
      },
      storage,
    });
    expect(notFoundFetchCalls).toBe(1);
    expect(notFoundRes).toEqual({
      status: 'up-to-date',
      latestVersion: '2.0.1',
      fromCache: false,
    });

    // Subsequent auto check within 6h TTL reuses the cached 404 checkedAt without hitting GitHub again
    const cachedNotFoundRes = await checkLatestGitHubRelease({
      currentVersion: '2.0.1',
      nowMs: t404 + 60_000,
      isOnline: true,
      fetchImpl: async () => {
        notFoundFetchCalls++;
        return new Response('Not Found', { status: 404 });
      },
      storage,
    });
    expect(notFoundFetchCalls).toBe(1);
    expect(cachedNotFoundRes).toEqual({
      status: 'up-to-date',
      latestVersion: '2.0.1',
      fromCache: true,
    });

    const serverErrRes = await checkLatestGitHubRelease({
      force: true,
      currentVersion: '2.0.0',
      isOnline: true,
      fetchImpl: async () => new Response('Rate limit', { status: 403 }),
      storage,
    });
    expect(serverErrRes.status).toBe('error');

    const timeoutRes = await checkLatestGitHubRelease({
      force: true,
      currentVersion: '2.0.0',
      timeoutMs: 15,
      isOnline: true,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
      storage,
    });
    expect(timeoutRes).toEqual({
      status: 'error',
      message: '업데이트 정보를 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.',
    });
  });

  it('normalizes legacy cached releases missing ipaDownloadUrl and sanitizes untrusted cached IPA URLs', async () => {
    const t0 = 1_700_300_000_000;
    const legacyStorage = createMemoryStorage({
      [UPDATE_CACHE_STORAGE_KEY]: JSON.stringify({
        version: 1,
        checkedAt: t0,
        latestRelease: {
          latestVersion: '2.2.0',
          tagName: 'v2.2.0',
          releaseName: 'v2.2.0',
          htmlUrl: 'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.2.0',
          apkDownloadUrl:
            'https://github.com/ggumtakg/drum-tuner/releases/download/v2.2.0/drum-tuner.apk',
          // ipaDownloadUrl intentionally omitted to simulate v2.0.x localStorage cache
          publishedAt: '2026-12-25T00:00:00Z',
        },
        dismissedVersion: null,
      }),
    });

    const legacyRes = await checkLatestGitHubRelease({
      currentVersion: '2.1.0',
      nowMs: t0 + 1000,
      isOnline: true,
      fetchImpl: async () => {
        throw new Error('should serve from valid TTL cache');
      },
      storage: legacyStorage,
    });

    expect(legacyRes).toEqual({
      status: 'update-available',
      update: {
        latestVersion: '2.2.0',
        tagName: 'v2.2.0',
        releaseName: 'v2.2.0',
        htmlUrl: 'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.2.0',
        apkDownloadUrl:
          'https://github.com/ggumtakg/drum-tuner/releases/download/v2.2.0/drum-tuner.apk',
        ipaDownloadUrl: null,
        publishedAt: '2026-12-25T00:00:00Z',
      },
      dismissed: false,
      fromCache: true,
    });

    const untrustedIpaStorage = createMemoryStorage({
      [UPDATE_CACHE_STORAGE_KEY]: JSON.stringify({
        version: 1,
        checkedAt: t0,
        latestRelease: {
          latestVersion: '2.2.0',
          tagName: 'v2.2.0',
          releaseName: 'v2.2.0',
          htmlUrl: 'https://github.com/ggumtakg/drum-tuner/releases/tag/v2.2.0',
          apkDownloadUrl: null,
          ipaDownloadUrl: 'https://evil.example.com/malicious.ipa',
          publishedAt: null,
        },
        dismissedVersion: null,
      }),
    });

    const sanitizedRes = await checkLatestGitHubRelease({
      currentVersion: '2.1.0',
      nowMs: t0 + 1000,
      storage: untrustedIpaStorage,
    });
    expect(sanitizedRes.status).toBe('update-available');
    if (sanitizedRes.status === 'update-available') {
      expect(sanitizedRes.update.ipaDownloadUrl).toBeNull();
    }
  });
});
