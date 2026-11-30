// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/composables/useSupabase', () => ({
  getOptimizedSession: vi.fn(async () => ({ access_token: 'tok' })),
}));

import { downloadPipelineData } from '@/services/pipelineDataExport';

const ID = 'bc9ac890-942a-4052-9b55-25e38bf53d51';
const FRESH = `https://bucket.s3.eu-west-2.amazonaws.com/pipeline-output/${ID}/data_hose.jsonl?X-Amz-Signature=fresh`;

/** The aws-storage function, answering with `status` and `payload`. */
function storageAnswers(status: number, payload: unknown) {
  const f = vi.fn(async (..._args: unknown[]) => ({
    ok: status < 400,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }));
  vi.stubGlobal('fetch', f);
  return f;
}

describe('downloadPipelineData', () => {
  let followed: string[];

  beforeEach(() => {
    followed = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      followed.push(this.href);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("asks for a fresh link to the match's data file and downloads that", async () => {
    const f = storageAnswers(200, { url: FRESH, size: 2_670_000_000, acceptsRanges: true });

    await downloadPipelineData(ID);

    const asked = String(f.mock.calls[0]?.[0]);
    expect(asked).toContain(`outputVideoId=${ID}`);
    expect(asked).toContain('kind=data');
    expect(followed).toEqual([FRESH]);
  });

  it('says so when the match has no data file any more, and starts nothing', async () => {
    storageAnswers(404, { error: 'Not found' });

    await expect(downloadPipelineData(ID)).rejects.toThrow(/no pipeline data/i);
    expect(followed).toEqual([]);
  });

  it('passes a storage failure on, and starts nothing', async () => {
    storageAnswers(502, { error: 'Storage request failed' });

    await expect(downloadPipelineData(ID)).rejects.toThrow('Storage request failed');
    expect(followed).toEqual([]);
  });
});
