// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createApp, defineComponent, h, ref } from 'vue';
import SidebarTabs from '@/components/SidebarTabs.vue';
import type { SidebarTab } from '@/types/component-interfaces';

function mount(
  initial: SidebarTab,
  tabs: SidebarTab[] = ['annotations', 'history'],
  busy: SidebarTab[] = []
) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const model = ref<SidebarTab>(initial);
  const changes: SidebarTab[] = [];
  const app = createApp(
    defineComponent({
      setup: () => () =>
        h(SidebarTabs, {
          modelValue: model.value,
          tabs,
          busy,
          'onUpdate:modelValue': (v: SidebarTab) => {
            changes.push(v);
            model.value = v;
          },
        }),
    })
  );
  app.mount(root);
  return {
    changes,
    tab: (id: SidebarTab) =>
      root.querySelector<HTMLElement>(`[data-testid="sidebar-tab-${id}"]`),
    busy: (id: SidebarTab) =>
      root.querySelector<HTMLElement>(`[data-testid="sidebar-tab-busy-${id}"]`),
    all: () =>
      [...root.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) =>
        el.dataset.testid?.replace('sidebar-tab-', '')
      ),
    unmount: () => {
      app.unmount();
      root.remove();
    },
  };
}

describe('SidebarTabs', () => {
  it('renders both tabs', () => {
    const w = mount('annotations');
    expect(w.tab('annotations')).not.toBeNull();
    expect(w.tab('history')).not.toBeNull();
    w.unmount();
  });

  it('marks the active tab selected', () => {
    const w = mount('annotations');
    expect(w.tab('annotations')?.getAttribute('aria-selected')).toBe('true');
    expect(w.tab('history')?.getAttribute('aria-selected')).toBe('false');
    w.unmount();
  });

  it('emits when a different tab is clicked', () => {
    const w = mount('annotations');
    w.tab('history')?.click();
    expect(w.changes).toEqual(['history']);
    w.unmount();
  });

  // Every emit costs a refetch in ActivityTimeline's watcher.
  it('does not emit when the active tab is re-clicked', () => {
    const w = mount('annotations');
    w.tab('annotations')?.click();
    expect(w.changes).toEqual([]);
    w.unmount();
  });

  it('renders exactly the tabs it is given, in order', () => {
    const w = mount('annotations', ['annotations', 'labels']);
    expect(w.all()).toEqual(['annotations', 'labels']);
    expect(w.tab('labels')?.textContent?.trim()).toBe('Labels');
    w.unmount();
  });

  it('marks a busy tab with a spinner, and only that tab', () => {
    const w = mount('annotations', ['annotations', 'history', 'labels'], ['labels']);
    expect(w.busy('labels')).not.toBeNull();
    expect(w.tab('labels')?.getAttribute('aria-busy')).toBe('true');
    expect(w.busy('annotations')).toBeNull();
    expect(w.busy('history')).toBeNull();
    expect(w.tab('history')?.hasAttribute('aria-busy')).toBe(false);
    w.unmount();
  });
});
