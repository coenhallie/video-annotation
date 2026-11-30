// @vitest-environment jsdom
//
// EditorView is far too large to mount in a unit test, so this covers the
// `activeSidebarPanel` derivation directly rather than the view itself. The
// expression here is a mirror of EditorView.vue's: the panel that actually
// renders is derived from the tabs available (`sidebarTabsFor`) and
// `sidebarTab`, not read from `sidebarTab` alone.
//
// The bug this guards against: when the chosen tab goes away while it is open
// (the user signs out on History, or leaves the Pipeline output tab on
// Labels), a bare `sidebarTab` read leaves that panel unmounted (its wrapper
// is `v-if` on the tab being available) while the annotations panel's
// `v-show` is still false - nothing renders. Deriving `activeSidebarPanel`
// from both means that combination can never be reached, even for one frame,
// without a watcher or reset.
import { describe, it, expect } from 'vitest';
import { ref, computed } from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SidebarTab } from '@/types/component-interfaces';
import { activePanelFor, sidebarTabsFor } from '@/utils/sidebarTabs';

describe('EditorView sidebar panel derivation', () => {
  it('falls back to annotations the instant the chosen tab goes, without touching the stored preference', () => {
    const signedIn = ref(true);
    const labelsAvailable = ref(true);
    const sidebarTab = ref<SidebarTab>('history');

    // Mirrors EditorView.vue's `sidebarTabs` and `activeSidebarPanel` computeds.
    const sidebarTabs = computed(() =>
      sidebarTabsFor({
        signedIn: signedIn.value,
        shared: false,
        labelsAvailable: labelsAvailable.value,
      })
    );
    const activeSidebarPanel = computed<SidebarTab>(() =>
      activePanelFor(sidebarTab.value, sidebarTabs.value)
    );

    expect(activeSidebarPanel.value).toBe('history');

    // e.g. the user signs out while the History tab is open.
    signedIn.value = false;

    // Must fall back immediately - a computed re-evaluates synchronously,
    // so there is no frame where this reads 'history' with nothing shown.
    expect(activeSidebarPanel.value).toBe('annotations');

    // The user's choice is preserved, not clobbered, so signing back in (or
    // otherwise regaining access) restores the tab they were on.
    expect(sidebarTab.value).toBe('history');
    signedIn.value = true;
    expect(activeSidebarPanel.value).toBe('history');

    // The same for Labels, which goes when the Pipeline output tab does.
    sidebarTab.value = 'labels';
    expect(activeSidebarPanel.value).toBe('labels');
    labelsAvailable.value = false;
    expect(activeSidebarPanel.value).toBe('annotations');
    labelsAvailable.value = true;
    expect(activeSidebarPanel.value).toBe('labels');
  });
});

// The computed above mirrors the intended behaviour but is decoupled from
// EditorView.vue's actual template - it would keep passing even if the real
// wrappers regressed to reading `sidebarTab` directly. This checks the
// template source itself, so it fails on exactly that regression: replacing
// `activeSidebarPanel` with a bare `sidebarTab` in either wrapper's
// `v-show`, or in `ActivityTimeline`'s `:active`.
describe('EditorView sidebar panel template bindings', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'src/views/EditorView.vue'),
    'utf-8'
  );

  // `\s+` between attributes rather than a single space: these assertions are
  // about the bindings, not about whether the formatter has wrapped the tag
  // across lines.
  it('drives the annotations wrapper from activeSidebarPanel', () => {
    const match = source.match(
      /<div\s+v-show="([^"]+)"\s+class="flex-1 overflow-hidden"\s*>\s*<AnnotationPanel/
    );
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe("activeSidebarPanel === 'annotations'");
  });

  it("drives the history wrapper and ActivityTimeline's active prop from activeSidebarPanel", () => {
    const match = source.match(
      /<div\s+v-if="sidebarTabs\.includes\('history'\)"\s+v-show="([^"]+)"\s+class="flex-1 overflow-hidden"\s*>\s*<ActivityTimeline[\s\S]*?:active="([^"]+)"/
    );
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe("activeSidebarPanel === 'history'");
    expect(match?.[2]).toBe("activeSidebarPanel === 'history'");
  });

  // The bar shows the panel that renders, not the stored choice: chosen Labels
  // and then leaving the Pipeline output tab shows Annotations, and the bar
  // must underline Annotations rather than nothing. A click still stores the
  // choice.
  it('drives the tab bar from activeSidebarPanel, storing a click in sidebarTab', () => {
    const match = source.match(/<SidebarTabs([\s\S]*?)\/>/);
    expect(match).not.toBeNull();
    const attrs = match?.[1] ?? '';
    expect(attrs).toMatch(/:model-value="activeSidebarPanel"/);
    expect(attrs).toMatch(/@update:model-value="sidebarTab = \$event"/);
    expect(attrs).not.toMatch(/v-model=/);
  });

  it('drives the labels wrapper from activeSidebarPanel', () => {
    const match = source.match(
      /<div\s+v-if="sidebarTabs\.includes\('labels'\)"\s+v-show="([^"]+)"\s+class="flex-1 overflow-hidden"\s*>\s*<LabelsPanel/
    );
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe("activeSidebarPanel === 'labels'");
  });
});
