// Netlify background function (the `-background` suffix): Netlify answers the
// caller 202 at once and runs this for up to 15 minutes.
//
// Reads a pipeline export whole, once per version of the file, and stores its
// human labels in public.pipeline_label_scans for the editor's Labels tab. The
// export runs to about 900 MB for a full match, which no browser should have
// to download for a list of a few hundred entries.
//
// Everything that decides anything lives in src/lib/pipelineLabels, where it is
// typechecked and tested. This file only wires the environment: the caller's
// visibility and the presigned URL exactly as aws-storage gets them (the
// helpers are shared, netlify/lib/pipelineStorage.cjs), and the writes, which
// go to PostgREST with the service role because nobody else may write that
// table.
//
// Design: docs/superpowers/specs/2026-11-30-replay-labels-list-design.md

import pipelineStorage from '../lib/pipelineStorage.cjs';
import { runLabelScan, type DataObject, type ScanDeps } from '../../src/lib/pipelineLabels/runLabelScan';
import type { ScanResult } from '../../src/lib/pipelineLabels/scanExport';

const { keyFor, storageUrl, extractUrl, probeObject, headerValue, keyRole, checkVisibility } =
  pipelineStorage;

type Env = Record<string, string | undefined>;
interface ScanEvent {
  queryStringParameters?: Record<string, string | undefined> | null;
  headers?: Record<string, string | undefined>;
}

/**
 * The scan's dependencies from this deployment's environment, or null when a
 * variable is missing or a key is the wrong kind.
 *
 * SUPABASE_SERVICE_ROLE_KEY is this function's alone: aws-storage refuses a
 * service-role key on purpose, because a forwarded caller token must decide
 * what that function serves. Here it is the other way round: the caller's
 * token still decides visibility (through SUPABASE_ANON_KEY, as there), and
 * the service key only writes the result.
 */
export function depsFromEnv(env: Env, fetchImpl: typeof fetch): ScanDeps | null {
  const supabaseUrl = env.SUPABASE_URL;
  const anonKey = env.SUPABASE_ANON_KEY;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const lambdaKey = env.AWS_STORAGE_API_KEY;
  const lambdaUrl = env.AWS_STORAGE_API_URL;
  if (!supabaseUrl || !anonKey || !serviceKey || !lambdaKey || !lambdaUrl) return null;
  if (keyRole(anonKey) !== 'anon' || keyRole(serviceKey) !== 'service_role') return null;

  const asService = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };

  async function write(pipelineId: string, scanId: string, fields: object): Promise<void> {
    const res = await fetchImpl(
      `${supabaseUrl}/rest/v1/pipeline_label_scans?pipelineId=eq.${encodeURIComponent(pipelineId)}&scanId=eq.${encodeURIComponent(scanId)}`,
      {
        method: 'PATCH',
        headers: { ...asService, Prefer: 'return=minimal' },
        body: JSON.stringify({ ...fields, finishedAt: new Date().toISOString() }),
      }
    );
    if (!res.ok) throw new Error(`Storing the scan answered ${res.status}`);
  }

  return {
    isVisible: (outputVideoId, authHeader) =>
      checkVisibility(outputVideoId, supabaseUrl, anonKey, authHeader),

    async presign(outputVideoId): Promise<DataObject | null> {
      const filepath = keyFor('data', outputVideoId);
      if (!filepath) return null;
      const res = await fetchImpl(storageUrl(lambdaUrl, filepath), {
        headers: { 'x-api-key': lambdaKey },
      });
      if (!res.ok) return null;
      const url = extractUrl(await res.text());
      if (!url) return null;
      const probe = await probeObject(url);
      return probe ? { url, ...probe } : null;
    },

    async claim(pipelineId, size, etag) {
      const res = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/claim_pipeline_label_scan`, {
        method: 'POST',
        headers: asService,
        body: JSON.stringify({
          p_pipeline_id: pipelineId,
          p_object_size: size,
          p_object_etag: etag,
        }),
      });
      if (!res.ok) throw new Error(`Claiming the scan answered ${res.status}`);
      const scanId: unknown = await res.json();
      return typeof scanId === 'string' ? scanId : null;
    },

    finish: (pipelineId, scanId, result: ScanResult) =>
      write(pipelineId, scanId, { status: 'done', firstT: result.firstT, labels: result.labels }),

    fail: (pipelineId, scanId, error) => write(pipelineId, scanId, { status: 'failed', error }),

    fetch: fetchImpl,
  };
}

/**
 * The handler, with where its dependencies come from left open, so a local
 * stand-in can run the very same code with a presign of its own.
 *
 * It always answers 202: Netlify has already answered the caller that by the
 * time a background function runs, and discards what it returns. A refusal is
 * therefore silent to the browser, which gives up on its own when no scan
 * shows up (usePipelineLabels).
 */
export function createHandler(makeDeps: () => ScanDeps | null) {
  return async (event: ScanEvent): Promise<{ statusCode: number }> => {
    const deps = makeDeps();
    if (!deps) {
      console.error(
        'pipeline-labels-background is not configured: it needs SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (a service-role key), AWS_STORAGE_API_KEY and AWS_STORAGE_API_URL.'
      );
      return { statusCode: 202 };
    }
    const outputVideoId = event.queryStringParameters?.outputVideoId ?? '';
    const authHeader: string | undefined = headerValue(event.headers, 'authorization');
    try {
      const outcome = await runLabelScan(outputVideoId, authHeader, deps);
      console.log(`Label scan ${outputVideoId}: ${outcome}`);
    } catch (err) {
      // Before the claim, or while claiming: nothing was written to record it.
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Label scan ${outputVideoId} stopped:`, message.replace(/https?:\/\/\S+/g, '<url>'));
    }
    return { statusCode: 202 };
  };
}

export const handler = createHandler(() => depsFromEnv(process.env, fetch));
