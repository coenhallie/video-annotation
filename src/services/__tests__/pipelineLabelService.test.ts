import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const from = vi.fn();
const getOptimizedSession = vi.fn();

vi.mock('@/composables/useSupabase', () => ({
  supabase: { from },
  getOptimizedSession: () => getOptimizedSession(),
}));

const load = async () => await import('@/services/pipelineLabelService');

/** Terminal builder for .select().eq().maybeSingle() */
function scanQuery(result: { data: unknown; error: unknown }) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(() => Promise.resolve(result));
  return builder;
}

const ROW = {
  status: 'done',
  objectSize: 893,
  startedAt: '2026-11-30T09:00:00Z',
  firstT: 1000,
  labels: [],
};

beforeEach(() => {
  from.mockReset();
  getOptimizedSession.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchLabelScan', () => {
  it('reads the row for one export', async () => {
    const q = scanQuery({ data: ROW, error: null });
    from.mockReturnValue(q);
    const { fetchLabelScan } = await load();

    await expect(fetchLabelScan('pipe-1')).resolves.toEqual(ROW);
    expect(from).toHaveBeenCalledWith('pipeline_label_scans');
    expect(q.select).toHaveBeenCalledWith('status, objectSize, startedAt, firstT, labels');
    expect(q.eq).toHaveBeenCalledWith('pipelineId', 'pipe-1');
  });

  it('gives null when there is no row', async () => {
    from.mockReturnValue(scanQuery({ data: null, error: null }));
    const { fetchLabelScan } = await load();
    await expect(fetchLabelScan('pipe-1')).resolves.toBeNull();
  });

  it('throws on a query error', async () => {
    from.mockReturnValue(scanQuery({ data: null, error: { message: 'boom' } }));
    const { fetchLabelScan } = await load();
    await expect(fetchLabelScan('pipe-1')).rejects.toThrow('boom');
  });
});

describe('requestLabelScan', () => {
  it('asks the background function, with the session when there is one', async () => {
    getOptimizedSession.mockResolvedValue({ access_token: 'tok' });
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { requestLabelScan } = await load();

    await requestLabelScan('pipe 1');

    expect(fetchMock).toHaveBeenCalledWith(
      '/.netlify/functions/pipeline-labels-background?outputVideoId=pipe%201',
      { method: 'POST', cache: 'no-store', headers: { Authorization: 'Bearer tok' } }
    );
  });

  it('asks without credentials for a signed-out viewer', async () => {
    getOptimizedSession.mockResolvedValue(null);
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { requestLabelScan } = await load();

    await requestLabelScan('pipe-1');

    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), {
      method: 'POST',
      cache: 'no-store',
      headers: {},
    });
  });

  it('throws when the function does not take the request', async () => {
    getOptimizedSession.mockResolvedValue(null);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    const { requestLabelScan } = await load();
    await expect(requestLabelScan('pipe-1')).rejects.toThrow('404');
  });
});
