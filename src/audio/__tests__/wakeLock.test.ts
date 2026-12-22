import { describe, expect, it } from 'vitest';
import { setNativeKeepScreenOn } from '../internalAudioCapture.ts';
import {
  ScreenWakeLockManager,
  type VisibilityDocumentLike,
  type WakeLockNavigatorLike,
  type WakeLockSentinelLike,
} from '../wakeLock.ts';

class FakeSentinel implements WakeLockSentinelLike {
  released = false;
  releaseCalls = 0;
  private listeners = new Set<() => void>();

  async release(): Promise<void> {
    this.releaseCalls++;
    if (!this.released) {
      this.released = true;
      for (const fn of [...this.listeners]) {
        fn();
      }
    }
  }

  simulateSystemRelease(): void {
    if (!this.released) {
      this.released = true;
      for (const fn of [...this.listeners]) {
        fn();
      }
    }
  }

  addEventListener(type: 'release', listener: () => void): void {
    if (type === 'release') {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type: 'release', listener: () => void): void {
    if (type === 'release') {
      this.listeners.delete(listener);
    }
  }
}

class FakeVisibilityDocument implements VisibilityDocumentLike {
  visibilityState: DocumentVisibilityState = 'visible';
  private listeners = new Set<() => void>();

  addEventListener(type: 'visibilitychange', listener: () => void): void {
    if (type === 'visibilitychange') {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type: 'visibilitychange', listener: () => void): void {
    if (type === 'visibilitychange') {
      this.listeners.delete(listener);
    }
  }

  setVisibility(next: DocumentVisibilityState): void {
    this.visibilityState = next;
    for (const fn of [...this.listeners]) {
      fn();
    }
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

describe('ScreenWakeLockManager & setNativeKeepScreenOn', () => {
  it('returns false without throwing on non-Android environments for setNativeKeepScreenOn', async () => {
    await expect(setNativeKeepScreenOn(true)).resolves.toBe(false);
    await expect(setNativeKeepScreenOn(false)).resolves.toBe(false);
  });

  it('acquires Web + native wake locks, re-acquires on visible return, and cleans up on deactivate & dispose', async () => {
    const sentinels: FakeSentinel[] = [];
    const wakeLockApi: WakeLockNavigatorLike = {
      async request(type: 'screen') {
        expect(type).toBe('screen');
        const s = new FakeSentinel();
        sentinels.push(s);
        return s;
      },
    };
    const fakeDoc = new FakeVisibilityDocument();
    const nativeCalls: boolean[] = [];

    const manager = new ScreenWakeLockManager({
      getWakeLockApi: () => wakeLockApi,
      documentTarget: fakeDoc,
      setNativeKeepScreenOn: async (enabled) => {
        nativeCalls.push(enabled);
        return enabled;
      },
    });

    expect(manager.isActive()).toBe(false);
    expect(manager.hasActiveLock()).toBe(false);
    expect(fakeDoc.listenerCount).toBe(1);

    // Activate wake lock
    const acquired = await manager.setActive(true);
    expect(acquired).toBe(true);
    expect(manager.isActive()).toBe(true);
    expect(manager.hasActiveLock()).toBe(true);
    expect(sentinels).toHaveLength(1);
    expect(nativeCalls).toEqual([true]);

    // Simulate backgrounding: browser auto-releases sentinel, then page becomes visible again
    fakeDoc.setVisibility('hidden');
    sentinels[0].simulateSystemRelease();
    fakeDoc.setVisibility('visible');

    // Allow microtasks from visibilitychange handler to settle
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sentinels).toHaveLength(2);
    expect(sentinels[1].released).toBe(false);
    expect(manager.isActive()).toBe(true);
    expect(manager.hasActiveLock()).toBe(true);

    // Deactivate wake lock
    await manager.setActive(false);
    expect(manager.isActive()).toBe(false);
    expect(manager.hasActiveLock()).toBe(false);
    expect(sentinels[1].released).toBe(true);
    expect(nativeCalls.at(-1)).toBe(false);

    // Visibility changes while inactive must NOT re-request locks
    fakeDoc.setVisibility('hidden');
    fakeDoc.setVisibility('visible');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sentinels).toHaveLength(2);

    // Re-activate then dispose completely
    await manager.setActive(true);
    expect(sentinels).toHaveLength(3);
    manager.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(manager.isActive()).toBe(false);
    expect(manager.hasActiveLock()).toBe(false);
    expect(fakeDoc.listenerCount).toBe(0);
    expect(sentinels[2].released).toBe(true);
    expect(await manager.setActive(true)).toBe(false);
  });

  it('immediately releases a late-resolving sentinel if setActive(false) ran while request was in flight', async () => {
    let resolvePendingRequest!: (sentinel: WakeLockSentinelLike) => void;
    const lateSentinel = new FakeSentinel();

    const wakeLockApi: WakeLockNavigatorLike = {
      request() {
        return new Promise<WakeLockSentinelLike>((resolve) => {
          resolvePendingRequest = resolve;
        });
      },
    };

    const manager = new ScreenWakeLockManager({
      getWakeLockApi: () => wakeLockApi,
      documentTarget: new FakeVisibilityDocument(),
      setNativeKeepScreenOn: async () => false,
    });

    const pOn = manager.setActive(true);
    const pOff = manager.setActive(false);
    resolvePendingRequest(lateSentinel);

    await Promise.all([pOn, pOff]);
    expect(manager.isActive()).toBe(false);
    expect(manager.hasActiveLock()).toBe(false);
    expect(lateSentinel.released).toBe(true);
    expect(lateSentinel.releaseCalls).toBe(1);
  });

  it('preserves native keep-screen-on flag across overlapping setActive(true) and rapid true->false->true interleavings', async () => {
    // 1. Overlapping setActive(true) calls where first Web request resolves AFTER second Web request
    const pendingRequests1: Array<(s: WakeLockSentinelLike) => void> = [];
    const sentinels1: FakeSentinel[] = [];
    const nativeCalls1: boolean[] = [];

    const manager1 = new ScreenWakeLockManager({
      getWakeLockApi: () => ({
        request() {
          return new Promise<WakeLockSentinelLike>((resolve) => {
            pendingRequests1.push(resolve);
          });
        },
      }),
      documentTarget: new FakeVisibilityDocument(),
      setNativeKeepScreenOn: async (enabled) => {
        nativeCalls1.push(enabled);
        return enabled;
      },
    });

    const firstOn = manager1.setActive(true);
    const secondOn = manager1.setActive(true);

    const s1 = new FakeSentinel();
    const s2 = new FakeSentinel();
    sentinels1.push(s1, s2);

    // Resolve newer request first, then older superseded request
    pendingRequests1[1](s2);
    pendingRequests1[0](s1);

    await Promise.all([firstOn, secondOn]);

    expect(nativeCalls1.length).toBeGreaterThan(0);
    expect(nativeCalls1.at(-1)).toBe(true);
    expect(manager1.isActive()).toBe(true);
    expect(manager1.hasActiveLock()).toBe(true);
    expect(s1.released).toBe(true);
    expect(s2.released).toBe(false);

    // 2. Rapid setActive(true) -> setActive(false) -> setActive(true) cross-interleaving
    // (including slow Web sentinel release during setActive(false))
    let releaseGateResolve!: () => void;
    class SlowReleaseSentinel extends FakeSentinel {
      override async release(): Promise<void> {
        await new Promise<void>((resolve) => {
          releaseGateResolve = resolve;
        });
        await super.release();
      }
    }

    const pendingRequests2: Array<(s: WakeLockSentinelLike) => void> = [];
    const nativeCalls2: boolean[] = [];
    const manager2 = new ScreenWakeLockManager({
      getWakeLockApi: () => ({
        request() {
          return new Promise<WakeLockSentinelLike>((resolve) => {
            pendingRequests2.push(resolve);
          });
        },
      }),
      documentTarget: new FakeVisibilityDocument(),
      setNativeKeepScreenOn: async (enabled) => {
        nativeCalls2.push(enabled);
        return enabled;
      },
    });

    // Sub-case A: all three calls issued while initial request is in flight
    const pA1 = manager2.setActive(true);
    const pA2 = manager2.setActive(false);
    const pA3 = manager2.setActive(true);

    const slowFirst = new SlowReleaseSentinel();
    const activeThird = new SlowReleaseSentinel();
    pendingRequests2[1](activeThird);
    pendingRequests2[0](slowFirst);
    await Promise.resolve();
    releaseGateResolve();

    await Promise.all([pA1, pA2, pA3]);
    expect(nativeCalls2.at(-1)).toBe(true);
    expect(manager2.isActive()).toBe(true);
    expect(manager2.hasActiveLock()).toBe(true);
    expect(slowFirst.released).toBe(true);
    expect(activeThird.released).toBe(false);

    // Sub-case B: active sentinel's release() hangs while a new setActive(true) runs
    const pOffWhileSlowRelease = manager2.setActive(false);
    await Promise.resolve();
    const pOnDuringRelease = manager2.setActive(true);
    const freshAfterReopen = new FakeSentinel();
    pendingRequests2[2](freshAfterReopen);
    await pOnDuringRelease;

    // Now let the previous sentinel's slow release() finish
    releaseGateResolve();
    await pOffWhileSlowRelease;

    expect(nativeCalls2.at(-1)).toBe(true);
    expect(manager2.isActive()).toBe(true);
    expect(manager2.hasActiveLock()).toBe(true);
    expect(activeThird.released).toBe(true);
    expect(freshAfterReopen.released).toBe(false);
  });

  it('notifies onChange on acquire, external sentinel release, visibilitychange re-acquisition, deactivate, and dispose', async () => {
    const sentinels: FakeSentinel[] = [];
    const fakeDoc = new FakeVisibilityDocument();
    const notifications: boolean[] = [];

    const manager = new ScreenWakeLockManager({
      getWakeLockApi: () => ({
        async request() {
          const s = new FakeSentinel();
          sentinels.push(s);
          return s;
        },
      }),
      documentTarget: fakeDoc,
      setNativeKeepScreenOn: async () => false,
      onChange: (hasActiveLock) => {
        notifications.push(hasActiveLock);
      },
    });

    // 1. Initial acquire -> true
    expect(await manager.setActive(true)).toBe(true);
    expect(notifications).toEqual([true]);

    // 2. External browser sentinel release (e.g. tab hidden / OS power saver) -> false
    fakeDoc.setVisibility('hidden');
    sentinels[0].simulateSystemRelease();
    expect(manager.hasActiveLock()).toBe(false);
    expect(notifications).toEqual([true, false]);

    // 3. visibilitychange -> 'visible' automatically re-acquires -> true
    fakeDoc.setVisibility('visible');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sentinels).toHaveLength(2);
    expect(manager.hasActiveLock()).toBe(true);
    expect(notifications).toEqual([true, false, true]);

    // 4. Explicit setActive(false) -> false
    await manager.setActive(false);
    expect(notifications).toEqual([true, false, true, false]);

    // 5. Re-acquire -> true, then dispose() -> notifies false once and never fires again
    await manager.setActive(true);
    expect(notifications).toEqual([true, false, true, false, true]);

    manager.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notifications).toEqual([true, false, true, false, true, false]);

    await manager.setActive(true);
    fakeDoc.setVisibility('hidden');
    fakeDoc.setVisibility('visible');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notifications).toEqual([true, false, true, false, true, false]);
  });
});
