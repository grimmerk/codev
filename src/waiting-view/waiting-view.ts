/**
 * "Waiting for you" in the Sessions tab: what `codev session waiting` found,
 * as rows. Pure; the state is in use-waiting-view.ts.
 */
import { OLD_MS } from '../cli/now';
import type { ListViewSession } from '../session-list-view';
import { compileQuery, hasFullText, parseQuery } from '../session-search';
import { limitReset, stopIsNews } from './usage-limit';

/** One item of the command's JSON (docs/session-waiting-design.md § 6): the fields used here. */
export interface WaitingRaw {
  kind: string;
  session: { sessionId: string; title: string; account: string; projectPath: string; live?: boolean; background?: boolean };
  text: string;
  context: string;
  since: string | null;
  detail?: Record<string, unknown>;
}

export interface WaitingItem extends WaitingRaw {
  putAway: boolean;
}

export type WaitingAnswer = { ok: true; items: WaitingItem[]; warnings: string[] } | { ok: false; message: string };

/** Older ones are folded; `codev session now` has the same rule. */
export { OLD_MS };

/** One session of one account: two accounts can each have a job with the same session id. */
export const itemKey = (i: Pick<WaitingRaw, 'session'>): string => `${i.session.account}/${i.session.sessionId}`;

/** FNV-1a: tells one text from another without keeping it. */
const hashOf = (text: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
};

/**
 * What an item asks, beside its time. A recap has no time of its own for each
 * question, so there its words decide: another question is never taken for the
 * one that was put away. Reworded, the same one comes back.
 */
export const askOf = (i: Pick<WaitingRaw, 'kind' | 'text' | 'detail'>): string => (i.detail?.recap ? `${i.kind}#${hashOf(i.text)}` : i.kind);

/** What the user has unfolded. */
export interface WaitingFolds {
  old: boolean;
  away: boolean;
  /** Lines of usage limits whose items are listed one by one (`limitKey`). */
  limits: ReadonlySet<string>;
}

export interface WaitingView {
  /** The items with a row, in order. */
  shown: WaitingItem[];
  /** Folded, by why. */
  old: number;
  away: number;
  /**
   * One limit stops many sessions at once: one line per account, and one more
   * for what a limit stopped that is over, since those can go on. `reset`: when
   * it ends, in Claude Code's words. `over`: it has ended, and they stand still.
   */
  limits: { key: string; account: string; count: number; open: boolean; text: string; reset: string | null; over: boolean }[];
}

const timeOf = (i: WaitingItem): number => (i.since ? Date.parse(i.since) : 0);

const resetOf = (i: WaitingItem): number | null => limitReset(i.text, i.since ? Date.parse(i.since) : null)?.at ?? null;

/** Whether a usage limit still holds. Its reset time decides when the text says it for certain, else its age. */
export const limitHolds = (i: WaitingItem, now: number): boolean => {
  const at = resetOf(i);
  return at === null ? now - timeOf(i) <= OLD_MS : at > now;
};

export const limitKey = (account: string, over: boolean): string => `${account}/${over ? 'over' : 'holds'}`;

/** Which items get a row. Newest first; those the command is not sure of after the clear ones. */
export const composeWaiting = (items: readonly WaitingItem[], folds: WaitingFolds, now: number): WaitingView => {
  const away = items.filter((i) => i.putAway);
  const open = items.filter((i) => !i.putAway);
  const limited = open.filter((i) => i.kind === 'usage-limit' && stopIsNews(resetOf(i), timeOf(i), now));
  const keyOf = (i: WaitingItem) => limitKey(i.session.account, !limitHolds(i, now));
  const limits = [...new Set(limited.map(keyOf))].sort().map((key) => {
    const mine = limited.filter((i) => keyOf(i) === key).sort((a, b) => timeOf(b) - timeOf(a));
    const { text, session } = mine[0];
    return { key, account: session.account, count: mine.length, open: folds.limits.has(key), text, reset: limitReset(text, timeOf(mine[0]) || null)?.phrase ?? null, over: !limitHolds(mine[0], now) };
  });
  const rest = open.filter((i) => !limited.includes(i));
  // Not known since when: as old as any.
  const isOld = (i: WaitingItem) => i.kind === 'usage-limit' || now - timeOf(i) > OLD_MS;
  const shown = [
    ...rest.filter((i) => folds.old || !isOld(i)),
    ...limited.filter((i) => folds.limits.has(keyOf(i))),
    ...(folds.away ? away : []),
  ];
  const rank = (i: WaitingItem) => (i.putAway ? 3 : i.kind === 'usage-limit' ? 2 : i.kind === 'unsure' ? 1 : 0);
  shown.sort((a, b) => rank(a) - rank(b) || timeOf(b) - timeOf(a));
  return { shown, old: rest.filter(isOld).length, away: away.length, limits };
};

/** The items as rows: the session's own row when the list has it, else one made from what the item says. */
export const waitingRows = (
  items: readonly WaitingItem[],
  loaded: readonly ListViewSession[],
  running: (sessionId: string, account: string) => { isActive: boolean; activePid?: number },
): ListViewSession[] => {
  const own = (id: string, account: string) =>
    loaded.find((s) => s.sessionId === id && (!s.accountLabel || s.accountLabel === account));
  return items.map((i) => {
    const { sessionId, projectPath, account } = i.session;
    const base = own(sessionId, account) ?? {
      sessionId,
      project: projectPath,
      projectName: projectPath.split('/').filter(Boolean).pop() ?? '',
      firstUserMessage: '',
      lastUserMessage: '',
      lastTimestamp: timeOf(i),
      messageCount: undefined,
      accountLabel: account,
    };
    return { ...base, ...running(sessionId, account), __waiting: i };
  });
};

/**
 * Whether a search keeps an item: by its title, folder, account and question,
 * with the operators of every search. `facts`: what its row knows besides.
 */
export const itemMatches = (
  i: WaitingItem,
  query: string,
  facts: { isLive: boolean; isPinned?: boolean; status?: string; group?: string; isCodex?: boolean },
): boolean => {
  const parsed = parseQuery(query);
  if (hasFullText(parsed)) return false; // the index answers that
  const { sessionId, title, projectPath, account } = i.session;
  return compileQuery(parsed).test({
    sessionId,
    text: [title, projectPath, account, i.text].join('\n'),
    title,
    project: projectPath,
    account,
    prompts: [],
    ...facts,
    lastTimestamp: timeOf(i),
  });
};

/** The words in front of an item's text. Kinds may be added: an unknown one says its name. */
export const kindLabel = (i: WaitingItem): string => {
  const later = i.detail?.laterTurns;
  switch (i.kind) {
    case 'prompt':
      return 'at a prompt';
    case 'question':
      if (i.detail?.recap) return 'asks, says its recap';
      if (i.detail?.cutOff) return 'asked, then it was cut off';
      return typeof later === 'number' ? `asked, ${later} automatic turn${later === 1 ? '' : 's'} ago` : 'asks';
    case 'usage-limit':
      return 'usage limit';
    case 'cut-off':
      return 'cut off in a turn';
    case 'unsure':
      return 'maybe waits';
    default:
      return i.kind;
  }
};
