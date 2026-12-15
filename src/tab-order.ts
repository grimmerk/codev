// Which switcher tabs are on screen, and where the tab keys go.
//
// Settings → General → "Projects tab" can take Projects out of the tab bar
// (docs/ui-overhaul-2026-12.md, "The Projects tab"). Hidden means: no button
// in the header, and Tab / ⌃Tab / ⌘[ / ⌘] pass it by. It stays one key away
// — ⌘1 and the palette's "Go to Projects" still open it — so hiding it costs
// nothing that cannot be undone from the keyboard.

export type SwitcherTab = 'projects' | 'sessions' | 'terminal';

/** localStorage key for the setting; absent means shown. */
export const SHOW_PROJECTS_TAB_KEY = 'codev.showProjectsTab';

/** Sent on window when Settings changes the setting (detail: boolean). */
export const SHOW_PROJECTS_TAB_EVENT = 'codev-show-projects-tab';

export const readShowProjectsTab = (storage: Pick<Storage, 'getItem'> | undefined): boolean => {
  try {
    return storage?.getItem(SHOW_PROJECTS_TAB_KEY) !== '0';
  } catch {
    return true;
  }
};

/** The tabs in the header, in order. */
export const visibleTabs = (showProjects: boolean): SwitcherTab[] =>
  showProjects ? ['projects', 'sessions', 'terminal'] : ['sessions', 'terminal'];

/** ⌃Tab / ⌘] (dir 1) and ⌘[ (dir -1): the next visible tab, wrapping. */
export const cycleTab = (current: SwitcherTab, dir: 1 | -1, showProjects: boolean): SwitcherTab => {
  const tabs = visibleTabs(showProjects);
  const idx = tabs.indexOf(current);
  // On a hidden tab (Projects opened with ⌘1): step from where it would sit.
  if (idx < 0) return dir === 1 ? tabs[0] : tabs[tabs.length - 1];
  return tabs[(idx + dir + tabs.length) % tabs.length];
};

/**
 * Plain Tab toggles Projects ↔ Sessions. With Projects hidden it does
 * nothing on Sessions (null), and from Projects it goes back to Sessions.
 */
export const toggleTab = (current: SwitcherTab, showProjects: boolean): SwitcherTab | null => {
  if (current === 'terminal') return null;
  if (current === 'projects') return 'sessions';
  return showProjects ? 'projects' : null;
};

/**
 * The tab a window opens on, and the tab to be on after the setting changes.
 * Projects with Projects hidden becomes Sessions, so a hidden tab is never the
 * first thing seen, and hiding Projects while on it leaves it.
 */
export const startTab = (requested: SwitcherTab, showProjects: boolean): SwitcherTab =>
  requested === 'projects' && !showProjects ? 'sessions' : requested;
