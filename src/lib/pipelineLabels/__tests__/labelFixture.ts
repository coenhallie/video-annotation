/**
 * One JSONL line in the shape a real pipeline export has, reduced to what the
 * label scan reads: `state.actions` for the labels, a team carrying its own
 * `actions` array (which is not a label and must never be read as one), and
 * the `frame_data[0]` block the tracker's `parseRecord` takes the frame number
 * and the time from.
 *
 * The `frame_uuid` window holds two entries, oldest first, the way the real
 * one holds about nine: the record's own time is the LAST entry, and the first
 * one is 0.32 s stale. A scan that read the first entry would be off by that
 * much, so the fixture makes the difference visible.
 *
 * `rawData` is the message's `raw_data`, which says whether the frame is valid
 * and holds the names the labeller gave. A stored line has it either at its
 * top level, beside the frame's own keys, or, with `envelope`, beside `match`
 * in the envelope the live stream sends.
 */
export function labelLine(o: {
  frameCount: number;
  t: number;
  actions?: object[];
  teamActions?: object[];
  rawData?: object;
  envelope?: boolean;
}): string {
  const frame = {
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
  };
  const rawData = o.rawData ? { raw_data: o.rawData } : {};
  return JSON.stringify(
    o.envelope
      ? { uuid: `m-${o.frameCount}`, timestamp: o.t, frame_id: o.frameCount, match: frame, ...rawData }
      : { ...frame, ...rawData }
  );
}

/** A human label as the labelling tool writes it into an export. */
export function human(actionType: string, extra: object = {}): object {
  return { action_type: actionType, action_origin: 'human', ...extra };
}
