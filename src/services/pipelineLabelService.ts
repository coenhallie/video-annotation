import { getOptimizedSession, supabase } from '@/composables/useSupabase';
import type { LabelScanRow } from '@/composables/usePipelineLabels';

/**
 * The stored label list for one pipeline export, or null when it has never
 * been scanned. RLS lets whoever can see the video read it, share-link viewers
 * included. Throws on a query error.
 */
export async function fetchLabelScan(pipelineId: string): Promise<LabelScanRow | null> {
  const { data, error } = await supabase
    .from('pipeline_label_scans')
    .select('status, objectSize, startedAt, firstT, labels')
    .eq('pipelineId', pipelineId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Ask for a scan of the export. The background function answers 202 at once
 * and does its work after; whether it claimed a scan shows only in the row.
 * The caller's session goes along when there is one, as for the export itself
 * (AwsStorageService), and a signed-out share-link viewer asks without one.
 */
export async function requestLabelScan(pipelineId: string): Promise<void> {
  const session = await getOptimizedSession();
  const headers: Record<string, string> = {};
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  const res = await fetch(
    `/.netlify/functions/pipeline-labels-background?outputVideoId=${encodeURIComponent(pipelineId)}`,
    { method: 'POST', cache: 'no-store', headers }
  );
  if (!res.ok) throw new Error(`Asking for a label scan answered ${res.status}`);
}
