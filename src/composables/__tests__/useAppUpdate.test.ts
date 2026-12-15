// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent } from 'vue';
import {
  fetchLatestBuild,
  parseVersionManifest,
  useAppUpdate,
  type AppUpdateOptions,
} from '@/composables/useAppUpdate';

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mountComposable(options: AppUpdateOptions) {
  let state!: ReturnType<typeof useAppUpdate>;
  const app = createApp(
    defineComponent({
      setup() {
        state = useAppUpdate(options);
        return () => null;
      },
    })
  );
  app.mount(document.createElement('div'));
  return { state, unmount: () => app.unmount() };
}

describe('parseVersionManifest', () => {
  it('returns the trimmed build id for valid manifests', () => {
    expect(parseVersionManifest({ build: 'abc1234-0.49.0' })).toBe('abc1234-0.49.0');
    expect(parseVersionManifest({ build: '  abc1234  ' })).toBe('abc1234');
  });

  it('returns null for missing, empty, or non-object payloads', () => {
    expect(parseVersionManifest(null)).toBeNull();
    expect(parseVersionManifest('<!doctype html>')).toBeNull();
    expect(parseVersionManifest({})).toBeNull();
    expect(parseVersionManifest({ build: '   ' })).toBeNull();
    expect(parseVersionManifest({ build: 42 })).toBeNull();
  });
});

describe('fetchLatestBuild', () => {
  it('fetches with cache no-store and parses the build id', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ build: 'build-2' }));
    const result = await fetchLatestBuild('/version.json', fetchImpl);
    expect(result).toBe('build-2');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toMatch(/^\/version\.json\?t=\d+$/);
    expect(init?.cache).toBe('no-store');
  });

  it('returns null on non-ok status, SPA HTML fallback, or network error', async () => {
    const notFound = vi.fn<typeof fetch>(async () => new Response('not found', { status: 404 }));
    expect(await fetchLatestBuild('/version.json', notFound)).toBeNull();

    const htmlFallback = vi.fn<typeof fetch>(async () => new Response('<!doctype html>', { status: 200 }));
    expect(await fetchLatestBuild('/version.json', htmlFallback)).toBeNull();

    const offline = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await fetchLatestBuild('/version.json', offline)).toBeNull();
  });
});

describe('useAppUpdate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setHidden(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not poll when currentBuild is empty (local dev)', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ build: 'build-2' }));
    const { state, unmount } = mountComposable({ currentBuild: '', intervalMs: 1000, fetchImpl });
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(state.visible.value).toBe(false);
    unmount();
  });

  it('detects a new build, shows the banner, and stops polling', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ build: 'build-1' }))
      .mockResolvedValueOnce(jsonResponse({ build: 'build-2' }));
    const { state, unmount } = mountComposable({ currentBuild: 'build-1', intervalMs: 1000, fetchImpl });

    await vi.advanceTimersByTimeAsync(0);
    expect(state.updateAvailable.value).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(state.updateAvailable.value).toBe(true);
    expect(state.visible.value).toBe(true);

    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('pauses polling while hidden and checks immediately when visible again', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ build: 'build-1' }))
      .mockResolvedValueOnce(jsonResponse({ build: 'build-2' }));
    const { state, unmount } = mountComposable({ currentBuild: 'build-1', intervalMs: 1000, fetchImpl });

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    setHidden(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(state.visible.value).toBe(true);
    unmount();
  });

  it('hides when dismissed and reloads on refresh', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ build: 'build-2' }));
    const reload = vi.fn<() => void>();
    const { state, unmount } = mountComposable({ currentBuild: 'build-1', intervalMs: 1000, fetchImpl, reload });

    await vi.advanceTimersByTimeAsync(0);
    expect(state.visible.value).toBe(true);

    state.dismiss();
    expect(state.visible.value).toBe(false);
    expect(state.updateAvailable.value).toBe(true);

    state.refresh();
    expect(reload).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('re-surfaces on vite:preloadError even after dismiss and cleans up on unmount', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ build: 'build-2' }));
    const { state, unmount } = mountComposable({ currentBuild: 'build-1', intervalMs: 1000, fetchImpl });

    await vi.advanceTimersByTimeAsync(0);
    state.dismiss();
    expect(state.visible.value).toBe(false);

    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(state.visible.value).toBe(true);

    state.dismiss();
    unmount();
    const afterUnmount = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(afterUnmount);
    expect(afterUnmount.defaultPrevented).toBe(false);
  });
});
