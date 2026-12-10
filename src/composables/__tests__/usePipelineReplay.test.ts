import { describe, it, expect, vi } from 'vitest';
import { usePipelineReplay, LOOKAHEAD_SECONDS } from '@/composables/usePipelineReplay';
import { REPLAY_LOOKBACK_S } from '@coenhallie/match-tracker';
import type { RangeFetcher } from '@/lib/pipelineData/jsonlIndex';
import {
  bandedFile,
  recordAtTime,
  fetcherFor,
} from '@/lib/pipelineData/__tests__/taperedFixture';

const RECORD_BYTES = 400;

function fakeFile(count: number, startFrame = 457, t0 = 1000, dt = 0.04) {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const body: Record<string, unknown> = {
      match_id: 1,
      teams: [{ team_id: 0, players: [], actions: [] }],
      balls: [],
      state: { actions: [] },
      frame_data: [
        {
          frame_count: startFrame + i,
          frame_uuid: [{ timestamp: Number((t0 + i * dt).toFixed(4)), uuid: 'x' }],
        },
      ],
      pad: '',
    };
    body.pad = 'p'.repeat(Math.max(0, RECORD_BYTES - JSON.stringify(body).length));
    lines.push(JSON.stringify(body));
  }
  return lines.join('\n');
}

function counting(text: string) {
  const calls: Array<[number, number]> = [];
  const fetcher: RangeFetcher = {
    async head() {
      return { size: text.length, acceptsRanges: true };
    },
    async range(start, end) {
      calls.push([start, end]);
      return text.slice(start, end + 1);
    },
  };
  return { fetcher, calls };
}

/** A hand-driven rAF: nothing runs until the test calls tick(). */
function manualClock() {
  let queued: ((ms: number) => void) | null = null;
  return {
    raf: (cb: (ms: number) => void) => {
      queued = cb;
      return 1;
    },
    caf: () => {
      queued = null;
    },
    tick(ms: number) {
      const cb = queued;
      queued = null;
      cb?.(ms);
    },
    get pending() {
      return queued !== null;
    },
  };
}

/**
 * A fetcher whose reads can be held in flight, the way a real network holds
 * them. A fetcher that answers within the same microtask hides every bug that
 * only exists while a read is still on its way.
 */
function gated(text: string) {
  const calls: Array<{ start: number; end: number; signal: AbortSignal | undefined }> = [];
  let holding = false;
  const waiting: Array<() => void> = [];
  const fetcher: RangeFetcher = {
    async head() {
      return { size: text.length, acceptsRanges: true };
    },
    async range(start, end, signal) {
      calls.push({ start, end, signal });
      if (holding) await new Promise<void>((resolve) => waiting.push(resolve));
      return text.slice(start, end + 1);
    },
  };
  return {
    fetcher,
    calls,
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      waiting.splice(0).forEach((resolve) => resolve());
    },
  };
}

/**
 * The frame fakeFile shows at a replay time: the last record whose stored
 * (4 dp) timestamp is at or before it. Computed the way the replay compares,
 * so a time a float's width either side of a record boundary still agrees.
 */
function frameAt(time: number, startFrame = 457, t0 = 1000, dt = 0.04): number {
  const target = t0 + time;
  const stamp = (i: number) => Number((t0 + i * dt).toFixed(4));
  let i = Math.max(0, Math.floor(time / dt));
  while (stamp(i + 1) <= target) i++;
  while (i > 0 && stamp(i) > target) i--;
  return startFrame + i;
}

