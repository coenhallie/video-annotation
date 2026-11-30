import { readonly, ref, watch, type Ref } from 'vue';

/**
 * The size of the open match's pipeline data file, for Export in the editor's
 * header: null until it is known, and null for a video without one.
 *
 * Looked up once per match while `enabled`, whichever tab is open, so the
 * header knows before the replay has ever been opened. An answer about a match
 * the editor has since left is dropped.
 */
export function usePipelineExportSize(opts: {
  /** The match's pipeline id, or null for a video that is not a match. */
  pipelineId: Ref<string | null>;
  /** Whether anyone here may export: false keeps it from asking at all. */
  enabled: Ref<boolean>;
  /** Null when the match has no data file. */
  lookup: (pipelineId: string) => Promise<{ size: number } | null>;
}): Readonly<Ref<number | null>> {
  const size = ref<number | null>(null);
  // Which lookup is the current one. A newer one, or leaving the match,
  // makes an older one's answer stale.
  let latest = 0;

  watch(
    [opts.pipelineId, opts.enabled],
    ([id, enabled]) => {
      const mine = ++latest;
      size.value = null;
      if (!id || !enabled) return;
      opts.lookup(id).then(
        (source) => {
          if (mine === latest) size.value = source?.size ?? null;
        },
        () => {
          // No button rather than an error: the Pipeline output tab says what
          // is wrong with the data when it is opened.
        }
      );
    },
    { immediate: true }
  );

  return readonly(size);
}
