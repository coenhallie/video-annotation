import type { SidebarTab } from '@/types/component-interfaces';

/**
 * The editor sidebar's tabs for this viewer and this moment.
 *
 * History is for signed-in viewers who are not on a share link: its RLS
 * policy is TO authenticated, so the feed would be empty for anyone else, and
 * an empty tab reads as a bug rather than as a permission.
 *
 * Labels is for anyone who can open the Pipeline output tab, share-link
 * viewers included, while that tab is showing a replay that has data. The
 * Pipeline output tab exists on every single-video project, plain uploads
 * included, so without the data condition most projects would show a Labels
 * tab with nothing behind it.
 */
export function sidebarTabsFor(o: {
  signedIn: boolean;
  shared: boolean;
  labelsAvailable: boolean;
}): SidebarTab[] {
  const tabs: SidebarTab[] = ['annotations'];
  if (o.signedIn && !o.shared) tabs.push('history');
  if (o.labelsAvailable) tabs.push('labels');
  return tabs;
}

/**
 * Which panel renders. The chosen tab is what the viewer picked; this is what
 * survives the tabs available now. Derived rather than written back, so the
 * choice comes back when its tab does (signing in again, returning to the
 * Pipeline output tab) and a blank sidebar cannot be rendered even for a
 * frame.
 */
export function activePanelFor(chosen: SidebarTab, available: readonly SidebarTab[]): SidebarTab {
  return available.includes(chosen) ? chosen : 'annotations';
}