describe('usePipelineReplay', () => {
  it('reports empty when no fetcher is available', async () => {
    const r = usePipelineReplay({ openFetcher: async () => null });
    await r.load();
    expect(r.state.value).toBe('empty');
  });

  it('reports error when opening the fetcher throws', async () => {
    const r = usePipelineReplay({
      openFetcher: async () => {
        throw new Error('boom');
      },
    });
    await r.load();
    expect(r.state.value).toBe('error');
    expect(r.error.value).toContain('boom');
  });

  it('exposes duration, total frames and fps after loading', async () => {
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    expect(r.state.value).toBe('ready');
    expect(r.duration.value).toBeCloseTo(499 * 0.04, 2);
    expect(r.totalFrames.value).toBe(500);
    expect(r.fps.value).toBe(25);
  });

  it('starts at the first record', async () => {
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    expect(r.currentTime.value).toBe(0);
    expect(r.currentFrame.value).toBe(457);
    expect(r.record.value).toMatchObject({ frameCount: 457, t: 1000 });
    expect(r.record.value?.frame).toBeTruthy();
  });

  // The index already knows exactly where the first record is, so finding it
  // must not spend a round of probes spread across the whole file.
  it('reads only the first frame and its window after building the index', async () => {
    const { fetcher, calls } = counting(fakeFile(4000));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    // Head, tail and eight probes for the index; then one probe and one window.
    expect(calls.length).toBe(12);
  });

  // A server without range support can only hand over the whole object, so
  // the replay has to read it once and serve every frame from that. Larger
  // than one window on purpose: that is where a windowed read would be
  // narrower than the object and the fetcher would refuse it.
  it('plays a file served without range support from one whole read', async () => {
    const text = fakeFile(2000);
    const fetcher: RangeFetcher = {
      async head() {
        return { size: text.length, acceptsRanges: false };
      },
      async range(start, end) {
        if (start !== 0 || end !== text.length - 1) {
          throw new Error('only a whole-object read is valid');
        }
        return text;
      },
    };
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    expect(r.state.value).toBe('ready');
    expect(r.currentFrame.value).toBe(457);

    await r.seek(70);
    expect(r.state.value).toBe('ready');
    expect(r.currentFrame.value).toBe(frameAt(70));
  });

  it('seeks to the record bracketing the requested time', async () => {
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    await r.seek(4);
    expect(r.currentFrame.value).toBe(457 + 100);
    expect(r.currentTime.value).toBeCloseTo(4, 2);
  });

  // Also the regression test for centring the seek's probe on its estimate.
  // index.last.offset is the file size, so estimateOffset at the very end
  // returns a byte past the last record; a read starting there is empty and
  // currentFrame never reaches the final frame.
  it('clamps a seek past the end and still finds the last record', async () => {
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    await r.seek(9999);
    expect(r.currentFrame.value).toBe(457 + 499);
  });

  it('clamps a negative seek to zero', async () => {
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    await r.seek(-5);
    expect(r.currentTime.value).toBe(0);
  });

  it('advances the clock while playing and stops on pause', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();

    r.play();
    expect(r.isPlaying.value).toBe(true);
    clock.tick(0);
    clock.tick(1000);
    expect(r.currentTime.value).toBeCloseTo(1, 1);

    r.pause();
    expect(r.isPlaying.value).toBe(false);
    expect(clock.pending).toBe(false);
  });

  it('pauses itself at the end of the data', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(50));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    r.play();
    clock.tick(0);
    clock.tick(60_000);
    expect(r.isPlaying.value).toBe(false);
    expect(r.currentTime.value).toBeCloseTo(r.duration.value, 2);
  });

  it('replays from the start when play is pressed at the end', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(50));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    r.play();
    clock.tick(0);
    clock.tick(60_000);
    expect(r.isPlaying.value).toBe(false);

    r.play();
    expect(r.currentTime.value).toBe(0);
    clock.tick(60_001);
    clock.tick(60_101);
    expect(r.isPlaying.value).toBe(true);
    expect(r.currentTime.value).toBeCloseTo(0.1, 2);
  });

  it('replays from the start when play is pressed on the last frame', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(50));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    // Where scrubbing to the far end of the timeline lands: short of duration,
    // but inside the last frame.
    await r.seek(r.duration.value - 0.5 / r.fps.value);
    expect(r.currentTime.value).toBeGreaterThan(0);

    r.play();
    expect(r.currentTime.value).toBe(0);
    clock.tick(0);
    clock.tick(100);
    expect(r.isPlaying.value).toBe(true);
    expect(r.currentTime.value).toBeCloseTo(0.1, 2);
  });

  it('serves a second seek inside a cached window without refetching', async () => {
    const { fetcher, calls } = counting(fakeFile(2000));
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    await r.seek(20);
    const after = calls.length;
    await r.seek(20.4);
    expect(calls.length).toBe(after);
  });

  it('evicts the oldest window past the LRU limit', async () => {
    const { fetcher, calls } = counting(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      lruSize: 2,
    });
    await r.load();
    await r.seek(10);
    await r.seek(50);
    await r.seek(90);
    const before = calls.length;
    await r.seek(10);
    expect(calls.length).toBeGreaterThan(before);
  });

  it('prefetches the next window before playback reaches the boundary', async () => {
    const clock = manualClock();
    const { fetcher, calls } = counting(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    await r.seek(9);
    await r.whenIdle();
    const before = calls.length;

    r.play();
    clock.tick(0);
    clock.tick(100);
    await r.whenIdle();

    // Still inside the first window, but the next one is already on its way.
    expect(r.currentTime.value).toBeLessThan(10);
    expect(calls.length).toBeGreaterThan(before);
    r.pause();
  });

  it('does not stack prefetches while one is in flight', async () => {
    const clock = manualClock();
    const { fetcher, calls } = counting(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    await r.seek(9);
    await r.whenIdle();
    const before = calls.length;

    r.play();
    clock.tick(0);
    clock.tick(20);
    clock.tick(40);
    clock.tick(60);
    await r.whenIdle();

    expect(calls.length).toBe(before + 1);
    r.pause();
  });

  it('stops the clock on dispose', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    r.play();
    r.dispose();
    expect(clock.pending).toBe(false);
    expect(r.isPlaying.value).toBe(false);
  });

  it('does not reject or write state when disposed mid-fetch', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const text = fakeFile(2000);
    let stall = false;
    const fetcher = {
      async head() {
        return { size: text.length, acceptsRanges: true };
      },
      async range(start: number, end: number) {
        // Let the load complete normally; stall only the seek's reads.
        if (stall) await gate;
        return text.slice(start, end + 1);
      },
    };
    const rejections: unknown[] = [];
    const onRejection = (e: PromiseRejectionEvent | unknown) => rejections.push(e);
    process.on('unhandledRejection', onRejection);

    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    stall = true;
    const pending = r.seek(30);
    r.dispose();
    release();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));

    process.off('unhandledRejection', onRejection);
    expect(rejections).toEqual([]);
    expect(r.state.value).toBe('idle');
  });

  it('moves to error when a fetch rejects during a seek', async () => {
    const text = fakeFile(2000);
    let built = false;
    const fetcher = {
      async head() {
        return { size: text.length, acceptsRanges: true };
      },
      async range(start: number, end: number) {
        if (built) throw new Error('network is down');
        return text.slice(start, end + 1);
      },
    };
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    built = true;
    await r.seek(40);
    expect(r.state.value).toBe('error');
    expect(r.error.value).toContain('network is down');
    expect(r.isPlaying.value).toBe(false);
  });

  it('is inert after dispose: play does not re-arm the clock', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(500));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    r.dispose();
    r.play();
    expect(r.isPlaying.value).toBe(false);
    expect(clock.pending).toBe(false);
  });

  it('shows the newer seek when two overlap out of order', async () => {
    const text = fakeFile(4000);
    const delays: number[] = [];
    let built = false;
    const fetcher = {
      async head() {
        return { size: text.length, acceptsRanges: true };
      },
      async range(start: number, end: number) {
        const slice = text.slice(start, end + 1);
        if (!built) return slice;
        // Make the FIRST post-load read resolve last, so an unguarded
        // implementation would show the older seek's frame.
        const delay = delays.length === 0 ? 20 : 0;
        delays.push(delay);
        await new Promise((resolve) => setTimeout(resolve, delay));
        return slice;
      },
    };
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();
    built = true;

    const slow = r.seek(20);
    const fast = r.seek(60);
    await Promise.all([slow, fast]);

    expect(r.currentTime.value).toBeCloseTo(60, 1);
    expect(r.currentFrame.value).toBe(457 + Math.round(60 / 0.04));
  });

  it('still caches a prefetched window when playback seeks while it is in flight', async () => {
    const clock = manualClock();
    const text = fakeFile(4000);
    const calls: Array<[number, number]> = [];
    let slowFrom = false;
    const fetcher = {
      async head() {
        return { size: text.length, acceptsRanges: true };
      },
      async range(start: number, end: number) {
        calls.push([start, end]);
        const slice = text.slice(start, end + 1);
        if (slowFrom) await new Promise((resolve) => setTimeout(resolve, 10));
        return slice;
      },
    };

    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    await r.seek(9);
    await r.whenIdle();
    slowFrom = true;

    r.play();
    clock.tick(0);
    // Several ticks while the prefetch is still in flight. Each one seeks, so
    // a seek-invalidated prefetch would be discarded and never cached.
    clock.tick(20);
    clock.tick(40);
    clock.tick(60);
    await r.whenIdle();
    r.pause();

    const afterPrefetch = calls.length;
    // The prefetched region must now be served from cache, not refetched.
    await r.seek(12);
    expect(calls.length).toBe(afterPrefetch);
  });

  it('does not let a disposed load clobber a newer one', async () => {
    // Large enough that the fresh load's initial window does not cover the
    // whole file: seeking far past it below must trigger a genuine fetch, so
    // whichever fetcher the closure currently holds actually gets exercised.
    // (A file that fits in one window would let this test pass vacuously,
    // since a clobbered `fetcher` that's never called again proves nothing.)
    const text = fakeFile(4000);
    const madeFetchers: string[] = [];
    let stall!: () => void;

    function fetcherNamed(name: string) {
      return {
        async head() {
          return { size: text.length, acceptsRanges: true };
        },
        async range(start: number, end: number) {
          madeFetchers.push(name);
          return text.slice(start, end + 1);
        },
      };
    }

    let openCount = 0;
    const r = usePipelineReplay({
      openFetcher: async () => {
        openCount += 1;
        if (openCount === 1) {
          // The first (soon to be disposed) load hangs here until released.
          await new Promise<void>((resolve) => {
            stall = resolve;
          });
          return fetcherNamed('stale');
        }
        return fetcherNamed('fresh');
      },
    });

    const first = r.load();
    r.dispose();
    const second = r.load();
    await second;

    // The fresh load's own index and first-frame reads prove the property so
    // far: nothing has reached the stale fetcher yet.
    expect(madeFetchers.length).toBeGreaterThan(0);
    expect(madeFetchers.every((name) => name === 'fresh')).toBe(true);

    // Release the stale load only after the fresh one has finished, so its
    // continuation resolves last. With the bug this is exactly when it would
    // clobber `fetcher`.
    stall();
    await first;

    madeFetchers.length = 0;
    // Seek well outside the window the fresh load already cached, so this
    // must call fetcher.range() again and thereby exercise whichever fetcher
    // the closure currently holds.
    await r.seek(100);

    expect(madeFetchers.length).toBeGreaterThan(0);
    expect(madeFetchers.every((name) => name === 'fresh')).toBe(true);
  });
});

