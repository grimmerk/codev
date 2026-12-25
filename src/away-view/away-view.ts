/**
 * "Since you were away" in the Sessions tab: what `codev session now` found,
 * as sections of rows. Pure; the state is in use-away-view.ts.
 */
import { factPhrases, FactWords, pullPhrases, PullWords, NowGroup, SinceWhy } from '../cli/now';
import { dotStatusOf, rowOfCodex } from '../codex-rows';
import type { ListViewSession } from '../session-list-view';
import { itemMatches, waitingRows, WaitingItem } from '../waiting-view/waiting-view';

/** One session of the command's JSON (docs/session-now-design.md): the fields used here. */
export interface AwaySession {
  /** `codex`: a Codex thread, which only `↩` can do something with. */
  agent: string;
  codexHome?: string;
  status?: string | null;
  sessionId: string;
  title: string;
  account: string;
  projectPath: string;
  live: boolean | null;
  lastActivity: string | null;
  asks: { kind: string; text: string; since: string | null; recap?: boolean } | null;
  limitResetsAt: string | null;
  seen: boolean;
  facts:
    | (Omit<FactWords, 'prs'> & {
        lastTurnEnd: string | null;
        prs: { url: string | null; number: number; actions: string[] }[];
        says: { text: string; recap: boolean } | null;
      })
    | null;
}

export interface AwayPull extends PullWords {
  repo: string;
  number: number;
  title: string;
  url: string;
  changes: { what: string; at: string | null; by?: string }[];
}

/** The two halves of the answer: GitHub takes seconds longer, so it is asked for apart. */
export interface AwaySessions {
  at: string;
  since: string;
  sinceWhy: SinceWhy;
  sessions: Partial<Record<NowGroup, AwaySession[]>> | null;
  warnings: string[];
}
export interface AwayPulls {
  prs: AwayPull[] | null;
  warnings: string[];
}
export type Answer<T> = { ok: true; value: T } | { ok: false; message: string };

/** `idle` has no section: nothing happened there. */
export const SECTIONS = ['waiting', 'stopped', 'finished', 'ended', 'working'] as const;
export type SectionName = (typeof SECTIONS)[number];
export const SECTION_LABELS: Record<SectionName, string> = {
  waiting: 'Ask you something', stopped: 'Stopped', finished: 'Finished', ended: 'Closed', working: 'Still working',
};

export interface AwayItem extends AwaySession {
  section: SectionName;
  /** Epoch ms of what the section is about; 0 when unknown. */
  time: number;
}

export interface AwayView {
  sections: { name: SectionName; items: AwayItem[] }[];
  /** Asked, or stopped, before the time: in "Waiting for you". */
  earlier: number;
  /** The user has been there since: folded. */
  seen: number;
  /** The pull requests something happened to; null while not known. */
  pulls: AwayPull[] | null;
  openPulls: number;
}

const ms = (t: string | null | undefined): number => (t ? Date.parse(t) || 0 : 0);

/** What gets a row, in order. Without the half of the sessions the pull requests are still there. Pure. */
export const composeAway = (a: AwaySessions | null, pulls: readonly AwayPull[] | null, showSeen: boolean): AwayView => {
  const since = ms(a?.since);
  const view: AwayView = { sections: [], earlier: 0, seen: 0, pulls: null, openPulls: 0 };
  for (const name of SECTIONS) {
    const items: AwayItem[] = [];
    for (const s of a?.sessions?.[name] ?? []) {
      const time = ms(s.asks?.since) || ms(s.facts?.lastTurnEnd) || ms(s.lastActivity);
      // Without a time it may be new: shown.
      // "Waiting for you" has no Codex threads: theirs stay here, whatever their age.
      if (s.asks && s.agent !== 'codex' && time && time < since) {
        view.earlier++;
        continue;
      }
      if (s.seen && name !== 'working') {
        view.seen++;
        if (!showSeen) continue;
      }
      items.push({ ...s, section: name, time });
    }
    if (items.length) view.sections.push({ name, items });
  }
  if (pulls) {
    view.openPulls = pulls.filter((p) => p.state === 'open').length;
    // An older answer, kept while GitHub cannot be asked, can hold what happened before this time.
    view.pulls = pulls
      .map((p) => ({ ...p, changes: p.changes.filter((c) => !c.at || ms(c.at) >= since) }))
      .filter((p) => p.changes.length > 0);
  }
  return view;
};

/** An item with the fields of a waiting one, which rows and search read. */
const asWaiting = (i: AwayItem): WaitingItem => ({
  kind: i.section,
  session: { sessionId: i.sessionId, title: i.title, account: i.account, projectPath: i.projectPath, live: i.live === true },
  text: [i.asks?.text, i.facts?.says?.text].filter(Boolean).join('\n'),
  context: '',
  since: i.time ? new Date(i.time).toISOString() : null,
  putAway: false,
});

const codexRow = (i: AwayItem): ListViewSession =>
  rowOfCodex({
    sessionId: i.sessionId,
    title: i.title,
    project: i.projectPath,
    account: i.account,
    home: i.codexHome ?? '',
    firstPrompt: '',
    lastActivityMs: ms(i.lastActivity),
    branch: null,
    running: i.live === null ? 'unknown' : i.live ? 'yes' : 'no',
    status: i.asks ? 'needs-attention' : i.status ? dotStatusOf(i.status, []) : undefined,
  });

