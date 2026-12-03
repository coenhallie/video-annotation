import type { TrackerRecord } from '@coenhallie/match-tracker';

// Relative imports only in this directory: the label scan's Netlify function
// bundles these files with esbuild, which does not know the app's `@/` alias.

/** One human label in a pipeline export, as the label scan stores it. */
export interface PipelineLabel {
  /** Absolute time of the record the label is on, as the tracker's `parseRecord` reads it. */
  t: number;
  /** That record's `frame_count`. */
  frameCount: number;
  /**
   * The label's entry in `state.actions` as the tracker's `parseRecord` gives
   * it: every key the export has, so a later column (the team, the player)
   * needs no new scan, and, where the line carries `raw_data`, the names the
   * labeller gave (`player_name`, `player_name_out`, `team_name`) and the
   * team's side (`is_home`), which the export has nowhere else.
   */
  action: Record<string, unknown>;
}

/**
 * The human labels on one record: the entries of its `state.actions` that a
 * human gave.
 *
 * The origin test is the match tracker's own (`actionLabels.ts`): trimmed and
 * case-insensitive, so the list and the pitch agree on what a human label is.
 * Only `state.actions` is read. Teams carry an `actions` array too, which is
 * not a label and which the tracker never reads either.
 *
 * An empty `action_type` is skipped, as the pitch shows nothing for it. A
 * `"None"` type is kept: the tracker treats it as a human label and prints
 * "None" bottom left, so leaving it out would make the two disagree.
 */
export function humanActionsOf(record: TrackerRecord): Array<Record<string, unknown>> {
  const actions: unknown = record.frame.state?.actions;
  if (!Array.isArray(actions)) return [];
  return actions.filter(
    (a): a is Record<string, unknown> =>
      !!a &&
      typeof a === 'object' &&
      String((a as Record<string, unknown>).action_origin ?? '').trim().toLowerCase() ===
        'human' &&
      String((a as Record<string, unknown>).action_type ?? '').trim() !== ''
  );
}

/**
 * Turns records into labels, one per run.
 *
 * A label is a run of consecutive records carrying the same human
 * `action_type`, listed once, at the run's first record. Every human label in
 * today's exports sits on a single frame, so every run is one record long; a
 * future export that held a label across frames would otherwise list it once
 * per frame.
 */
export class LabelRunCollector {
  readonly labels: PipelineLabel[] = [];
  /** The types whose run the previous record was part of. */
  private open = new Set<string>();

  /**
   * The next record in file order, or null for one with no human label (a
   * line the scan did not need to parse, or one that is not a record). Either
   * way the previous record's runs end there.
   */
  push(record: TrackerRecord | null): void {
    const now = new Set<string>();
    if (record) {
      for (const action of humanActionsOf(record)) {
        const type = String(action.action_type);
        if (!this.open.has(type) && !now.has(type)) {
          this.labels.push({ t: record.t, frameCount: record.frameCount, action });
        }
        now.add(type);
      }
    }
    this.open = now;
  }
}
