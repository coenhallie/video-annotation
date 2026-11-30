/**
 * One JSONL line in the shape a real pipeline export has, reduced to what the
 * label scan reads: `state.actions` for the labels, a team carrying its own
 * `actions` array (which is not a label and must never be read as one), and
 * the `frame_data[0]` block `readRecord` takes the frame number and the time
 * from.
 *
 * The `frame_uuid` window holds two entries, oldest first, the way the real
 * one holds about nine: the record's own time is the LAST entry, and the first
 * one is 0.32 s stale. A scan that read the first entry would be off by that
 * much, so the fixture makes the difference visible.
 */
export function labelLine(o: {
  frameCount: number;
  t: number;
  actions?: object[];
  teamActions?: object[];
}): string {
  return JSON.stringify({
    match_id: 1,
    teams: [{ team_id: 0, players: [], actions: o.teamActions ?? [] }],
    balls: [],
    state: { actions: o.actions ?? [] },
    frame_data: [
      {
        frame_count: o.frameCount,
        frame_uuid: [
          { timestamp: Number((o.t - 0.32).toFixed(4)), uuid: 'a' },
          { timestamp: o.t, uuid: 'b' },
        ],
      },
    ],
  });
}

/** A human label as the labelling tool writes it into an export. */
export function human(actionType: string, extra: object = {}): object {
  return { action_type: actionType, action_origin: 'human', ...extra };
}
