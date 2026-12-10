import { parseRecord, type Team, type TrackerRecord } from '@coenhallie/match-tracker';

// A line of the export is read by the match tracker's own `parseRecord`, whole:
// the stored file holds the pipeline's messages, bare frames or the live
// socket's `{ match, raw_data }` envelopes, and the tracker reads from one what
// it reads from the same message on the live stream. Whether the frame is
// valid, and the names the labeller gave, are in the message's `raw_data`, so
// nothing is cut from a line before it is parsed. What comes back is the
// tracker's `TrackerRecord`: `t` from the LAST entry of the `frame_uuid`
// window, `frameCount`, the frame without `frame_uuid` and `raw_data` (its two
// largest fields, which nothing draws), and `validity` where the line says it.

function parseIsHome(value: unknown): boolean | null {
  if (value === 1 || value === true) return true;
  if (value === 0 || value === false) return false;
  if (typeof value !== 'string') return null;
  const word = value.trim().toLowerCase();
  return word === 'home' ? true : word === 'away' ? false : null;
}

/**
 * Whether `parseRecord` already had unambiguous `teams[].is_home` flags on this
 * frame. When it did, `team_id` 0 is already the home side and must not be
 * flipped a second time by a legacy video-level swap flag.
 */
function hasExplicitIsHome(teams: readonly Team[]): boolean {
  let has0 = false;
  let has1 = false;
  let home0: boolean | null = null;
  let home1: boolean | null = null;
  for (const team of teams) {
    if (team.team_id === 0) {
      has0 = true;
      home0 = parseIsHome(team.is_home);
    } else if (team.team_id === 1) {
      has1 = true;
      home1 = parseIsHome(team.is_home);
    }
  }
  if (has0 && has1) return home0 !== null && home1 !== null && home0 !== home1;
  if (has0) return home0 !== null;
  if (has1) return home1 !== null;
  return false;
}

/**
 * Swap `team_id` 0 and 1 (on teams and their players) for stored recordings
 * that predate `teams[].is_home` and wrote the away team into slot 0. No-op
 * when the frame already carries unambiguous `teams[].is_home`.
 */
export function swapRecordTeams(record: TrackerRecord): TrackerRecord {
  const rawTeams = record.frame.teams;
  if (!rawTeams || rawTeams.length === 0 || hasExplicitIsHome(rawTeams)) return record;
  const teams = rawTeams.map((team) => {
    if (team.team_id !== 0 && team.team_id !== 1) return team;
    const mapped = team.team_id === 0 ? 1 : 0;
    const players = (team.players ?? []).map((p) =>
      p.team_id === 0 || p.team_id === 1 ? { ...p, team_id: mapped } : p
    );
    return { ...team, team_id: mapped, players };
  });
  return { ...record, frame: { ...record.frame, teams } };
}

/** Whether a video's `metadata` flags its stored pipeline export as having swapped team IDs. */
export function shouldSwapPipelineTeams(metadata: unknown): boolean {
  return (
    typeof metadata === 'object' &&
    metadata !== null &&
    (metadata as Record<string, unknown>).swapPipelineTeams === true
  );
}

export interface ParseWindowOptions {
  startsAtBof: boolean;
  endsAtEof: boolean;
  /**
   * Swap `team_id` 0 and 1 on parsed records that lack explicit `teams[].is_home`.
   * Used for stored exports where the pipeline wrote the away team into slot 0.
   */
  swapTeams?: boolean;
}

/**
 * Parse a byte range into records.
 *
 * A range from the middle of the file starts and ends mid-record, and both
 * fragments have to go. The flags say which ends are real boundaries: without
 * `endsAtEof`, reading the tail of the file to find its last record silently
 * returns the second-to-last one instead.
 *
 * When `startsAtBof` is false, the caller MUST start the range at least one
 * byte BEFORE the intended record's first byte, so the leading fragment is
 * guaranteed to be a genuine partial (not a complete record).
 */
export function parseWindow(
  text: string,
  opts: ParseWindowOptions
): TrackerRecord[] {
  return parseWindowAt(text, opts).records;
}

/** A parsed range, with the positions that make it usable as byte bounds. */
export interface ParsedWindow {
  records: TrackerRecord[];
  /**
   * Where each record's line starts, as an index into the text. Taken from
   * the lines themselves rather than assumed from the first one, so a line
   * parseRecord rejected cannot shift every position after it.
   */
  offsets: number[];
  /**
   * Where the line after the last whole one starts: the start of the fragment
   * the range cut off, or the end of the text when the range reached EOF.
   * Reading on from here continues the file with nothing skipped or repeated.
   */
  next: number;
}

/** parseWindow, plus where in the text each record and the next one begin. */
export function parseWindowAt(
  text: string,
  opts: ParseWindowOptions
): ParsedWindow {
  const records: TrackerRecord[] = [];
  const offsets: number[] = [];
  // Without `endsAtEof` the text past its last newline is a partial record,
  // so the whole lines stop there. Reading through to the end of the text
  // instead silently returns the second-to-last record as the last one.
  const next = opts.endsAtEof ? text.length : text.lastIndexOf('\n') + 1;

  let pos = 0;
  if (!opts.startsAtBof) {
    const newline = text.indexOf('\n');
    if (newline < 0) return { records, offsets, next };
    pos = newline + 1;
  }

  while (pos < next) {
    const newline = text.indexOf('\n', pos);
    const lineEnd = newline < 0 ? text.length : newline;
    // Blank lines - a trailing newline at EOF among them - hold no record.
    const line = text.slice(pos, lineEnd).trim();
    if (line) {
      const parsed = parseRecord(line);
      if (parsed) {
        records.push(opts.swapTeams ? swapRecordTeams(parsed) : parsed);
        offsets.push(pos);
      }
    }
    pos = lineEnd + 1;
  }
  return { records, offsets, next };
}
