import { describe, it, expect } from 'vitest';
import { activePanelFor, sidebarTabsFor } from '@/utils/sidebarTabs';

describe('sidebarTabsFor', () => {
  it('gives a signed-in viewer every tab, Labels when the replay has data', () => {
    expect(sidebarTabsFor({ signedIn: true, shared: false, labelsAvailable: true })).toEqual([
      'annotations',
      'history',
      'labels',
    ]);
  });

  it('gives a share-link viewer Labels but not History', () => {
    expect(sidebarTabsFor({ signedIn: false, shared: true, labelsAvailable: true })).toEqual([
      'annotations',
      'labels',
    ]);
    expect(sidebarTabsFor({ signedIn: true, shared: true, labelsAvailable: true })).toEqual([
      'annotations',
      'labels',
    ]);
  });

  it('leaves only Annotations for a share-link viewer without labels', () => {
    expect(sidebarTabsFor({ signedIn: false, shared: true, labelsAvailable: false })).toEqual([
      'annotations',
    ]);
  });

  it('gives no Labels tab when the replay has no data', () => {
    expect(sidebarTabsFor({ signedIn: true, shared: false, labelsAvailable: false })).toEqual([
      'annotations',
      'history',
    ]);
  });
});

describe('activePanelFor', () => {
  it('shows the chosen panel while its tab is there', () => {
    expect(activePanelFor('labels', ['annotations', 'labels'])).toBe('labels');
  });

  it('falls back to Annotations when the chosen tab is gone', () => {
    expect(activePanelFor('labels', ['annotations', 'history'])).toBe('annotations');
    expect(activePanelFor('history', ['annotations'])).toBe('annotations');
  });
});
