import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

export const UPDATE_POLL_INTERVAL_MS = 60_000;
export const UPDATE_REQUEST_TIMEOUT_MS = 8_000;
export const VERSION_MANIFEST_URL = '/version.json';

export interface AppUpdateOptions {
  currentBuild?: string;
  intervalMs?: number;
  timeoutMs?: number;
  url?: string;
  fetchImpl?: typeof fetch;
  reload?: () => void;
}

/** Extract a non-empty build id from a parsed /version.json payload, or null if malformed. */
export function parseVersionManifest(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const raw = (data as Record<string, unknown>).build;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Fetch the deployed build id, bypassing HTTP caches and swallowing offline/SPA fallback errors. */
export async function fetchLatestBuild(
  url: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    const separator = url.includes('?') ? '&' : '?';
    const init: RequestInit = signal ? { cache: 'no-store', signal } : { cache: 'no-store' };
    const response = await fetchImpl(`${url}${separator}t=${Date.now()}`, init);
    if (!response.ok) return null;
    return parseVersionManifest(await response.json());
  } catch {
    return null;
  }
}

/**
 * Watch for a newly deployed build while the tab is visible and when a stale
 * Vite chunk fails to preload. No-op when `currentBuild` is empty (local dev).
 */
export function useAppUpdate(options: AppUpdateOptions = {}) {
  const defaultBuild = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : '';
  const currentBuild = options.currentBuild ?? defaultBuild;
  const intervalMs = options.intervalMs ?? UPDATE_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? UPDATE_REQUEST_TIMEOUT_MS;
  const url = options.url ?? VERSION_MANIFEST_URL;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const reload = options.reload ?? (() => window.location.reload());

  const updateAvailable = ref(false);
  const dismissed = ref(false);
  const visible = computed(() => updateAvailable.value && !dismissed.value);

  function dismiss(): void {
    dismissed.value = true;
  }

  function refresh(): void {
    reload();
  }

  if (currentBuild) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let active = false;
    let stopped = false;

    const schedule = (): void => {
      clearTimeout(timer);
      if (!active || stopped || document.hidden) return;
      timer = setTimeout(() => void checkNow(), intervalMs);
    };

    const checkNow = async (): Promise<void> => {
      controller?.abort();
      const current = new AbortController();
      controller = current;
      clearTimeout(timer);
      const timeout = setTimeout(() => current.abort(), timeoutMs);
      let latest: string | null = null;
      try {
        latest = await fetchLatestBuild(url, fetchImpl, current.signal);
      } finally {
        clearTimeout(timeout);
      }
      if (controller !== current) return;
      if (latest && latest !== currentBuild) {
        updateAvailable.value = true;
        stopped = true;
        return;
      }
      schedule();
    };

    const onVisibilityChange = (): void => {
      if (!active || stopped) return;
      if (document.hidden) {
        clearTimeout(timer);
        controller?.abort();
      } else {
        void checkNow();
      }
    };

    const onPreloadError = (event: Event): void => {
      event.preventDefault();
      updateAvailable.value = true;
      dismissed.value = false;
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };

    onMounted(() => {
      active = true;
      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('vite:preloadError', onPreloadError);
      void checkNow();
    });

    onBeforeUnmount(() => {
      active = false;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('vite:preloadError', onPreloadError);
    });
  }

  return { updateAvailable, visible, refresh, dismiss };
}
