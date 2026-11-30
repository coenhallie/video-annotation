// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import LabelsPanel from '@/components/LabelsPanel.vue';
import type { LabelsState, ListedLabel } from '@/composables/usePipelineLabels';

const LABELS: ListedLabel[] = [
  { key: '1', time: 10, text: 'Stop Play' },
  { key: '0', time: 62.5, text: 'EventType.THROW_IN' },
];

async function typeInto(input: HTMLInputElement | null | undefined, text: string) {
  if (!input) throw new Error('no search field');
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await nextTick();
}

let app: App | null = null;
let root: HTMLElement | null = null;

function mount(props: { state: LabelsState; labels?: ListedLabel[]; selectedKey?: string | null }) {
  root = document.createElement('div');
  document.body.appendChild(root);
  const selected: ListedLabel[] = [];
  let retries = 0;
  app = createApp({
    render: () =>
      h(LabelsPanel, {
        state: props.state,
        labels: props.labels ?? [],
        selectedKey: props.selectedKey ?? null,
        onSelect: (label: ListedLabel) => selected.push(label),
        onRetry: () => retries++,
      }),
  });
  app.mount(root);
  const el = root;
  return {
    selected,
    retries: () => retries,
    find: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    rows: () => [...el.querySelectorAll<HTMLElement>('[data-testid="label-row"]')],
  };
}

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = null;
  root = null;
});

describe('LabelsPanel', () => {
  it.each(['idle', 'loading', 'scanning'] as const)(
    'shows that it is finding the labels while %s',
    (state) => {
      const w = mount({ state });
      const scanning = w.find('labels-scanning');
      expect(scanning?.textContent?.trim()).toBe('Finding labels in this match…');
      expect(scanning?.querySelector('[data-testid="labels-spinner"]')).not.toBeNull();
      expect(w.rows()).toHaveLength(0);
    }
  );

  it('says so when the match has no human labels', () => {
    const w = mount({ state: 'ready', labels: [] });
    expect(w.find('labels-empty')?.textContent?.trim()).toBe('No human labels in this match.');
    expect(w.find('labels-scanning')).toBeNull();
  });

  it('offers to try again when the labels could not be found', () => {
    const w = mount({ state: 'failed' });
    const failed = w.find('labels-failed');
    expect(failed?.textContent).toContain('Could not find the labels for this match.');
    const button = failed?.querySelector('button');
    expect(button?.textContent?.trim()).toBe('Try again');
    button?.click();
    expect(w.retries()).toBe(1);
  });

  it('lists each label with its time on the replay clock and its text as exported', () => {
    const w = mount({ state: 'ready', labels: LABELS });
    const rows = w.rows();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('0:10');
    expect(rows[0]?.textContent).toContain('Stop Play');
    expect(rows[1]?.textContent).toContain('1:02');
    expect(rows[1]?.textContent).toContain('EventType.THROW_IN');
  });

  it('emits the label clicked', () => {
    const w = mount({ state: 'ready', labels: LABELS });
    w.rows()[1]?.click();
    expect(w.selected).toEqual([LABELS[1]]);
  });

  it('marks the selected label', () => {
    const w = mount({ state: 'ready', labels: LABELS, selectedKey: '0' });
    const [first, second] = w.rows();
    expect(first?.hasAttribute('aria-current')).toBe(false);
    expect(second?.getAttribute('aria-current')).toBe('true');
  });

  it('offers a search field once there are labels', () => {
    const w = mount({ state: 'ready', labels: LABELS });
    const input = w.find('labels-search') as HTMLInputElement | null;
    expect(input?.getAttribute('aria-label')).toBe('Search labels');
    expect(input?.getAttribute('placeholder')).toBe('Search labels…');
  });

  it.each([
    ['scanning', LABELS],
    ['failed', LABELS],
    ['ready', []],
  ] as const)('has no search field while %s with %j', (state, labels) => {
    const w = mount({ state, labels: [...labels] });
    expect(w.find('labels-search')).toBeNull();
  });

  it('lists only the labels that match, and says how many of all', async () => {
    const w = mount({ state: 'ready', labels: LABELS });
    await typeInto(w.find('labels-search') as HTMLInputElement, 'throw in');
    const rows = w.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('EventType.THROW_IN');
    expect(w.find('labels-count')?.textContent?.trim()).toBe('1 of 2');
    rows[0]?.click();
    expect(w.selected).toEqual([LABELS[1]]);
  });

  it('says so when no label matches', async () => {
    const w = mount({ state: 'ready', labels: LABELS });
    await typeInto(w.find('labels-search') as HTMLInputElement, 'penalty');
    expect(w.rows()).toHaveLength(0);
    expect(w.find('labels-no-match')?.textContent?.trim()).toBe('No labels match "penalty".');
    expect(w.find('labels-empty')).toBeNull();
  });

  it('clears the search with its clear button, and with Escape', async () => {
    const w = mount({ state: 'ready', labels: LABELS });
    const input = w.find('labels-search') as HTMLInputElement;
    expect(w.find('labels-search-clear')).toBeNull();

    await typeInto(input, 'corner');
    w.find('labels-search-clear')?.click();
    await nextTick();
    expect(input.value).toBe('');
    expect(w.rows()).toHaveLength(2);
    expect(w.find('labels-count')?.textContent?.trim()).toBe('2');

    await typeInto(input, 'corner');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(input.value).toBe('');
    expect(w.rows()).toHaveLength(2);
  });
});

