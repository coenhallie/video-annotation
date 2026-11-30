import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { human, labelLine } from '../../../src/lib/pipelineLabels/__tests__/labelFixture';

type Event = { queryStringParameters?: Record<string, string> | null; headers?: Record<string, string> };
type Module = {
  handler: (event: Event) => Promise<{ statusCode: number }>;
  depsFromEnv: (env: Record<string, string | undefined>, fetchImpl: typeof fetch) => unknown;
};

async function load(): Promise<Module> {
  return (await import('../pipeline-labels-background.mts')) as unknown as Module;
}

const ID = 'bc9ac890-942a-4052-9b55-25e38bf53d51';
const SB = 'https://sb.example.com';
const LAMBDA = 'https://lambda.example.com';
const PRESIGNED = 'https://s3.example.com/data_hose.jsonl?sig=1';
const SCAN_ID = '11111111-2222-3333-4444-555555555555';

function fakeKey(role: string): string {
  const payload = Buffer.from(JSON.stringify({ role }), 'utf8').toString('base64url');
  return `header.${payload}.signature-${role}`;
}

const FILE = new TextEncoder().encode(
  [
    labelLine({ frameCount: 457, t: 1208.4 }),
    labelLine({ frameCount: 458, t: 1212.0, actions: [human('Corner')] }),
  ].join('\n') + '\n'
);

type Init = { method?: string; headers?: Record<string, string>; body?: string };

/** One fetch for everything the function reaches, answered by URL. */
function routedFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: Init) => {
    const url = String(input);
    if (url.startsWith(`${SB}/rest/v1/videos`)) {
      return { ok: true, status: 200, json: async () => [{ id: 'v1' }] };
    }
    if (url.startsWith(LAMBDA)) {
      return { ok: true, status: 200, text: async () => PRESIGNED };
    }
    if (url === PRESIGNED) {
      const range = init?.headers?.Range ?? '';
      if (range === 'bytes=0-0') {
        const headers: Record<string, string> = {
          'content-range': `bytes 0-0/${FILE.length}`,
          etag: '"e1"',
        };
        return { ok: true, status: 206, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null } };
      }
      return new Response(FILE, { status: 206 });
    }
    if (url === `${SB}/rest/v1/rpc/claim_pipeline_label_scan`) {
      return { ok: true, status: 200, json: async () => SCAN_ID };
    }
    if (url.startsWith(`${SB}/rest/v1/pipeline_label_scans`)) {
      return { ok: true, status: 204 };
    }
    throw new Error('unexpected fetch: ' + url);
  });
}

const callTo = (m: ReturnType<typeof routedFetch>, prefix: string) =>
  m.mock.calls.find((c) => String(c[0]).startsWith(prefix));

beforeEach(() => {
  process.env.SUPABASE_URL = SB;
  process.env.SUPABASE_ANON_KEY = fakeKey('anon');
  process.env.SUPABASE_SERVICE_ROLE_KEY = fakeKey('service_role');
  process.env.AWS_STORAGE_API_KEY = 'test-key';
  process.env.AWS_STORAGE_API_URL = LAMBDA;
  process.env.AWS_PIPELINE_DATA_KEY = 'pipeline-output/{id}/data_hose.jsonl';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('depsFromEnv', () => {
  it('is null without the service key', async () => {
    const { depsFromEnv } = await load();
    expect(depsFromEnv({ ...process.env, SUPABASE_SERVICE_ROLE_KEY: undefined }, fetch)).toBeNull();
  });

  it('is null when the service key is not a service-role key', async () => {
    const { depsFromEnv } = await load();
    expect(depsFromEnv({ ...process.env, SUPABASE_SERVICE_ROLE_KEY: fakeKey('anon') }, fetch)).toBeNull();
  });
});

describe('pipeline-labels-background', () => {
  it('scans and stores the labels, writing only with the service key', async () => {
    const fetchMock = routedFetch();
    vi.stubGlobal('fetch', fetchMock);
    const { handler } = await load();

    const res = await handler({
      queryStringParameters: { outputVideoId: ID },
      headers: { authorization: 'Bearer caller-token' },
    });
    expect(res).toEqual({ statusCode: 202 });

    // The caller's own credentials decide visibility.
    const visibility = callTo(fetchMock, `${SB}/rest/v1/videos`)?.[1] as Init;
    expect(visibility.headers?.authorization).toBe('Bearer caller-token');

    const service = fakeKey('service_role');
    const claim = callTo(fetchMock, `${SB}/rest/v1/rpc/claim_pipeline_label_scan`)?.[1] as Init;
    expect(claim.method).toBe('POST');
    expect(claim.headers?.apikey).toBe(service);
    expect(claim.headers?.Authorization).toBe(`Bearer ${service}`);
    expect(JSON.parse(String(claim.body))).toEqual({
      p_pipeline_id: ID,
      p_object_size: FILE.length,
      p_object_etag: '"e1"',
    });

    const finish = callTo(fetchMock, `${SB}/rest/v1/pipeline_label_scans`);
    expect(String(finish?.[0])).toBe(
      `${SB}/rest/v1/pipeline_label_scans?pipelineId=eq.${ID}&scanId=eq.${SCAN_ID}`
    );
    const finishInit = finish?.[1] as Init;
    expect(finishInit.method).toBe('PATCH');
    expect(finishInit.headers?.Authorization).toBe(`Bearer ${service}`);
    expect(finishInit.headers?.Prefer).toBe('return=minimal');
    const written = JSON.parse(String(finishInit.body));
    expect(written).toMatchObject({
      status: 'done',
      firstT: 1208.4,
      labels: [{ t: 1212.0, frameCount: 458, action: human('Corner') }],
    });
    expect(Date.parse(written.finishedAt)).not.toBeNaN();
  });

  it('answers 202 and reaches nothing when it is not configured', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = routedFetch();
    vi.stubGlobal('fetch', fetchMock);
    const { handler } = await load();

    const res = await handler({ queryStringParameters: { outputVideoId: ID }, headers: {} });

    expect(res).toEqual({ statusCode: 202 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalled();
  });

  it('answers 202 when the scan cannot even be claimed', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = routedFetch();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: Init) => {
      if (String(input).includes('/rpc/')) return { ok: false, status: 500 } as never;
      return (await routedFetch()(input, init)) as never;
    });
    vi.stubGlobal('fetch', fetchMock);
    const { handler } = await load();

    await expect(
      handler({ queryStringParameters: { outputVideoId: ID }, headers: {} })
    ).resolves.toEqual({ statusCode: 202 });
    expect(logged).toHaveBeenCalled();
  });
});
