import { scanExport, type ScanResult } from './scanExport';

/** A pipeline export, as the storage function's probe describes it. */
export interface DataObject {
  /** Presigned, valid for 900 s. Never stored or logged. */
  url: string;
  size: number;
  etag: string | null;
  acceptsRanges: boolean;
}

/**
 * Everything a scan reaches outside itself. The Netlify function builds these
 * from its environment (pipeline-labels-background.mts); tests and the local
 * stand-in build their own.
 */
export interface ScanDeps {
  isVisible(outputVideoId: string, authHeader: string | undefined): Promise<'allow' | 'deny' | 'error'>;
  presign(outputVideoId: string, authHeader: string | undefined): Promise<DataObject | null>;
  /** The new scanId, or null when a scan is running or the list is already there. */
  claim(pipelineId: string, size: number, etag: string | null): Promise<string | null>;
  finish(pipelineId: string, scanId: string, result: ScanResult): Promise<void>;
  fail(pipelineId: string, scanId: string, error: string): Promise<void>;
  fetch: typeof fetch;
}

export type ScanOutcome = 'invalid-id' | 'denied' | 'no-data' | 'already' | 'done' | 'failed';

/** The storage function's own allowlist (OUTPUT_VIDEO_ID in netlify/lib/pipelineStorage.cjs). */
const OUTPUT_VIDEO_ID = /^[A-Za-z0-9_-]+$/;
const MAX_ERROR_LENGTH = 300;

/**
 * What a failed scan stores. The row is readable by anyone who can see the
 * video, so a presigned URL, which would hand out the export for 15 minutes,
 * must never reach it.
 */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/https?:\/\/\S+/g, '<url>').slice(0, MAX_ERROR_LENGTH);
}

/**
 * Find the human labels in one pipeline export and store them: check the
 * caller may see the video, find the export, claim the scan, read the export
 * once, and store the list, or the failure, under that claim.
 *
 * The caller's visibility is checked exactly as the storage function checks it
 * before handing out the same export, so a scan exposes nothing that caller
 * could not already download.
 */
export async function runLabelScan(
  outputVideoId: string,
  authHeader: string | undefined,
  deps: ScanDeps
): Promise<ScanOutcome> {
  if (!OUTPUT_VIDEO_ID.test(outputVideoId)) return 'invalid-id';
  if ((await deps.isVisible(outputVideoId, authHeader)) !== 'allow') return 'denied';
  const claimed = await deps.presign(outputVideoId, authHeader);
  if (!claimed) return 'no-data';
  const scanId = await deps.claim(outputVideoId, claimed.size, claimed.etag);
  if (!scanId) return 'already';

  let current = claimed;
  try {
    const result = await scanExport({
      open: async (fromByte, retry) => {
        if (retry) {
          // The URL may have run out, and a fresh one costs one call.
          const fresh = await deps.presign(outputVideoId, authHeader);
          if (!fresh) throw new Error('The export is no longer there');
          // Resuming at a byte offset only makes sense in the same file.
          if (fresh.size !== claimed.size || (fresh.etag && claimed.etag && fresh.etag !== claimed.etag)) {
            throw new Error('The export changed while it was being read');
          }
          current = fresh;
        }
        if (fromByte > 0 && !current.acceptsRanges) {
          throw new Error('The export cannot be read from the middle, so the scan cannot resume');
        }
        const res = await deps.fetch(current.url, { headers: { Range: `bytes=${fromByte}-` } });
        // A 200 to the first read is the whole object, which is what was
        // asked for. A 200 to a resume would start the file over, and its
        // lines would be counted twice.
        const usable = res.status === 206 || (fromByte === 0 && res.status === 200);
        if (!usable || !res.body) throw new Error(`Reading the export answered ${res.status}`);
        return res.body;
      },
    });
    await deps.finish(outputVideoId, scanId, result);
    return 'done';
  } catch (err) {
    try {
      await deps.fail(outputVideoId, scanId, describe(err));
    } catch (failErr) {
      // Nothing is left to tell: the row stays `scanning` until the claim
      // goes stale at 16 minutes, when the next viewer starts a new scan.
      console.error('Could not record a failed label scan:', describe(failErr));
    }
    return 'failed';
  }
}
