import { describe, it, expect, vi, afterEach } from 'vitest';

type Storage = {
  probeObject(url: string): Promise<{ size: number; acceptsRanges: boolean; etag: string | null } | null>;
  storageUrl(lambdaBaseUrl: string, filepath: string): string;
};

async function load(): Promise<Storage> {
  return (await import('../../lib/pipelineStorage.cjs')) as unknown as Storage;
}

function probeAnswer(status: number, headers: Record<string, string>) {
  return vi.fn(async () => ({
    ok: status < 400,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pipelineStorage.probeObject', () => {
  it('reads the ETag of a ranged answer', async () => {
    vi.stubGlobal(
      'fetch',
      probeAnswer(206, { 'content-range': 'bytes 0-0/12345', etag: '"abc"' })
    );
    const { probeObject } = await load();
    await expect(probeObject('https://s3.example.com/x')).resolves.toEqual({
      size: 12345,
      acceptsRanges: true,
      etag: '"abc"',
    });
  });

  it('gives a null ETag when the answer has none', async () => {
    vi.stubGlobal('fetch', probeAnswer(206, { 'content-range': 'bytes 0-0/12345' }));
    const { probeObject } = await load();
    await expect(probeObject('https://s3.example.com/x')).resolves.toEqual({
      size: 12345,
      acceptsRanges: true,
      etag: null,
    });
  });

  it('reads the ETag of a whole-object answer too', async () => {
    vi.stubGlobal('fetch', probeAnswer(200, { 'content-length': '99', etag: '"w"' }));
    const { probeObject } = await load();
    await expect(probeObject('https://s3.example.com/x')).resolves.toEqual({
      size: 99,
      acceptsRanges: false,
      etag: '"w"',
    });
  });
});

describe('pipelineStorage.storageUrl', () => {
  it('encodes the whole path as one segment', async () => {
    const { storageUrl } = await load();
    expect(storageUrl('https://l', 'a/b c.jsonl')).toBe(
      'https://l/api/v1/storage/a%2Fb%20c.jsonl/no-redirect'
    );
  });
});