/** The items as rows: the session's own row when the list has it, else one made from what the item says. */
export const awayRows = (view: AwayView, loaded: readonly ListViewSession[], running: Parameters<typeof waitingRows>[2]): ListViewSession[] => {
  const items = view.sections.flatMap((s) => s.items);
  const rows = waitingRows(items.map(asWaiting), loaded, running);
  // A Codex thread is a row of its own kind: as a Claude one, `↩` would start `claude --resume` with its id.
  return items.map((i, n) => ({ ...(i.agent === 'codex' ? codexRow(i) : rows[n]), __waiting: undefined, __away: i }));
};

export const awayMatches = (i: AwayItem, query: string, facts: Parameters<typeof itemMatches>[2]): boolean =>
  itemMatches(asWaiting(i), query, { ...facts, isCodex: i.agent === 'codex' });

/** The dots of the Codex rows, by id: the list knows those of Claude sessions. */
export const awayDots = (rows: readonly ListViewSession[]): Record<string, string> =>
  Object.fromEntries(
    rows.flatMap((s) => {
      const c = s.__codex as { sessionId: string; status?: string } | undefined;
      return c?.status ? [[c.sessionId, c.status]] : [];
    }),
  );

/** The heading over the row at `index`: only over the first of each section. */
export const headingAt = (rows: readonly ListViewSession[], index: number): { label: string; count: number } | null => {
  const of = (n: number) => (rows[n]?.__away as AwayItem | undefined)?.section;
  const name = of(index);
  if (!name || of(index - 1) === name) return null;
  return { label: SECTION_LABELS[name], count: rows.filter((_, n) => of(n) === name).length };
};

/** The state of each pull request the session touched, once GitHub has answered; what it did itself without it. */
const pullNotes = (i: AwayItem, pulls: readonly AwayPull[] | null): string[] =>
  (i.facts?.prs ?? []).flatMap((r) => {
    const p = pulls?.find((x) => x.url === r.url);
    // Only named in the session, and nothing known of it: no news.
    if (!p) return r.actions.length ? factPhrases({ tests: null, commits: [], files: 0, prs: [r] }) : [];
    return [`#${r.number} ${pullPhrases(p).slice(0, 2).join(', ')}`];
  });

/** The facts of a row, short. Pure. */
export const rowFacts = (i: AwayItem, pulls: readonly AwayPull[] | null): string[] => [
  // Only of a Codex thread: whether it is at rest or at work could not be told.
  ...(i.live === null ? ['not known whether it still runs'] : []),
  ...factPhrases(i.facts && { ...i.facts, prs: [] }),
  ...pullNotes(i, pulls),
];

/** A test run that failed, or a pull request that is red: shown in the colour for trouble. */
export const isTrouble = (phrase: string): boolean => /^tests FAILED|^(#\d+ )?red:|^went red|conflicts|changes requested|asks for changes$/.test(phrase);
export const isGood = (phrase: string): boolean => /tests passed$|^merged$|^approved/.test(phrase);

/** What happened to a pull request, in words, what needs a look first. Pure. */
export const changeWords = (p: AwayPull): string[] => {
  const done = p.changes.find((c) => c.what === 'merged' || c.what === 'closed');
  const word = (what: string, by = ''): string =>
    what === 'red' ? `went red: ${p.ci.failed.slice(0, 2).join(', ')}` : what === 'approved' ? `approved by ${by}` : what === 'changes-requested' ? `${by} asks for changes` : what === 'commented' ? `review by ${by}` : what;
  // Merged: what was said on the way is no question any more.
  return [...new Set((done ? [done] : p.changes).map((c) => word(c.what, c.by)))].slice(0, 3);
};

/** How an open one stands now, without what `changeWords` has said already. Pure. */
export const standWords = (p: AwayPull): string[] => {
  if (p.state !== 'open') return [];
  const told = new Set(p.changes.map((c) => c.what));
  return pullPhrases(p)
    .filter((w) => !(told.has('red') && w.startsWith('red:')) && !(told.has('changes-requested') && w === 'changes requested') && !(told.has('approved') && w === 'approved'))
    .slice(0, 3);
};

/** The sentence in the header. Pure. */
export const summaryWords = (a: AwaySessions | null, v: AwayView): string => {
  const all = SECTIONS.flatMap((n) => a?.sessions?.[n] ?? []);
  const commits = new Set(all.flatMap((s) => (s.facts?.commits ?? []).map((c) => (c as { sha?: string }).sha))).size;
  const merged = v.pulls?.filter((p) => p.changes.some((c) => c.what === 'merged')).length ?? 0;
  const red = v.pulls?.filter((p) => p.changes.some((c) => c.what === 'red')).length ?? 0;
  const many = (n: number, one: string, more = `${one}s`) => (n ? [`${n} ${n === 1 ? one : more}`] : []);
  return [...many(commits, 'commit'), ...many(merged, 'pull request merged', 'pull requests merged'), ...many(red, 'went red', 'went red')].join(' · ');
};
