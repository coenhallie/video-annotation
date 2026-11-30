import { describe, it, expect, vi } from 'vitest';
import { runLabelScan, type DataObject, type ScanDeps } from '../runLabelScan';
import { human, labelLine } from './labelFixture';

const ID = 'bc9ac890-942a-4052-9b55-25e38bf53d51';
const URL_1 = 'https://s3.example.com/export.jsonl?X-Amz-Signature=one';
const URL_2 = 'https://s3.example.com/export.jsonl?X-Amz-Signature=two';

const FILE =
  [
    labelLine({ frameCount: 457, t: 1208.4 }),
    labelLine({ frameCount: 458, t: 1208.44 }),
    labelLine({ frameCount: 459, t: 1212.0, actions: [human('Corner')] }),
    labelLine({ frameCount: 460, t: 1212.04 }),
  ].join('\n') + '\n';
const BYTES = new TextEncoder().encode(FILE);

function object(url = URL_1, over: Partial<DataObject> = {}): DataObject {
  return { url, size: BYTES.length, etag: '"e1"', acceptsRanges: true, ...over };
}

/** A body that serves `bytes`, erroring after `breakAfter` bytes when set. */
function body(bytes: Uint8Array, breakAfter?: number): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) {
        if (breakAfter !== undefined) controller.error(new Error(`reset while reading ${URL_1}`));
        else controller.close();
        return;
      }
      sent = true;
      controller.enqueue(breakAfter === undefined ? bytes : bytes.slice(0, breakAfter));
    },
  });
}

/**
 * Answers a ranged GET from the fixture file. `answers` overrides the status
 * (and lets the body break) per call, in call order.
 */
function rangedFetch(answers: Array<{ status?: number; breakAfter?: number }> = []) {
  let call = 0;
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const answer = answers[call++] ?? {};
    const range = (init?.headers as Record<string, string> | undefined)?.Range ?? '';
    const from = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
    const status = answer.status ?? 206;
    const slice = BYTES.slice(from);
    return {
      status,
      ok: status < 400,
      body: status < 400 ? body(slice, answer.breakAfter) : null,
    } as unknown as Response;
  });
}

function deps(over: Partial<ScanDeps> = {}): ScanDeps & { [K in keyof ScanDeps]: ReturnType<typeof vi.fn> } {
  return {
    isVisible: vi.fn(async () => 'allow' as const),
    presign: vi.fn(async () => object()),
    claim: vi.fn(async () => 'scan-1'),
    finish: vi.fn(async () => undefined),
    fail: vi.fn(async () => undefined),
    fetch: rangedFetch(),
    ...over,
  } as never;
}

describe('runLabelScan', () => {
  it('refuses an id that is not one, calling nothing', async () => {
    const d = deps();
    await expect(runLabelScan('../x', undefined, d)).resolves.toBe('invalid-id');
    expect(d.isVisible).not.toHaveBeenCalled();
    expect(d.presign).not.toHaveBeenCalled();
  });

  it.each(['deny', 'error'] as const)('stops at a %s from the visibility check', async (answer) => {
    const d = deps({ isVisible: vi.fn(async () => answer) });
    await expect(runLabelScan(ID, 'Bearer t', d)).resolves.toBe('denied');
    expect(d.isVisible).toHaveBeenCalledWith(ID, 'Bearer t');
    expect(d.presign).not.toHaveBeenCalled();
  });

  it('stops when there is no export', async () => {
    const d = deps({ presign: vi.fn(async () => null) });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('no-data');
    expect(d.claim).not.toHaveBeenCalled();
  });

  it('does nothing when the claim is refused', async () => {
    const d = deps({ claim: vi.fn(async () => null) });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('already');
    expect(d.claim).toHaveBeenCalledWith(ID, BYTES.length, '"e1"');
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('scans the export and stores the labels under its claim', async () => {
    const d = deps();
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('done');
    expect(d.fetch).toHaveBeenCalledWith(URL_1, { headers: { Range: 'bytes=0-' } });
    expect(d.finish).toHaveBeenCalledTimes(1);
    expect(d.finish).toHaveBeenCalledWith(ID, 'scan-1', {
      firstT: 1208.4,
      labels: [{ t: 1212.0, frameCount: 459, action: human('Corner') }],
    });
    expect(d.fail).not.toHaveBeenCalled();
  });

  it('accepts a whole-object answer to the first read', async () => {
    const d = deps({ fetch: rangedFetch([{ status: 200 }]) });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('done');
  });

  it('resumes a broken read from the start of its line, with a fresh URL', async () => {
    const breakAfter = 300;
    const d = deps({
      presign: vi.fn().mockResolvedValueOnce(object(URL_1)).mockResolvedValueOnce(object(URL_2)),
      fetch: rangedFetch([{ breakAfter }]),
    });
    await expect(runLabelScan(ID, 'Bearer t', d)).resolves.toBe('done');
    expect(d.presign).toHaveBeenCalledTimes(2);
    expect(d.presign).toHaveBeenLastCalledWith(ID, 'Bearer t');
    const lineStart = FILE.lastIndexOf('\n', breakAfter - 1) + 1;
    expect(d.fetch).toHaveBeenLastCalledWith(URL_2, {
      headers: { Range: `bytes=${lineStart}-` },
    });
    expect(d.finish).toHaveBeenCalledTimes(1);
  });

  it('does not take a whole-object answer to a resume', async () => {
    const d = deps({
      fetch: rangedFetch([{ breakAfter: 300 }, { status: 200 }, {}]),
    });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('done');
    // The 200 was refused and read again as a third, ranged, request.
    expect(d.fetch).toHaveBeenCalledTimes(3);
  });

  it('fails rather than resume in a different version of the export', async () => {
    const d = deps({
      presign: vi
        .fn()
        .mockResolvedValueOnce(object(URL_1))
        .mockResolvedValue(object(URL_2, { size: BYTES.length + 10 })),
      fetch: rangedFetch([{ breakAfter: 300 }]),
    });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('failed');
    expect(d.finish).not.toHaveBeenCalled();
    expect(String(d.fail.mock.calls[0]?.[2])).toContain('changed');
  });

  it('stores the failure without the URL in it', async () => {
    const d = deps({ fetch: rangedFetch(Array(6).fill({ breakAfter: 10 })) });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('failed');
    expect(d.finish).not.toHaveBeenCalled();
    expect(d.fail).toHaveBeenCalledTimes(1);
    const [id, scanId, message] = d.fail.mock.calls[0] as [string, string, string];
    expect([id, scanId]).toEqual([ID, 'scan-1']);
    expect(message).toContain('<url>');
    expect(message).not.toContain('s3.example.com');
    expect(message.length).toBeLessThanOrEqual(300);
  });

  it('records a failure to store the result as a failed scan', async () => {
    const d = deps({ finish: vi.fn(async () => { throw new Error('write refused'); }) });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('failed');
    expect(d.fail).toHaveBeenCalledWith(ID, 'scan-1', 'write refused');
  });

  it('still answers when recording the failure fails too', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deps({
      finish: vi.fn(async () => { throw new Error('write refused'); }),
      fail: vi.fn(async () => { throw new Error('still refused'); }),
    });
    await expect(runLabelScan(ID, undefined, d)).resolves.toBe('failed');
    expect(logged).toHaveBeenCalledWith('Could not record a failed label scan:', 'still refused');
    logged.mockRestore();
  });
});
