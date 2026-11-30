// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createApp, defineComponent, h, nextTick } from 'vue';
import PipelineDataExport from '@/components/PipelineDataExport.vue';

/** A start whose outcome the test decides, after looking at the button mid-flight. */
function deferredStart() {
  const calls: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  const start = () =>
    new Promise<void>((resolve, reject) => {
      calls.push({ resolve, reject });
    });
  return { start, calls };
}

function mount(start: () => Promise<void>, size = 2_670_000_000) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const errors: unknown[] = [];
  const app = createApp(
    defineComponent({ setup: () => () => h(PipelineDataExport, { size, start }) })
  );
  app.config.errorHandler = (e) => void errors.push(e);
  app.mount(root);
  const button = root.querySelector<HTMLButtonElement>('[data-testid="pipeline-export"]')!;
  return {
    button,
    errors,
    unmount: () => {
      app.unmount();
      root.remove();
    },
  };
}

/** Lets a settled start's `finally` run and the DOM catch up. */
async function settle() {
  await Promise.resolve();
  await nextTick();
}

describe('PipelineDataExport', () => {
  it('says how big the download is before anyone starts it', () => {
    const m = mount(deferredStart().start);
    expect(m.button.title).toContain('2.67 GB');
    expect(m.button.getAttribute('aria-label')).toContain('2.67 GB');
    m.unmount();
  });

  it('starts one download per click, ignoring clicks while the link is fetched', async () => {
    const d = deferredStart();
    const m = mount(d.start);

    m.button.click();
    await nextTick();
    expect(m.button.disabled).toBe(true);
    expect(m.button.getAttribute('aria-busy')).toBe('true');
    m.button.click();
    expect(d.calls).toHaveLength(1);

    d.calls[0]!.resolve();
    await settle();
    expect(m.button.disabled).toBe(false);
    expect(m.button.getAttribute('aria-busy')).toBe('false');

    m.button.click();
    expect(d.calls).toHaveLength(2);
    m.unmount();
  });

  it('can be pressed again after a start that failed, and the failure is not swallowed', async () => {
    const d = deferredStart();
    const m = mount(d.start);

    m.button.click();
    d.calls[0]!.reject(new Error('Storage request failed'));
    await settle();
    await settle();

    expect(m.button.disabled).toBe(false);
    expect(m.errors).toHaveLength(1);
    m.unmount();
  });
});
