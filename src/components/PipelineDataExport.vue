<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatByteSize } from '@/utils/byteSize';

/**
 * Export, in the editor's header: downloads the match's whole pipeline data
 * file, the JSONL the replay reads, exactly as it is in storage.
 *
 * The file runs to gigabytes, so the page never holds it: `start` asks for a
 * fresh link and hands it to the browser's own download manager, which saves
 * it straight to disk. The size is given up front, so a multi-gigabyte
 * download is never a surprise.
 *
 * An icon button like the header's others (library, shared links, share).
 */
const props = defineProps<{
  /** The file's size in bytes. */
  size: number;
  /** Gets a fresh link and starts the download. Rejects when it could not. */
  start: () => Promise<void>;
}>();

// While the link is on its way. A second press then would start a second
// download of the same gigabytes.
const busy = ref(false);

const size = computed(() => formatByteSize(props.size));

async function onClick() {
  if (busy.value) return;
  busy.value = true;
  try {
    await props.start();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button
    type="button"
    data-testid="pipeline-export"
    class="rounded p-1 text-gray-500 transition-colors hover:text-gray-900 disabled:cursor-progress dark:text-gray-400 dark:hover:text-gray-200"
    :disabled="busy"
    :aria-busy="busy ? 'true' : 'false'"
    :aria-label="`Export pipeline data, ${size}`"
    :title="`Export this match's full pipeline data (JSONL, ${size})`"
    @click="onClick"
  >
    <!-- The same 16 px box as the icon, so the header does not shift, and a
         ring about as heavy as the icons' 1.33 px strokes. -->
    <span
      v-if="busy"
      class="block h-4 w-4 p-0.5"
      aria-hidden="true"
    >
      <span
        class="block h-full w-full animate-spin rounded-full border-[1.5px] border-current border-t-transparent motion-reduce:animate-none"
      />
    </span>
    <svg
      v-else
      class="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
      />
    </svg>
  </button>
</template>
