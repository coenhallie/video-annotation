// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createApp, defineComponent, h } from 'vue';
import { createPinia } from 'pinia';
import EditorHeader from '@/components/EditorHeader.vue';

function mount(props: { signedIn: boolean; sharedVideo: boolean }) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp(
    defineComponent({
      setup: () => () =>
        h(
          EditorHeader,
          {
            user: props.signedIn ? ({ email: 'analyst@example.com' } as never) : null,
            isSharedVideo: props.sharedVideo,
            isSharedComparison: false,
            canShare: true,
            sharedContentPermissionText: 'View only',
          },
          { 'video-actions': () => h('button', { 'data-testid': 'video-action' }, 'Export') }
        ),
    })
  );
  // The theme toggle in the header keeps its choice in a store.
  app.use(createPinia());
  // The header's logo links home. No router here, so the link is a plain one.
  app.component(
    'RouterLink',
    defineComponent({ setup: (_, { slots }) => () => h('a', slots.default?.()) })
  );
  app.mount(root);
  return {
    root,
    unmount: () => {
      app.unmount();
      root.remove();
    },
  };
}

describe('EditorHeader video actions', () => {
  it('puts them in the action group, after Share, for a signed-in user', () => {
    const m = mount({ signedIn: true, sharedVideo: false });
    const action = m.root.querySelector('[data-testid="video-action"]')!;
    const share = m.root.querySelector('button[title="Share current video"]')!;
    expect(action).not.toBeNull();
    expect(action.parentElement).toBe(share.parentElement);
    expect(share.nextElementSibling).toBe(action);
    m.unmount();
  });

  it('leaves them out for someone viewing through a share link', () => {
    const m = mount({ signedIn: true, sharedVideo: true });
    expect(m.root.querySelector('[data-testid="video-action"]')).toBeNull();
    m.unmount();
  });
});
