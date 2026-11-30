<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatTime } from '@/utils/formatters';
import { filterLabels } from '@/utils/labelSearch';
import type { LabelsState, ListedLabel } from '@/composables/usePipelineLabels';

/**
 * The Labels tab: every human label in the match, on the replay's clock. A
 * click jumps the replay to just before the label and plays, so its animation
 * can be watched coming in (the editor does that, see playFromLabel).
 *
 * The first time a match is opened its export is scanned on the server, which
 * can take half a minute, so the panel says it is working until the list is in.
 */
const props = defineProps<{
  state: LabelsState;
  labels: readonly ListedLabel[];
  /** The label last clicked, kept marked until another is. */
  selectedKey: string | null;
}>();

const emit = defineEmits<{
  (e: 'select', label: ListedLabel): void;
  (e: 'retry'): void;
}>();

// Idle and loading are a moment long at most, and read the same to someone
// looking at the tab: the list is not there yet.
const finding = computed(
  () => props.state === 'idle' || props.state === 'loading' || props.state === 'scanning'
);

// A full match holds a couple of hundred labels, so the list can be narrowed
// to one kind. The search lives here, with the list it narrows: the panel is
// made again for every match, which starts each one with an empty search.
const query = ref('');
const searchRef = ref<HTMLInputElement | null>(null);
const shown = computed(() => filterLabels(props.labels, query.value));
const searching = computed(() => query.value.trim() !== '');

function clearSearch(): void {
  query.value = '';
  searchRef.value?.focus();
}
</script>

<template>
  <div class="flex h-full w-full flex-col overflow-hidden bg-white dark:bg-gray-900">
    <header class="flex shrink-0 items-baseline gap-2.5 px-4 pb-3 pt-4">
      <h2 class="text-[13px] font-semibold tracking-tight text-gray-900 dark:text-white">
        Labels
      </h2>
      <span
        v-if="state === 'ready'"
        data-testid="labels-count"
        class="font-mono text-[11px] text-gray-500 dark:text-gray-500"
      >
        {{ searching ? `${shown.length} of ${labels.length}` : labels.length }}
      </span>
    </header>

    <div
      v-if="state === 'ready' && labels.length > 0"
      class="relative shrink-0 px-4 pb-3"
    >
      <input
        ref="searchRef"
        v-model="query"
        type="search"
        data-testid="labels-search"
        aria-label="Search labels"
        placeholder="Search labels…"
        autocomplete="off"
        spellcheck="false"
        class="w-full rounded border border-gray-200 bg-transparent py-1.5 pl-2.5 pr-7 text-[12px] leading-snug text-gray-900 outline-none transition-colors placeholder:text-gray-400 focus:border-gray-400 dark:border-white/10 dark:text-gray-100 dark:placeholder:text-gray-500 dark:focus:border-white/25 [&::-webkit-search-cancel-button]:hidden"
        @keydown.esc="searching && (clearSearch(), $event.stopPropagation())"
      >
      <button
        v-if="query"
        type="button"
        data-testid="labels-search-clear"
        aria-label="Clear search"
        title="Clear search"
        class="absolute right-5 top-1/2 flex h-5 w-5 -translate-y-[calc(50%+6px)] items-center justify-center rounded text-gray-400 transition-colors hover:text-gray-700 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-gray-400 dark:text-gray-500 dark:hover:text-gray-200 dark:focus-visible:ring-white/40"
        @click="clearSearch"
      >
        <svg
          class="h-3 w-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          aria-hidden="true"
        >
          <path
            stroke-linecap="round"
            d="M6 6l12 12M18 6L6 18"
          />
        </svg>
      </button>
    </div>

    <div class="flex-1 overflow-y-auto px-4 pb-4">
      <p
        v-if="finding"
        data-testid="labels-scanning"
        role="status"
        class="flex items-center gap-2 text-[13px] text-gray-500 dark:text-gray-400"
      >
        <span
          data-testid="labels-spinner"
          aria-hidden="true"
          class="h-3 w-3 shrink-0 animate-spin rounded-full border border-gray-300 border-t-gray-600 motion-reduce:animate-none dark:border-white/20 dark:border-t-white/80"
        />
        Finding labels in this match…
      </p>

      <div
        v-else-if="state === 'failed'"
        data-testid="labels-failed"
        role="alert"
        class="flex flex-col items-start gap-3"
      >
        <p class="text-[13px] text-gray-500 dark:text-gray-400">
          Could not find the labels for this match.
        </p>
        <button
          type="button"
          class="rounded border border-gray-300 px-3 py-1 text-[11px] text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 dark:border-white/15 dark:text-gray-300 dark:hover:bg-white/5 dark:focus-visible:ring-white/40"
          @click="emit('retry')"
        >
          Try again
        </button>
      </div>

      <p
        v-else-if="labels.length === 0"
        data-testid="labels-empty"
        class="text-[13px] text-gray-500 dark:text-gray-400"
      >
        No human labels in this match.
      </p>

      <p
        v-else-if="shown.length === 0"
        data-testid="labels-no-match"
        class="text-[13px] text-gray-500 dark:text-gray-400"
      >
        No labels match "{{ query.trim() }}".
      </p>

      <ul
        v-else
        class="-mx-3 flex flex-col"
      >
        <li
          v-for="label in shown"
          :key="label.key"
        >
          <button
            type="button"
            data-testid="label-row"
            v-bind="label.key === selectedKey ? { 'aria-current': 'true' } : {}"
            :title="label.text"
            class="flex w-full items-baseline gap-3 rounded px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-400 dark:focus-visible:ring-white/40"
            :class="
              label.key === selectedKey
                ? 'bg-gray-100 dark:bg-white/[0.06]'
                : 'hover:bg-gray-50 dark:hover:bg-white/[0.03]'
            "
            @click="emit('select', label)"
          >
            <span
              class="w-14 shrink-0 font-mono text-[11px] tabular-nums tracking-wider text-gray-500 dark:text-gray-400"
            >
              {{ formatTime(label.time) }}
            </span>
            <span
              class="min-w-0 flex-1 truncate text-[13px]"
              :class="
                label.key === selectedKey
                  ? 'text-gray-900 dark:text-white'
                  : 'text-gray-700 dark:text-gray-200'
              "
            >
              {{ label.text }}
            </span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>
