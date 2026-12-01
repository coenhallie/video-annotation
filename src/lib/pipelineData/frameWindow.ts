import { parseRecord, type TrackerRecord } from '@coenhallie/match-tracker';

// A line of the export is read by the match tracker's own `parseRecord`, whole:
// the stored file holds the pipeline's messages, bare frames or the live
// socket's `{ match, raw_data }` envelopes, and the tracker reads from one what
// it reads from the same message on the live stream. Whether the frame is
// valid, and the names the labeller gave, are in the message's `raw_data`, so
// nothing is cut from a line before it is parsed. What comes back is the
// tracker's `TrackerRecord`: `t` from the LAST entry of the `frame_uuid`
// window, `frameCount`, the frame without `frame_uuid` and `raw_data` (its two
// largest fields, which nothing draws), and `validity` where the line says it.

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
  opts: { startsAtBof: boolean; endsAtEof: boolean }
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
  opts: { startsAtBof: boolean; endsAtEof: boolean }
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
      const record = parseRecord(line);
      if (record) {
        records.push(record);
        offsets.push(pos);
      }
    }
    pos = lineEnd + 1;
  }
  return { records, offsets, next };
}
