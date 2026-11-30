import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nextTick, ref } from 'vue';
import {
  usePipelineLabels,
  type LabelScanRow,
  type LabelScanService,
} from '@/composables/usePipelineLabels';

const SIZE = 893_000_000;
const NOW = Date.parse('2026-11-30T10:00:00Z');
const POLL = 3000;

function row(over: Partial<LabelScanRow> = {}): LabelScanRow {
  return {
    status: 'done',
    objectSize: SIZE,
    startedAt: '2026-11-30T09:00:00Z',
    firstT: 1000,
    labels: [
      { t: 1062.5, frameCount: 2, action: { action_type: 'Corner', action_origin: 'human' } },
      { t: 1010, frameCount: 1, action: { action_type: 'Stop Play', action_origin: 'human' } },
    ],
    ...over,
  };
}

/** A service whose row is whatever `current` holds when it is read. */
function fakeService(initial: LabelScanRow | null) {
  const db = { current: initial };
  const service = {
    fetchLabelScan: vi.fn(async () => db.current),
    requestLabelScan: vi.fn(async () => undefined),
  } satisfies LabelScanService;
  return { db, service };
}

function setup(initial: LabelScanRow | null, objectSize = SIZE) {
  const { db, service } = fakeService(initial);
  const pipelineId = ref<string | null>('pipe-1');
  const size = ref<number | null>(objectSize);
  const labels = usePipelineLabels({
    pipelineId,
    objectSize: size,
    service,
    now: () => Date.now(),
  });
  return { db, service, pipelineId, labels };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePipelineLabels', () => {
  it('shows a stored list for this export at once, in time order, on the replay clock', async () => {
    const { service, labels } = setup(row());
    labels.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(labels.state.value).toBe('ready');
    expect(service.requestLabelScan).not.toHaveBeenCalled();
    expect(labels.labels.value).toEqual([
      { key: '1', time: 10, text: 'Stop Play' },
      { key: '0', time: 62.5, text: 'Corner' },
    ]);
  });

  it('settles on an empty list when the match has no human labels', async () => {
    const { labels } = setup(row({ labels: [] }));
    labels.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(labels.state.value).toBe('ready');
    expect(labels.labels.value).toEqual([]);
  });

  it('asks for a scan when the stored list is for another version of the export', async () => {
    const { db, service, labels } = setup(row({ objectSize: SIZE - 1 }));
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.requestLabelScan).toHaveBeenCalledWith('pipe-1');
    expect(labels.state.value).toBe('scanning');

    db.current = row({ startedAt: '2026-11-30T10:00:01Z' });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('ready');
  });

  it('asks for a scan when there is none, and shows it once it is done', async () => {
    const { db, service, labels } = setup(null);
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.requestLabelScan).toHaveBeenCalledTimes(1);
    expect(labels.state.value).toBe('scanning');

    db.current = row({ status: 'scanning', startedAt: '2026-11-30T10:00:01Z', labels: [] });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('scanning');

    db.current = row({ startedAt: '2026-11-30T10:00:01Z' });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('ready');
    expect(labels.labels.value).toHaveLength(2);
    expect(service.requestLabelScan).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failed scan', async () => {
    const { service, labels } = setup(row({ status: 'failed' }));
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.requestLabelScan).toHaveBeenCalledTimes(1);
  });

  it('waits for a scan someone else started rather than starting another', async () => {
    const { db, service, labels } = setup(
      row({ status: 'scanning', startedAt: new Date(NOW - 60_000).toISOString(), labels: [] })
    );
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(labels.state.value).toBe('scanning');
    expect(service.requestLabelScan).not.toHaveBeenCalled();

    db.current = row();
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('ready');
    expect(service.requestLabelScan).not.toHaveBeenCalled();
  });

  it('asks for a new scan when the running one is over 16 minutes old', async () => {
    const { service, labels } = setup(
      row({ status: 'scanning', startedAt: new Date(NOW - 17 * 60_000).toISOString() })
    );
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.requestLabelScan).toHaveBeenCalledTimes(1);
  });

  it('gives up 30 s after asking when no scan shows up', async () => {
    const { service, labels } = setup(null);
    labels.start();
    await vi.advanceTimersByTimeAsync(27_000);
    expect(labels.state.value).toBe('scanning');
    await vi.advanceTimersByTimeAsync(POLL + 1);
    expect(labels.state.value).toBe('failed');
    expect(service.requestLabelScan).toHaveBeenCalledTimes(1);
  });

  it('fails when asking for a scan fails, and asks again on retry', async () => {
    const { db, service, labels } = setup(null);
    service.requestLabelScan.mockRejectedValueOnce(new Error('503'));
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(labels.state.value).toBe('failed');

    labels.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.requestLabelScan).toHaveBeenCalledTimes(2);
    expect(labels.state.value).toBe('scanning');

    db.current = row({ startedAt: '2026-11-30T10:00:05Z' });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('ready');
  });

  it('ignores a failed row from before its own request', async () => {
    const { db, labels } = setup(row({ status: 'failed', startedAt: '2026-11-30T08:00:00Z' }));
    labels.start();
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('scanning');

    db.current = row({ status: 'failed', startedAt: '2026-11-30T10:00:02Z' });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('failed');
  });

  it('stops polling and forgets the list when the video changes', async () => {
    const { db, service, pipelineId, labels } = setup(null);
    labels.start();
    await vi.advanceTimersByTimeAsync(POLL);
    const reads = service.fetchLabelScan.mock.calls.length;

    pipelineId.value = 'pipe-2';
    await nextTick();
    expect(labels.state.value).toBe('idle');
    expect(labels.labels.value).toEqual([]);

    db.current = row();
    await vi.advanceTimersByTimeAsync(POLL * 5);
    expect(service.fetchLabelScan.mock.calls.length).toBe(reads);
    expect(labels.state.value).toBe('idle');
  });

  it('does not start without a pipeline id, or twice', async () => {
    const { service, pipelineId, labels } = setup(row());
    pipelineId.value = null;
    await nextTick();
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.fetchLabelScan).not.toHaveBeenCalled();

    pipelineId.value = 'pipe-1';
    await nextTick();
    labels.start();
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.fetchLabelScan).toHaveBeenCalledTimes(1);
  });

  it('keeps polling through a failed read', async () => {
    const { db, service, labels } = setup(null);
    labels.start();
    await vi.advanceTimersByTimeAsync(0);
    service.fetchLabelScan.mockRejectedValueOnce(new Error('network'));
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('scanning');

    db.current = row({ startedAt: '2026-11-30T10:00:09Z' });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(labels.state.value).toBe('ready');
  });
});
