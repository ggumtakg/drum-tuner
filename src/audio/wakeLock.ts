import { setNativeKeepScreenOn } from './internalAudioCapture.ts';

export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
  removeEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockNavigatorLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface VisibilityDocumentLike {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface ScreenWakeLockManagerOptions {
  getWakeLockApi?: () => WakeLockNavigatorLike | null | undefined;
  documentTarget?: VisibilityDocumentLike | null;
  setNativeKeepScreenOn?: (enabled: boolean) => Promise<boolean>;
  onChange?: (hasActiveLock: boolean) => void;
}

function getDefaultWakeLockApi(): WakeLockNavigatorLike | null {
  if (typeof navigator === 'undefined') {
    return null;
  }
  const nav = navigator as Navigator & { wakeLock?: WakeLockNavigatorLike };
  return nav.wakeLock ?? null;
}

function getDefaultDocumentTarget(): VisibilityDocumentLike | null {
  if (typeof document === 'undefined') {
    return null;
  }
  return document;
}

/**
 * Synchronizes W3C Web Screen Wake Lock (`navigator.wakeLock.request('screen')`)
 * and Android native `FLAG_KEEP_SCREEN_ON`, automatically re-acquiring on tab/app
 * `visibilitychange -> 'visible'` while active.
 */
export class ScreenWakeLockManager {
  private readonly getWakeLockApi: () => WakeLockNavigatorLike | null | undefined;
  private readonly documentTarget: VisibilityDocumentLike | null;
  private readonly setNativeKeepScreenOnFn: (enabled: boolean) => Promise<boolean>;
  private readonly onChange?: (hasActiveLock: boolean) => void;

  private desiredActive = false;
  private disposed = false;
  private disposedNotified = false;
  private lastNotifiedLock = false;
  private operationToken = 0;

  private sentinel: WakeLockSentinelLike | null = null;
  private sentinelReleaseHandler: (() => void) | null = null;
  private nativeKeepOnActive = false;
  private nativeSyncChain: Promise<boolean> = Promise.resolve(false);

  private readonly handleVisibilityChange: () => void;

  constructor(options: ScreenWakeLockManagerOptions = {}) {
    this.getWakeLockApi = options.getWakeLockApi ?? getDefaultWakeLockApi;
    this.documentTarget =
      options.documentTarget !== undefined
        ? options.documentTarget
        : getDefaultDocumentTarget();
    this.setNativeKeepScreenOnFn = options.setNativeKeepScreenOn ?? setNativeKeepScreenOn;
    this.onChange = options.onChange;

    this.handleVisibilityChange = () => {
      if (this.disposed || !this.desiredActive) {
        return;
      }
      if (this.documentTarget && this.documentTarget.visibilityState === 'visible') {
        void this.acquireLocks(++this.operationToken);
      }
    };

    this.documentTarget?.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  isActive(): boolean {
    return !this.disposed && this.desiredActive;
  }

  hasActiveLock(): boolean {
    const hasWebSentinel = this.sentinel !== null && this.sentinel.released !== true;
    return !this.disposed && (hasWebSentinel || this.nativeKeepOnActive);
  }

  async setActive(active: boolean): Promise<boolean> {
    if (this.disposed) {
      return false;
    }

    const nextActive = Boolean(active);
    this.desiredActive = nextActive;
    const token = ++this.operationToken;

    if (nextActive) {
      return this.acquireLocks(token);
    }

    await this.releaseLocks();
    return false;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.desiredActive = false;
    this.operationToken++;

    this.documentTarget?.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.emitChange();
    void this.releaseLocks();
  }

  private emitChange(): void {
    if (!this.onChange) {
      return;
    }
    if (this.disposed) {
      if (!this.disposedNotified) {
        this.disposedNotified = true;
        if (this.lastNotifiedLock !== false) {
          this.lastNotifiedLock = false;
          this.onChange(false);
        }
      }
      return;
    }
    const current = this.hasActiveLock();
    if (current !== this.lastNotifiedLock) {
      this.lastNotifiedLock = current;
      this.onChange(current);
    }
  }

  private enqueueNativeKeepScreenOn(enabled: boolean): Promise<boolean> {
    const task = this.nativeSyncChain.then(async () => {
      const currentDesired = !this.disposed && this.desiredActive;
      if (enabled !== currentDesired) {
        return currentDesired ? this.nativeKeepOnActive : false;
      }

      const applied = await this.setNativeKeepScreenOnFn(enabled).catch(() => false);
      if (!this.disposed && this.desiredActive) {
        if (enabled) {
          this.nativeKeepOnActive = applied;
        }
      } else {
        this.nativeKeepOnActive = false;
      }
      return applied;
    });

    this.nativeSyncChain = task.catch(() => false);
    return task;
  }

  private async acquireLocks(token: number): Promise<boolean> {
    if (this.disposed || !this.desiredActive) {
      return false;
    }

    const nativePromise = this.enqueueNativeKeepScreenOn(true);

    let webAcquired = this.sentinel !== null && this.sentinel.released !== true;
    if (!webAcquired) {
      const wakeLockApi = this.getWakeLockApi();
      const canRequestWebLock =
        wakeLockApi != null &&
        typeof wakeLockApi.request === 'function' &&
        (!this.documentTarget || this.documentTarget.visibilityState === 'visible');

      if (canRequestWebLock) {
        try {
          const acquired = await wakeLockApi.request('screen');
          if (this.disposed || !this.desiredActive || token !== this.operationToken) {
            await acquired.release().catch(() => undefined);
          } else {
            this.detachSentinelListener();
            this.sentinel = acquired;
            const onRelease = () => {
              if (this.sentinel === acquired) {
                this.detachSentinelListener();
                this.sentinel = null;
                this.emitChange();
              }
            };
            this.sentinelReleaseHandler = onRelease;
            acquired.addEventListener?.('release', onRelease);
            webAcquired = true;
          }
        } catch {
          webAcquired = false;
        }
      }
    }

    const nativeAcquired = await nativePromise;
    if (this.disposed || !this.desiredActive) {
      this.emitChange();
      return false;
    }
    if (token !== this.operationToken) {
      this.emitChange();
      return this.hasActiveLock();
    }

    this.nativeKeepOnActive = nativeAcquired;
    this.emitChange();
    return webAcquired || nativeAcquired;
  }

  private detachSentinelListener(): void {
    if (this.sentinel && this.sentinelReleaseHandler) {
      try {
        this.sentinel.removeEventListener?.('release', this.sentinelReleaseHandler);
      } catch {
        // Ignore listener removal failure
      }
    }
    this.sentinelReleaseHandler = null;
  }

  private async releaseLocks(): Promise<void> {
    const currentSentinel = this.sentinel;
    this.detachSentinelListener();
    this.sentinel = null;
    this.nativeKeepOnActive = false;

    const releaseWebPromise = currentSentinel
      ? currentSentinel.release().catch(() => undefined)
      : Promise.resolve();
    const releaseNativePromise = this.enqueueNativeKeepScreenOn(false);

    await Promise.all([releaseWebPromise, releaseNativePromise]);
    this.emitChange();
  }
}
