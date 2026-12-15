// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createApp, h } from 'vue';
import UpdateBanner from '@/components/UpdateBanner.vue';

function mountBanner(props: { visible: boolean; onRefresh?: () => void; onDismiss?: () => void }) {
  const host = document.createElement('div');
  const app = createApp({
    render: () => h(UpdateBanner, props),
  });
  app.mount(host);
  return { host, unmount: () => app.unmount() };
}

describe('UpdateBanner', () => {
  it('renders nothing when not visible', () => {
    const { host, unmount } = mountBanner({ visible: false });
    expect(host.querySelector('[role="status"]')).toBeNull();
    unmount();
  });

  it('shows the update notice and triggers refresh and dismiss callbacks', () => {
    const onRefresh = vi.fn<() => void>();
    const onDismiss = vi.fn<() => void>();
    const { host, unmount } = mountBanner({ visible: true, onRefresh, onDismiss });

    const status = host.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toContain('A new version is available');
    expect(status?.textContent).toContain('Refresh');

    const buttons = host.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    buttons[0]!.click();
    buttons[1]!.click();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    unmount();
  });
});
