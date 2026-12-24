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

import type { MemberLoop } from './member-loops';
import { isImeKey, KeyLike } from './reply-sender';
import { formatRelativeTime } from './switcher/format';

interface Member {
  sessionId: string;
}

export interface ChecklistFacts<M extends Member> {
  members: M[];
  unticked: ReadonlySet<string>;
  isRunning: (m: M) => boolean;
  /** Its transcript is gone (session-expired.ts): sent, but skipped by main. */
  isExpired: (m: M) => boolean;
  /** The stopped `/loop …` a reopen may start again (member-loops.ts), if any. */
  loopOf: (m: M) => string | undefined;
  /** Session ids of the rows on screen: a search or a folded project hides the rest. */
  shownIds: ReadonlySet<string>;
}

/** A loop that a reopen starts again, by the command the person sees. */
export interface LoopToRestart {
  sessionId: string;
  command: string;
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
  /** Ticked members that can open and whose loop can be restarted with them. */
  loops: LoopToRestart[];
  /** Some box, ticked or not, has such a loop: the restart switch is shown. */
  anyLoop: boolean;
}

export const buildChecklist = <M extends Member>({
  members,
  unticked,
  isRunning,
  isExpired,
  loopOf,
  shownIds,
}: ChecklistFacts<M>): Checklist<M> => {
  const tickable = members.filter((m) => !isRunning(m));
  const toOpen = tickable.filter((m) => !unticked.has(m.sessionId));
  const expiredCount = toOpen.filter(isExpired).length;
  const loopsOf = (ms: M[]): LoopToRestart[] =>
    ms.flatMap((m) => {
      const command = isExpired(m) ? undefined : loopOf(m);
      return command ? [{ sessionId: m.sessionId, command }] : [];
    });
  return {
    tickableIds: new Set(tickable.map((m) => m.sessionId)),
    tickedIds: new Set(toOpen.map((m) => m.sessionId)),
    toOpen,
    openCount: toOpen.length - expiredCount,
    expiredCount,
    hiddenTicked: toOpen.filter((m) => !shownIds.has(m.sessionId)).length,
    partlyShown: tickable.some((m) => !shownIds.has(m.sessionId)),
    loops: loopsOf(toOpen),
    anyLoop: loopsOf(tickable).length > 0,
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
 * What a first press of the open button arms: this list, exactly these
 * members, and exactly the loops, by command, that start with them (`loops`:
 * none while the switch is off). The second press opens only while the key is still the
 * same, so a loop is never started by a press that did not announce it.
 */
export const openSetKey = (
  listId: string,
  c: Pick<Checklist<Member>, 'toOpen'>,
  loops: readonly LoopToRestart[],
): string =>
  JSON.stringify([
    listId,
    c.toOpen.map((m) => m.sessionId),
    loops.map((l) => [l.sessionId, l.command]),
  ]);

const loopsWord = (n: number): string => `${n} loop${n === 1 ? '' : 's'}`;

/** The open button's text; `idle` when a press can open nothing. */
export const openButtonState = (
  c: Pick<Checklist<Member>, 'tickableIds' | 'toOpen' | 'openCount'>,
  {
    opening,
    armed,
    projected,
    loops,
  }: {
    opening: boolean;
    armed: boolean;
    projected: string;
    /** How many loops start with them; 0 while the switch is off. */
    loops: number;
  },
): { label: string; idle: boolean } => {
  if (opening) return { label: 'opening…', idle: true };
  if (c.tickableIds.size === 0) return { label: 'all running', idle: true };
  if (c.toOpen.length === 0) return { label: 'none ticked', idle: true };
  if (c.openCount === 0) return { label: 'only expired ticked', idle: true };
  const what = `${c.openCount}${loops > 0 ? ` + ${loopsWord(loops)}` : ''}`;
  return {
    label: armed ? `open ${what} · ~${projected}?` : `▶ open ${what}`,
    idle: false,
  };
};

/** The restart switch's text, counting the loops of the ticked members. */
export const loopSwitchLabel = (
  c: Pick<Checklist<Member>, 'loops'>,
): string => `⟳ restart ${loopsWord(c.loops.length)}`;

/** Tooltip of a row's ⟳ mark. */
export const loopMarkTip = (loop: MemberLoop, now: number): string => {
  const due =
    loop.dueAt <= now
      ? `due ${formatRelativeTime(loop.dueAt)}`
      : `due in ${Math.max(1, Math.round((loop.dueAt - now) / 60000))}m`;
  const then = {
    offered:
      '⟳ restart loops, above, starts it again when this member is opened.',
    old: 'Due over a week ago, so it is not offered for a restart: open the session and paste the command to run it.',
    'resume-scheduled':
      'A scheduled message will continue this session (codev session scheduled), so its loop is not restarted here.',
  }[loop.restart];
  const command = loop.command.replace(/\s+/g, ' ');
  return [
    `Its /loop stopped: ${loop.reason} (${due}).`,
    then,
    command.length > 200 ? `${command.slice(0, 200)}…` : command,
  ].join('\n');
};

/**
 * The warning after an open: null when everything asked for happened, which
 * the rows show themselves (green, and no ⟳ any more).
 */
export const openResultNotice = (r: {
  opened: string[];
  skipped: { reason: string }[];
  loopsRestarted: string[];
  loopsLeft: { reason: string }[];
}): string | null => {
  const why = (xs: { reason: string }[]) => {
    const n = new Map<string, number>();
    for (const x of xs) n.set(x.reason, (n.get(x.reason) ?? 0) + 1);
    return [...n].map(([reason, count]) => `${count} ${reason}`).join(', ');
  };
  const { skipped, loopsRestarted, loopsLeft } = r;
  if (skipped.length + loopsLeft.length === 0) return null;
  return [
    `Opened ${r.opened.length}`,
    skipped.length > 0 ? `skipped ${skipped.length} (${why(skipped)})` : '',
    loopsRestarted.length > 0
      ? `restarted ${loopsWord(loopsRestarted.length)}`
      : '',
    loopsLeft.length > 0
      ? `${loopsWord(loopsLeft.length)} not restarted (${why(loopsLeft)})`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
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
