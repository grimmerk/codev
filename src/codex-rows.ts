/**
 * Codex threads as rows of the Sessions tab. Pure, and safe for the renderer:
 * what a row looks like, whether a search keeps it, and where it goes among
 * the Claude rows. The main side is `codex-open.ts` (Enter) and
 * `cli/codex-sessions.ts` (the list).
 *
 * They are merged in as the LAST step before the list is drawn, never put
 * into `allSessions`: everything that reads that list (titles, expiry, pins,
 * saved lists, statistics) knows Claude Code transcripts only, and would
 * mark a Codex thread as "transcript gone". `isClaudeRow` in
 * session-list-view.ts is the one test in front of the Claude-only actions.
 *
 * Design: docs/codex-sessions-design.md § 6.
 */
import type { ListViewSession } from './session-list-view';
import { compileQuery, hasFullText, matchedInTitle, ParsedQuery, parseQuery } from './session-search';

/** Settings → Sessions → "Codex sessions"; kept like the panel's setting. */
export const CODEX_ROWS_KEY = 'codev-codex-sessions';
export const CODEX_ROWS_EVENT = 'codev-codex-sessions-changed';

/** One thread as main sends it. */
export interface CodexRowData {
  sessionId: string;
  title: string;
  project: string;
  account: string;
  home: string;
  firstPrompt: string;
  lastActivityMs: number;
  branch: string | null;
  /** `unknown`: could not be found out. */
  running: 'yes' | 'no' | 'unknown';
  /** The dot's word, in the terms of the Claude status hook; absent when not known. */
  status?: 'working' | 'idle' | 'needs-attention';
}

/** What a running thread's status is called on a dot. Pure. */
export const dotStatusOf = (status: string, activeFlags: readonly string[]): CodexRowData['status'] =>
  status === 'idle'
    ? 'idle'
    : status !== 'active'
      ? undefined
      : activeFlags.includes('waitingOnApproval') || activeFlags.includes('waitingOnUserInput')
        ? 'needs-attention'
        : 'working';

export const rowOfCodex = (c: CodexRowData): ListViewSession => ({
  sessionId: c.sessionId,
  project: c.project,
  projectName: c.project.split('/').filter(Boolean).pop() || c.project,
  firstUserMessage: c.firstPrompt,
  lastUserMessage: '',
  lastTimestamp: c.lastActivityMs,
  messageCount: undefined,
  isActive: c.running === 'yes',
  entrypoint: 'codex',
  __codex: c,
});

export const isCodexQuery = (q: ParsedQuery): boolean => q.is.includes('codex');

/**
 * The rows a search keeps, by the same matcher the Claude rows go through.
 * `text:` and `link:` ask the full-text index, which has no Codex transcripts.
 */
export const filterCodexRows = (rows: ListViewSession[], query: string): ListViewSession[] => {
  const parsed = parseQuery(query);
  if (hasFullText(parsed)) return [];
  const matcher = compileQuery(parsed);
  return rows.filter((s) => {
    const c = s.__codex as CodexRowData;
    return matcher.test({
      sessionId: c.sessionId,
      text: [s.projectName, c.project, c.firstPrompt, c.title, c.branch, c.account, 'codex'].filter(Boolean).join('\n'),
      title: c.title,
      branch: c.branch ?? undefined,
      project: `${s.projectName} ${c.project}`,
      account: c.account,
      prompts: [c.firstPrompt],
      isLive: s.isActive,
      isCodex: true,
      status: c.status,
      lastTimestamp: s.lastTimestamp,
    });
  });
};

/**
 * Claude rows and Codex rows as one list, newest first; while searching, title
 * hits before the rest, as the Claude rows already are. The Claude rows keep
 * their own order (it may be by match time): a Codex row goes in front of the
 * first one that is older.
 */
export const mergeCodexRows = (
  claude: ListViewSession[],
  codex: ListViewSession[],
  /** While searching: did the query hit this Claude row's title? */
  search?: { query: string; isTitleHit: (s: ListViewSession) => boolean },
): ListViewSession[] => {
  if (!codex.length) return claude;
  const byTime = (rows: ListViewSession[], more: ListViewSession[]): ListViewSession[] => {
    const left = [...more].sort((a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
    const out: ListViewSession[] = [];
    for (const s of rows) {
      while (left.length && (left[0].lastTimestamp || 0) > (s.lastTimestamp || 0)) out.push(left.shift()!);
      out.push(s);
    }
    return [...out, ...left];
  };
  if (!search) return byTime(claude, codex);
  const parsed = parseQuery(search.query);
  const hit = (s: ListViewSession) => matchedInTitle((s.__codex as CodexRowData).title, parsed, []);
  const firstRest = claude.findIndex((s) => !search.isTitleHit(s));
  const cut = firstRest < 0 ? claude.length : firstRest;
  return [
    ...byTime(claude.slice(0, cut), codex.filter(hit)),
    ...byTime(claude.slice(cut), codex.filter((s) => !hit(s))),
  ];
};
