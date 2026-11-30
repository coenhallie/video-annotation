/**
 * The pill buttons in the editor's surface tab bar (the slot in
 * EditorSurfaceTabs): the replay's Demo controls and its Export. Kept in one
 * place so the buttons side by side in that bar cannot drift apart.
 */
export const TOOLBAR_PILL =
  'flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[10px] font-semibold uppercase tracking-widest ring-1 transition-colors focus-visible:outline-none focus-visible:ring-white/60 motion-reduce:transition-none';

/** Greyed out, for a button that cannot be used on the frame on screen. */
export const TOOLBAR_PILL_UNAVAILABLE = 'disabled:cursor-not-allowed disabled:opacity-35';

/** At rest: neither pressed nor active. */
export const TOOLBAR_PILL_IDLE =
  'text-white/80 ring-white/10 hover:text-white enabled:hover:ring-white/30';
