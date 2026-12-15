<script setup lang="ts">
defineProps<{
  visible: boolean;
}>();

const emit = defineEmits<{
  refresh: [];
  dismiss: [];
}>();
</script>

<template>
  <div
    v-if="visible"
    role="status"
    aria-live="polite"
    class="fixed right-4 bottom-4 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded border border-gray-200 bg-white px-3 py-2.5 shadow-lg dark:border-white/10 dark:bg-gray-900"
  >
    <span
      class="h-2 w-2 shrink-0 rounded-full bg-blue-500"
      aria-hidden="true"
    />
    <p class="text-[12px] font-medium text-gray-900 dark:text-white">
      A new version is available
    </p>
    <button
      type="button"
      class="shrink-0 cursor-pointer rounded bg-gray-900 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-gray-700 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-200"
      @click="emit('refresh')"
    >
      Refresh
    </button>
    <button
      type="button"
      aria-label="Dismiss"
      class="-my-0.5 shrink-0 cursor-pointer rounded p-1 text-gray-500 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200"
      @click="emit('dismiss')"
    >
      <svg
        class="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M18 6 6 18M6 6l12 12"
        />
      </svg>
    </button>
  </div>
</template>
