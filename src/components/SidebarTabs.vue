<script setup lang="ts">
import type { SidebarTab } from '@/types/component-interfaces';

const props = defineProps<{
  modelValue: SidebarTab;
  /**
   * The tabs to show, in order. The editor decides: History is for signed-in
   * viewers who are not on a share link, Labels for a replay that has data.
   */
  tabs: SidebarTab[];
  /** Tabs whose panel is still fetching, marked with a spinner after the name. */
  busy?: SidebarTab[];
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', tab: SidebarTab): void;
}>();

const LABELS: Record<SidebarTab, string> = {
  annotations: 'Annotations',
  history: 'History',
  labels: 'Labels',
};

/**
 * Re-clicking the active tab is a no-op on purpose. Every emit reaches
 * ActivityTimeline's watcher and costs a refetch.
 */
const select = (tab: SidebarTab) => {
  if (tab === props.modelValue) return;
  emit('update:modelValue', tab);
};
</script>

<template>
  <!-- Deliberately not styled like EditorSurfaceTabs, which sits above the
       player on black and switches what the video area shows. Two tab bars on
       one screen that look identical read as one control. This one lives on the
       sidebar's own surface and uses the panel's border colour. -->
  <div
    role="tablist"
    aria-label="Sidebar panel"
    class="flex shrink-0 items-center gap-1 border-b border-gray-200 px-3 dark:border-white/10"
  >
    <button
      v-for="tab in tabs"
      :key="tab"
      type="button"
      role="tab"
      :data-testid="`sidebar-tab-${tab}`"
      :aria-selected="tab === modelValue ? 'true' : 'false'"
      v-bind="busy?.includes(tab) ? { 'aria-busy': 'true' } : {}"
      class="relative -mb-px flex items-center gap-1.5 border-b-2 px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.18em] transition-colors"
      :class="
        tab === modelValue
          ? 'border-gray-900 text-gray-900 dark:border-white dark:text-white'
          : 'border-transparent text-gray-500 hover:text-gray-900 dark:text-gray-500 dark:hover:text-gray-300'
      "
      @click="select(tab)"
    >
      {{ LABELS[tab] }}
      <!-- The labels can take half a minute the first time a match is opened,
           so the tab says it is working even from another tab. -->
      <span
        v-if="busy?.includes(tab)"
        :data-testid="`sidebar-tab-busy-${tab}`"
        aria-hidden="true"
        class="h-2 w-2 shrink-0 animate-spin rounded-full border border-current border-t-transparent motion-reduce:animate-none"
      />
    </button>
  </div>
</template>
