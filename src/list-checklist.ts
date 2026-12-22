/**
 * The reopen checklist of a saved list being viewed — an ordinary saved list
 * and an auto backup alike (docs/session-auto-backup-design.md, "The
 * checklist"). Pure: the renderer keeps one set of UNTICKED session ids and
 * everything on screen (the box on each row, the counts line, the open
 * button) and everything sent to the main process is derived here from it.
 *
 * Unticked rather than ticked, so that a list starts with every member ticked
 * and "open the whole list" costs what it always did.
 *
 * Used by: `switcher-ui.tsx`.
 */

import { isImeKey, KeyLike } from './reply-sender';

interface Member {
  sessionId: string;
}

export interface ChecklistFacts<M extends Member> {
  members: M[];
  unticked: ReadonlySet<string>;
  isRunning: (m: M) => boolean;
  /** Its transcript is gone (session-expired.ts): sent, but skipped by main. */
  isExpired: (m: M) => boolean;
  /** Session ids of the rows on screen: a search or a folded project hides the rest. */
  shownIds: ReadonlySet<string>;
}

export interface Checklist<M extends Member> {
  /** Members with a box: the ones not running. */
  tickableIds: Set<string>;
  tickedIds: Set<string>;
  /** What the button sends, in list order: every ticked member, on screen or not. */
  toOpen: M[];
  /** How many of `toOpen` can open: what the button's number says. */
  openCount: number;
  /** The rest of `toOpen`: main skips them and says so. */
  expiredCount: number;
  /** Ticked members whose row is not on screen; they are part of `toOpen`. */
  hiddenTicked: number;
  /** Some box is off screen: all / none then act on the rows shown. */
  partlyShown: boolean;
}

export const buildChecklist = <M extends Member>({
  members,
  unticked,
  isRunning,
  isExpired,
  shownIds,
}: ChecklistFacts<M>): Checklist<M> => {
  const tickable = members.filter((m) => !isRunning(m));
  const toOpen = tickable.filter((m) => !unticked.has(m.sessionId));
  const expiredCount = toOpen.filter(isExpired).length;
  return {
    tickableIds: new Set(tickable.map((m) => m.sessionId)),
    tickedIds: new Set(toOpen.map((m) => m.sessionId)),
    toOpen,
    openCount: toOpen.length - expiredCount,
    expiredCount,
    hiddenTicked: toOpen.filter((m) => !shownIds.has(m.sessionId)).length,
    partlyShown: tickable.some((m) => !shownIds.has(m.sessionId)),
  };
};

export const toggleTick = (
  unticked: ReadonlySet<string>,
  id: string,
): Set<string> => {
  const next = new Set(unticked);
  if (!next.delete(id)) next.add(id);
  return next;
};

/**
 * The `all` / `none` chips. While some boxes are off screen they change only
 * the rows shown, so a search can tick one group of a list without touching
 * the rest. Running members are included although they have no box: after
 * `none`, a session that ends must not come back ticked and join the next
 * open unasked.
 */
export const setAllTicks = <M extends Member>(
  {
    members,
    unticked,
    shownIds,
  }: Pick<ChecklistFacts<M>, 'members' | 'unticked' | 'shownIds'>,
  partlyShown: boolean,
  ticked: boolean,
): Set<string> => {
  const next = new Set(unticked);
  for (const { sessionId } of members) {
    if (partlyShown && !shownIds.has(sessionId)) continue;
    if (ticked) next.delete(sessionId);
    else next.add(sessionId);
  }
  return next;
};

/**
 * What a first press of the open button arms: this list and exactly these
 * members. The second press opens only while the key is still the same.
 */
export const openSetKey = (
  listId: string,
  c: Pick<Checklist<Member>, 'toOpen'>,
): string => JSON.stringify([listId, ...c.toOpen.map((m) => m.sessionId)]);

/** The open button's text; `idle` when a press can open nothing. */
export const openButtonState = (
  c: Pick<Checklist<Member>, 'tickableIds' | 'toOpen' | 'openCount'>,
  {
    opening,
    armed,
    projected,
  }: { opening: boolean; armed: boolean; projected: string },
): { label: string; idle: boolean } => {
  if (opening) return { label: 'opening…', idle: true };
  if (c.tickableIds.size === 0) return { label: 'all running', idle: true };
  if (c.toOpen.length === 0) return { label: 'none ticked', idle: true };
  if (c.openCount === 0) return { label: 'only expired ticked', idle: true };
  return {
    label: armed
      ? `open ${c.openCount} · ~${projected}?`
      : `▶ open ${c.openCount}`,
    idle: false,
  };
};

/** The counts line above the rows. */
export const checklistSummary = (
  c: Pick<
    Checklist<Member>,
    'tickableIds' | 'toOpen' | 'hiddenTicked' | 'expiredCount'
  >,
): string =>
  [
    `Ticked ${c.toOpen.length} of ${c.tickableIds.size} not running`,
    c.hiddenTicked > 0 ? `includes ${c.hiddenTicked} not shown` : '',
    c.expiredCount > 0 ? `${c.expiredCount} expired, will be skipped` : '',
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * `⌥X` in the search box: tick / untick the highlighted row. With ⌥ held no
 * letter is typed, so it works with text in the box too. Read from the
 * physical key, as ⌥R is: macOS reports `key` as `≈`.
 */
export const isTickKey = (e: KeyLike): boolean =>
  e.altKey &&
  !e.metaKey &&
  !e.ctrlKey &&
  !e.shiftKey &&
  !isImeKey(e) &&
  e.code === 'KeyX';