describe('usePipelineReplay under network latency', () => {
  it('adds no reads for the frames that tick past a seek in flight', async () => {
    const clock = manualClock();
    const g = gated(fakeFile(20000));
    const r = usePipelineReplay({
      openFetcher: async () => g.fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    r.play();
    clock.tick(0);
    clock.tick(16);

    g.hold();
    const before = g.calls.length;
    void r.seek(600);
    // The seek's own first round of probes.
    const afterSeek = g.calls.length;
    expect(afterSeek - before).toBeGreaterThan(0);
    expect(afterSeek - before).toBeLessThanOrEqual(4);

    for (let ms = 32; ms < 1000; ms += 16) clock.tick(ms);
    expect(g.calls.length).toBe(afterSeek);
    g.release();
    await r.whenIdle();
    r.pause();
  });

  it('holds the clock while the record it needs is still loading', async () => {
    const clock = manualClock();
    const g = gated(fakeFile(20000));
    const r = usePipelineReplay({
      openFetcher: async () => g.fetcher,
      raf: clock.raf,
      caf: clock.caf,
    });
    await r.load();
    r.play();
    clock.tick(0);

    g.hold();
    void r.seek(600);
    for (let ms = 16; ms <= 1000; ms += 16) clock.tick(ms);
    // The playhead must not run ahead of a frame that has not been drawn.
    expect(r.currentTime.value).toBe(600);
    expect(r.buffering.value).toBe(true);

    g.release();
    await r.whenIdle();
    clock.tick(1016);
    clock.tick(1116);
    expect(r.currentTime.value).toBeGreaterThan(600);
    expect(r.currentFrame.value).toBe(frameAt(r.currentTime.value));
    expect(r.buffering.value).toBe(false);
    r.pause();
  });

  it('aborts the reads of a seek a newer one has replaced', async () => {
    const g = gated(fakeFile(20000));
    const r = usePipelineReplay({ openFetcher: async () => g.fetcher });
    await r.load();

    g.hold();
    void r.seek(200);
    const superseded = g.calls[g.calls.length - 1];
    const latest = r.seek(600);
    expect(superseded?.signal?.aborted).toBe(true);

    g.release();
    await latest;
    expect(r.currentFrame.value).toBe(frameAt(600));
  });

  it("shows a seek's frame before the window around it has arrived", async () => {
    const text = fakeFile(20000);
    let holdLarge = false;
    const waiting: Array<() => void> = [];
    const fetcher: RangeFetcher = {
      async head() {
        return { size: text.length, acceptsRanges: true };
      },
      async range(start, end) {
        // Anything bigger than a probe is a window: hold it.
        if (holdLarge && end - start + 1 > 100_000) {
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        return text.slice(start, end + 1);
      },
    };
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();

    holdLarge = true;
    const pending = r.seek(600);
    await vi.waitFor(() => expect(r.currentFrame.value).toBe(frameAt(600)));

    waiting.splice(0).forEach((resolve) => resolve());
    await pending;
  });

  it('prefetches from the byte the playing window ends at', async () => {
    const clock = manualClock();
    const { fetcher, calls } = counting(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    const playing = calls[calls.length - 1];
    const before = calls.length;

    r.play();
    clock.tick(0);
    clock.tick(2100);
    await r.whenIdle();
    r.pause();

    const prefetch = calls[before];
    expect(playing).toBeDefined();
    expect(prefetch).toBeDefined();
    // At most the record the playing window cut off is read again, plus the
    // one byte a ranged read backs up by.
    expect(prefetch![0]).toBeGreaterThanOrEqual(playing![1] - (RECORD_BYTES + 1));
  });

  // A window takes longer to arrive than the few seconds before the playhead
  // reaches it on a slow connection. Reading only one ahead, playback froze at
  // every boundary until it did.
  it('keeps LOOKAHEAD_SECONDS of data ahead, so a slow read does not stall playback', async () => {
    const clock = manualClock();
    const g = gated(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => g.fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    await r.whenIdle();
    r.play();
    clock.tick(0);
    for (let ms = 100; ms <= 1000; ms += 100) {
      clock.tick(ms);
      await r.whenIdle();
    }
    // From here on the network gives nothing at all.
    g.hold();
    for (let ms = 1010; ms <= 35000; ms += 10) {
      clock.tick(ms);
      expect(r.buffering.value).toBe(false);
    }
    expect(r.currentTime.value).toBeGreaterThan(34);
    g.release();
    r.pause();
  });

  it('reads no further ahead than LOOKAHEAD_SECONDS', async () => {
    const clock = manualClock();
    const { fetcher, calls } = counting(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    await r.whenIdle();
    // The index is built from probes across the whole file: only what
    // playback reads from here on counts.
    const before = calls.length;
    r.play();
    clock.tick(0);
    for (let ms = 100; ms <= 3000; ms += 100) {
      clock.tick(ms);
      await r.whenIdle();
    }
    const furthest = Math.max(...calls.slice(before).map(([, end]) => end));
    // 3 s played, LOOKAHEAD_SECONDS ahead of that, and one window of slack.
    expect(furthest / RECORD_BYTES / 25).toBeLessThan(3 + LOOKAHEAD_SECONDS + 10 + 1);
    r.pause();
  });

  it('plays across a prefetched window boundary without stalling', async () => {
    const clock = manualClock();
    const { fetcher } = counting(fakeFile(4000));
    const r = usePipelineReplay({
      openFetcher: async () => fetcher,
      raf: clock.raf,
      caf: clock.caf,
      windowSeconds: 10,
    });
    await r.load();
    r.play();
    clock.tick(0);
    clock.tick(2100);
    await r.whenIdle();

    // Through the end of the first window and into the second.
    for (let ms = 2110; ms <= 12100; ms += 10) {
      clock.tick(ms);
      expect(r.buffering.value).toBe(false);
      expect(r.currentFrame.value).toBe(frameAt(r.currentTime.value));
    }
    r.pause();
  });
});

describe('usePipelineReplay seeking a file with uneven time per byte', () => {
  /**
   * The bug this covers: the timeline's playhead moved but the pitch did not.
   *
   * A seek estimates a byte offset by interpolating between the handful of
   * (offset, time) entries the index probes built. That interpolation is only
   * as good as the assumption that time runs evenly through the file's bytes,
   * and on a real export it does not - stretches with far fewer detections
   * pack many more records, and therefore many more seconds, into their share
   * of the bytes. The estimate then lands megabytes away from the target.
   *
   * The loop used to answer that by stepping exactly one window along, three
   * times, and then returning null. A null record shows nothing, so the pitch
   * kept displaying whatever frame it already had while `currentTime` - and
   * with it the timeline's playhead - moved on without it.
   */
  const BANDS = {
    bands: 18,
    bandBytes: 1_500_000,
    narrowBytes: 200,
    wideBytes: 8000,
  };
  // Built once: it is a 27 MB string, which is the point. The estimate is
  // exact on a small or uniform file, so neither can show this failing.
  const text = bandedFile(BANDS);

  it('draws the record the seek asked for, at every position in the file', async () => {
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await r.load();
    expect(r.state.value).toBe('ready');
    const count = r.totalFrames.value;

    for (const fraction of [0.05, 0.25, 0.45, 0.55, 0.75, 0.95]) {
      const time = r.duration.value * fraction;
      await r.seek(time);
      expect(r.currentFrame.value).toBe(457 + recordAtTime(time, { count }));
    }
  });

  it('lands on the same record whichever position it arrives from', async () => {
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await r.load();
    const count = r.totalFrames.value;
    const half = r.duration.value * 0.5;

    await r.seek(r.duration.value * 0.95);
    await r.seek(half);
    const fromAhead = r.currentFrame.value;

    await r.seek(0);
    await r.seek(half);
    expect(r.currentFrame.value).toBe(fromAhead);
    expect(fromAhead).toBe(457 + recordAtTime(half, { count }));
  });

  it('converges on a far seek in a few round trips instead of crawling', async () => {
    // Reads go out in rounds, several at once, so what a user waits on is the
    // number of rounds, not the number of reads. Each read here answers on a
    // later macrotask, which keeps one round's reads together and the next
    // round's apart.
    let rounds = 0;
    let roundOpen = false;
    const fetcher: RangeFetcher = {
      async head() {
        return { size: text.length, acceptsRanges: true };
      },
      async range(start, end) {
        if (!roundOpen) {
          rounds += 1;
          roundOpen = true;
          setTimeout(() => {
            roundOpen = false;
          }, 0);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        return text.slice(start, end + 1);
      },
    };
    const r = usePipelineReplay({ openFetcher: async () => fetcher });
    await r.load();

    rounds = 0;
    await r.seek(r.duration.value * 0.55);
    // The rounds that find the record, plus one for the window after it. The
    // composable's round bound is a backstop against a pathological file, not
    // a budget a normal seek is expected to spend.
    expect(rounds).toBeLessThanOrEqual(5);
  });
});

describe('usePipelineReplay lookback', () => {
  /**
   * 300 s of records, padded wide, so the probes a seek makes carry well
   * under a second of history on their own: the lookback has to be fetched
   * on purpose.
   */
  function wideFile(count: number, width = 4000) {
    const lines: string[] = [];
    for (let i = 0; i < count; i++) {
      const t = i * 0.04;
      const body: Record<string, unknown> = {
        teams: [],
        balls: [{ projected_coordinates: { x: 0, y: 0 } }],
        state: { actions: [] },
        frame_data: [{ frame_count: 457 + i, frame_uuid: [{ timestamp: Number((1000 + t).toFixed(4)), uuid: 'x' }] }],
        pad: '',
      };
      body.pad = 'p'.repeat(Math.max(0, width - JSON.stringify(body).length));
      lines.push(JSON.stringify(body));
    }
    return lines.join('\n');
  }

  const text = wideFile(7500);
  const frames = (records: readonly { frameCount: number }[]) => records.map((r) => r.frameCount);

  it('holds the records from REPLAY_LOOKBACK_S before the record on screen up to it, in time order', async () => {
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await r.load();
    await r.seek(150.6);
    await r.whenIdle();
    const record = r.record.value!;
    const lookback = r.lookback.value;
    expect(record.frameCount).toBe(r.currentFrame.value);
    expect(lookback.at(-1)?.frameCount).toBe(record.frameCount);
    // Every record of the window is there, one per frame, in order.
    const from = record.t - REPLAY_LOOKBACK_S;
    expect(lookback.every((x) => x.t >= from && x.t <= record.t)).toBe(true);
    expect(lookback[0]!.t - from).toBeLessThan(0.04 + 1e-6);
    const counts = frames(lookback);
    expect(counts).toEqual(counts.map((_, i) => counts[0]! + i));
  });

  // A seek's own probes hold well under a second before the frame, so the
  // lookback is only there if the window read after it starts far enough back.
  it('reaches back the whole lookback before a seek target, which a seek on its own does not load', async () => {
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await r.load();
    await r.seek(200);
    await r.whenIdle();
    const record = r.record.value!;
    expect(record.t - r.lookback.value[0]!.t).toBeGreaterThan(REPLAY_LOOKBACK_S - 0.05);
  });

  it('is empty at the first record, apart from that record', async () => {
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await r.load();
    await r.whenIdle();
    expect(frames(r.lookback.value)).toEqual([457]);
  });

  // The widget works the phase and the trail out again whenever the lookback
  // changes, by identity. The clock ticks at display rate and records arrive
  // at the data's rate, so most ticks bring nothing new.
  it('keeps the same lookback while the clock moves on without a new record', async () => {
    const clock = manualClock();
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text), raf: clock.raf, caf: clock.caf });
    await r.load();
    await r.seek(100);
    await r.whenIdle();
    r.play();
    clock.tick(0);
    // Playback reads the record from the window now cached around it.
    clock.tick(5);
    await r.whenIdle();
    const record = r.record.value;
    const lookback = r.lookback.value;
    // 30 ms on: records are 40 ms apart, so the one on screen is still showing.
    for (let ms = 10; ms <= 30; ms += 10) {
      clock.tick(ms);
      await r.whenIdle();
    }
    expect(r.currentTime.value).toBeGreaterThan(100.02);
    expect(r.record.value).toBe(record);
    expect(r.lookback.value).toBe(lookback);

    clock.tick(50);
    await r.whenIdle();
    r.pause();
    expect(r.record.value).not.toBe(record);
    expect(r.lookback.value).not.toBe(lookback);
    expect(r.lookback.value.at(-1)).toBe(r.record.value);
  });

  it('gives a frame the same lookback whether it was reached by playing or by seeking', async () => {
    const clock = manualClock();
    const played = usePipelineReplay({ openFetcher: async () => fetcherFor(text), raf: clock.raf, caf: clock.caf });
    await played.load();
    await played.seek(149);
    await played.whenIdle();
    played.play();
    clock.tick(0);
    for (let ms = 40; ms <= 2000; ms += 40) {
      clock.tick(ms);
      await played.whenIdle();
    }
    played.pause();

    const sought = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await sought.load();
    await sought.seek(played.currentTime.value);
    await sought.whenIdle();

    expect(sought.currentFrame.value).toBe(played.currentFrame.value);
    expect(frames(sought.lookback.value)).toEqual(frames(played.lookback.value));
  });

  // The stream now and then sends two or three frames in a row with one
  // timestamp. The replay shows the last of them, and the others come before
  // it in the stream, so in the lookback too: the stream's order is by time,
  // then by frame number.
  it('ends with the record on screen when the frames before it share its timestamp', async () => {
    const lines = wideFile(600, 400).split('\n');
    const shared = JSON.parse(lines[250]!).frame_data[0].frame_uuid[0].timestamp;
    for (const i of [251, 252]) {
      const body = JSON.parse(lines[i]!);
      body.frame_data[0].frame_uuid[0].timestamp = shared;
      lines[i] = JSON.stringify(body);
    }
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(lines.join('\n')) });
    await r.load();
    await r.seek(250 * 0.04);
    await r.whenIdle();

    const record = r.record.value!;
    expect(record.frameCount).toBe(457 + 252);
    expect(frames(r.lookback.value).slice(-4)).toEqual([457 + 249, 457 + 250, 457 + 251, 457 + 252]);
    expect(r.lookback.value.at(-1)).toBe(record);
  });

  it('lets go of the record and the lookback on dispose', async () => {
    const r = usePipelineReplay({ openFetcher: async () => fetcherFor(text) });
    await r.load();
    await r.whenIdle();
    r.dispose();
    expect(r.record.value).toBeNull();
    expect(r.lookback.value).toEqual([]);
  });

  it('swaps team_id 0 and 1 on loaded records and lookback when swapTeams returns true', async () => {
    let swap = true;
    const r = usePipelineReplay({
      openFetcher: async () => fetcherFor(fakeFile(50)),
      swapTeams: () => swap,
    });
    await r.load();
    await r.seek(0.4);
    await r.whenIdle();

    expect(r.record.value?.frame.teams?.[0]?.team_id).toBe(1);
    expect(r.lookback.value.length).toBeGreaterThan(1);
    expect(r.lookback.value.every((rec) => rec.frame.teams?.[0]?.team_id === 1)).toBe(true);

    r.dispose();
    swap = false;
    await r.load();
    await r.whenIdle();
    expect(r.record.value?.frame.teams?.[0]?.team_id).toBe(0);
  });
});
