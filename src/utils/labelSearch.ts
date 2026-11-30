import type { ListedLabel } from '@/composables/usePipelineLabels';

/**
 * A label's text reduced to what a search compares: lower case, with spaces,
 * underscores, dots and dashes dropped. The export writes one label several
 * ways (`EventType.THROW_IN`, `Throw in`), and someone searching types it a
 * few more (`throw in`, `throw-in`, `throwin`); reduced, they all agree.
 */
function compact(text: string): string {
  return text.toLowerCase().replace(/[\s_.-]+/g, '');
}

/** The labels whose text holds the search, in their order. A blank search keeps them all. */
export function filterLabels(labels: readonly ListedLabel[], query: string): ListedLabel[] {
  const wanted = compact(query);
  if (!wanted) return [...labels];
  return labels.filter((label) => compact(label.text).includes(wanted));
}
