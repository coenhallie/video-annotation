import { getCurrentScope, onScopeDispose, readonly, ref, shallowRef, watch, type Ref } from 'vue';
import type { PipelineLabel } from '@/lib/pipelineLabels/humanLabels';

/** The `pipeline_label_scans` row for one export, as the editor reads it. */
export interface LabelScanRow {
  status: 'scanning' | 'done' | 'failed';
  objectSize: number;
  startedAt: string;
  firstT: number | null;
  labels: PipelineLabel[];
}

/** Where the list comes from: pipelineLabelService in the app, a fake in tests. */
export interface LabelScanService {
  fetchLabelScan(pipelineId: string): Promise<LabelScanRow | null>;
  requestLabelScan(pipelineId: string): Promise<void>;
}

export type LabelsState = 'idle' | 'loading' | 'scanning' | 'ready' | 'failed';

/** One row of the Labels tab. */
export interface ListedLabel {
  /** The label's position in the export, which is stable for one list. */
  key: string;
  /** Seconds on the replay's clock. */
  time: number;
  /**
   * The `action_type` exactly as the export has it. The pitch writes the same
   * label in words since tracker 0.33.0, so the two can differ in case and
   * punctuation: "Corner kick - Bottom left" is "Corner kick bottom left"
   * there.
   */
  text: string;
}

const POLL_MS = 3000;
/**
 * How long after asking for a scan its row may take to appear. The function
 * claims within seconds; Netlify answers 202 whatever happens after, so a
 * refusal (no access, no export, a function that is not configured) shows up
 * only as nothing happening.
 */
const REQUEST_TIMEOUT_MS = 30_000;
/** Netlify stops a background function at 15 minutes; the claim's own rule is 16. */
const STALE_MS = 16 * 60 * 1000;

function toListed(row: LabelScanRow): ListedLabel[] {
  const firstT = row.firstT ?? 0;
  return row.labels
    .map((label, i) => ({
      key: String(i),
      time: Math.max(0, label.t - firstT),
      text: String(label.action.action_type),
    }))
    .sort((a, b) => a.time - b.time);
}

/**
 * The human labels of the pipeline export the replay has open, found by a
 * server-side scan (pipeline-labels-background) and stored once per version
 * of the export.
 *
 * `start` reads the stored row. A list for this export (same size as the one
 * the replay opened) shows at once. A scan someone else is running is waited
 * for. Anything else (no row, a failed scan, a list for another version, a
 * scan dead past 16 minutes) asks for a new scan and polls until its row
 * shows a result.
 *
 * A row belongs to this request when its `startedAt` differs from the one
 * read just before asking: every claim stamps a new one. That needs no clock
 * shared with the database, and a failure left over from an earlier scan is
 * never mistaken for this one's.
 */
export function usePipelineLabels(opts: {
  pipelineId: Ref<string | null>;
  /** Size of the export the replay opened; null until it has opened one. */
  objectSize: Ref<number | null>;
  service: LabelScanService;
  pollMs?: number;
  requestTimeoutMs?: number;
  staleMs?: number;
  now?: () => number;
}) {
  const pollMs = opts.pollMs ?? POLL_MS;
  const requestTimeoutMs = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const staleMs = opts.staleMs ?? STALE_MS;
  const now = opts.now ?? Date.now;
  const { service } = opts;

  const state = ref<LabelsState>('idle');
  const labels = shallowRef<ListedLabel[]>([]);

  let timer: ReturnType<typeof setTimeout> | null = null;
  // Bumped by stop(). An async step that finds it changed belongs to a video
  // the editor has left, and must not touch anything.
  let generation = 0;

  function show(row: LabelScanRow): void {
    labels.value = toListed(row);
    state.value = 'ready';
  }

  function later(step: () => Promise<void>): void {
    timer = setTimeout(() => {
      timer = null;
      void step();
    }, pollMs);
  }

  /** What to do with a row this editor did not cause. */
  function decide(row: LabelScanRow | null, gen: number, id: string): void {
    if (row?.status === 'done' && row.objectSize === opts.objectSize.value) {
      show(row);
    } else if (row?.status === 'scanning' && now() - Date.parse(row.startedAt) < staleMs) {
      state.value = 'scanning';
      later(async () => {
        const next = await service.fetchLabelScan(id).catch(() => row);
        if (gen === generation) decide(next, gen, id);
      });
    } else {
      void request(row, gen, id);
    }
  }

  async function request(row: LabelScanRow | null, gen: number, id: string): Promise<void> {
    const baseline = row?.startedAt ?? null;
    const requestedAt = now();
    state.value = 'scanning';
    try {
      await service.requestLabelScan(id);
    } catch {
      if (gen === generation) state.value = 'failed';
      return;
    }
    if (gen !== generation) return;

    const poll = async (): Promise<void> => {
      // A failed read changes nothing: the next tick reads again.
      const next = await service.fetchLabelScan(id).catch(() => undefined);
      if (gen !== generation) return;
      const elapsed = now() - requestedAt;
      if (next && next.startedAt !== baseline) {
        if (next.status === 'done') return show(next);
        if (next.status === 'failed' || elapsed >= staleMs) {
          state.value = 'failed';
          return;
        }
      } else if (elapsed >= requestTimeoutMs) {
        state.value = 'failed';
        return;
      }
      later(poll);
    };
    later(poll);
  }

  async function start(): Promise<void> {
    const id = opts.pipelineId.value;
    if (state.value !== 'idle' || !id) return;
    const gen = generation;
    state.value = 'loading';
    let row: LabelScanRow | null;
    try {
      row = await service.fetchLabelScan(id);
    } catch {
      if (gen === generation) state.value = 'failed';
      return;
    }
    if (gen === generation) decide(row, gen, id);
  }

  function stop(): void {
    generation++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function reset(): void {
    stop();
    state.value = 'idle';
    labels.value = [];
  }

  /** From the failed state: read again, and ask for a scan if there still is no list. */
  function retry(): void {
    if (state.value !== 'failed') return;
    reset();
    void start();
  }

  watch(opts.pipelineId, reset);
  if (getCurrentScope()) onScopeDispose(stop);

  return {
    state: readonly(state),
    labels: readonly(labels),
    start: () => void start(),
    retry,
    stop,
  };
}
