import { parseRecord } from '@coenhallie/match-tracker';
import { LabelRunCollector, type PipelineLabel } from './humanLabels';

/**
 * Where a scan reads the export from. `open` is called with the byte to start
 * at; `retry` is true on every call after the first, so a source can fetch a
 * fresh URL before reading on (a presigned URL lasts 900 s, and a slow scan
 * can outlive it).
 */
export interface ScanSource {
  open(fromByte: number, retry: boolean): Promise<ReadableStream<Uint8Array>>;
}

export interface ScanResult {
  /** `t` of the export's first record: the replay's clock starts there. */
  firstT: number;
  labels: PipelineLabel[];
}

const NEWLINE = 0x0a;
const DEFAULT_MAX_RETRIES = 5;
/**
 * A line is only worth parsing when it can hold a human label. Case-insensitive
 * because the origin test is: " Human " is one. A false positive (a player
 * called Human) costs one parse and changes nothing.
 */
const MAY_HOLD_HUMAN_LABEL = /human/i;

function concat(parts: Uint8Array[], last: Uint8Array): Uint8Array {
  if (parts.length === 0) return last;
  const total = parts.reduce((n, p) => n + p.length, last.length);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of [...parts, last]) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Read a whole export once, as a stream, and collect its human labels.
 *
 * Never holds the file: a real one is close to a gigabyte, so only the line
 * being read is kept. Lines are split on newline BYTES rather than decoded
 * text, which keeps the byte offset of the line in progress exact. That offset
 * is where a broken read resumes, and the partial line is thrown away and read
 * again whole, so a resume can neither skip nor repeat a record.
 *
 * A line is read by the match tracker's own `parseRecord`, whole, as the
 * replay reads it (frameWindow.ts), so a label is listed as the pitch plays it:
 * with the names the labeller gave, which are in the line's `raw_data`.
 *
 * The first line that is a record gives `firstT`, the same record the replay's
 * index starts its clock from (`buildIndex` reads it with the same parser), so
 * `t - firstT` is a label's time on the replay's clock. After it, a line is
 * parsed only when it may hold a human label: on a full match without
 * `raw_data` that is a few hundred lines out of over a hundred thousand. Where
 * every line's `raw_data` names the last human label before it, as the live
 * stream's does (`labels.last_human_label`), every line may, and is parsed.
 */
export async function scanExport(
  source: ScanSource,
  opts: { maxRetries?: number } = {}
): Promise<ScanResult> {
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const decoder = new TextDecoder();
  const collector = new LabelRunCollector();
  let firstT: number | null = null;
  /** Absolute byte the line in progress starts at. */
  let lineStart = 0;
  let retries = 0;

  const handleLine = (bytes: Uint8Array): void => {
    const text = decoder.decode(bytes).trim();
    // A blank line holds no record and sits between records, so it leaves
    // every run as it is.
    if (!text) return;
    if (firstT === null) {
      const record = parseRecord(text);
      if (record) firstT = record.t;
      collector.push(record);
      return;
    }
    collector.push(MAY_HOLD_HUMAN_LABEL.test(text) ? parseRecord(text) : null);
  };

  for (;;) {
    let pending: Uint8Array[] = [];
    try {
      const reader = (await source.open(lineStart, retries > 0)).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let from = 0;
        for (let i = value.indexOf(NEWLINE); i !== -1; i = value.indexOf(NEWLINE, from)) {
          const line = concat(pending, value.subarray(from, i));
          pending = [];
          handleLine(line);
          lineStart += line.length + 1;
          from = i + 1;
        }
        if (from < value.length) pending.push(value.slice(from));
      }
      // The last line of a file need not end in a newline.
      const rest = concat(pending, new Uint8Array(0));
      if (rest.length > 0) {
        handleLine(rest);
        lineStart += rest.length;
      }
      break;
    } catch (err) {
      // The budget is for the whole scan, not per position: a source that
      // keeps failing is not going to start working on the next byte.
      if (retries >= maxRetries) throw err;
      retries++;
    }
  }

  if (firstT === null) throw new Error('Pipeline data file holds no records');
  return { firstT, labels: collector.labels };
}
