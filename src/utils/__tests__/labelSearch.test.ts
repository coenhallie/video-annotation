import { describe, it, expect } from 'vitest';
import { filterLabels } from '@/utils/labelSearch';
import type { ListedLabel } from '@/composables/usePipelineLabels';

const LABELS: ListedLabel[] = [
  { key: '0', time: 10, text: 'Stop Play' },
  { key: '1', time: 20, text: 'EventType.THROW_IN' },
  { key: '2', time: 30, text: 'Corner' },
  { key: '3', time: 40, text: 'Throw in' },
];

const texts = (q: string) => filterLabels(LABELS, q).map((l) => l.text);

describe('filterLabels', () => {
  it('keeps every label for an empty or blank search', () => {
    expect(filterLabels(LABELS, '')).toEqual(LABELS);
    expect(filterLabels(LABELS, '   ')).toEqual(LABELS);
  });

  it('ignores case', () => {
    expect(texts('CORNER')).toEqual(['Corner']);
  });

  it('finds a label however it is written, in order', () => {
    // The export writes the same label as `EventType.THROW_IN` or `Throw in`.
    for (const q of ['throw in', 'throwin', 'throw-in', 'THROW_IN']) {
      expect(texts(q)).toEqual(['EventType.THROW_IN', 'Throw in']);
    }
  });

  it('matches part of a label', () => {
    expect(texts('stop')).toEqual(['Stop Play']);
  });

  it('keeps nothing when nothing matches', () => {
    expect(filterLabels(LABELS, 'penalty')).toEqual([]);
  });
});
