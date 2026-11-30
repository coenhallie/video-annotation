<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatByteSize } from '@/utils/byteSize';
import { TOOLBAR_PILL, TOOLBAR_PILL_IDLE } from './surfaceToolbar';

/**
 * Export, on the Pipeline output tab: downloads the match's whole pipeline
 * data file, the JSONL the replay reads, exactly as it is in storage.
 *
 * The file runs to gigabytes, so the page never holds it: `start` asks for a
 * fresh link and hands it to the browser's own download manager, which saves
 * it straight to disk. The size is given up front, so a multi-gigabyte
 * download is never a surprise.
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
    :class="[TOOLBAR_PILL, TOOLBAR_PILL_IDLE, 'disabled:cursor-progress max-sm:px-[7px]']"
    :disabled="busy"
    :aria-busy="busy ? 'true' : 'false'"
    :aria-label="`Export pipeline data, ${size}`"
    :title="`Download this match's full pipeline data (JSONL, ${size})`"
    @click="onClick"
  >
    <!--
      The arrow is drawn at cap height. Beside the word, both glyphs are
      lifted half a pixel: the capitals sit that far above the middle of
      their line box, and the glyph should line up with them, not with the
      box. Alone in the phone's circle, they sit in its middle.
    -->
    <span
      v-if="busy"
      class="h-2.5 w-2.5 shrink-0 sm:-translate-y-[0.5px] animate-spin rounded-full border border-white/25 border-t-white motion-reduce:animate-none"
      aria-hidden="true"
    />
    <svg
      v-else
      class="h-2.5 w-2.5 shrink-0 sm:-translate-y-[0.5px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.75"
      aria-hidden="true"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19.5h14"
      />
    </svg>
    <!--
      Icon only on a phone, in a circle (the 7 px padding above): with the
      word, the bar is wider than a 390 px screen and Export is cut off at
      its edge. The aria-label names it.
    -->
    <span class="sr-only sm:not-sr-only">Export</span>
  </button>
</template>
