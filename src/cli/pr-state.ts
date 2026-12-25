/**
 * The state of the user's own pull requests on GitHub: the two queries, and
 * what their answers mean. Pure, for the CLI and the window alike; pr-github.ts
 * asks them.
 *
 * Two things GitHub's own summary gets wrong for this use, both seen on real
 * pull requests on 2026-12-25:
 *
 * - `statusCheckRollup.state` counts review bots: a pull request whose tests
 *   all passed is `FAILURE` once CodeRabbit cancels its review because the
 *   pull request was closed. So `ci` is worked out here, without the bots.
 * - A bot's check is green, or grey, when it never looked ("Review rate
 *   limited", "AI review line limit reached"). Only its text tells: `botVerdict`.
 *
 * The output names repositories, private ones too: it is for the user.
 */
export type CiState = 'passed' | 'failed' | 'running' | 'none' | 'unknown';
export type BotVerdict = 'reviewed' | 'rate-limited' | 'skipped' | 'pending' | 'unknown';

export interface PullState {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  /** `unknown` while GitHub works it out, and for one that is not open. */
  mergeable: 'yes' | 'conflicts' | 'unknown';
  /** Review threads nobody resolved; null when they were not all read, as for a merged one. */
  openThreads: number | null;
  /** Without the review bots; `unknown` for a merged or closed one. `at`: since when. */
  ci: { state: CiState; failed: string[]; at: number };
  bots: { name: string; verdict: BotVerdict; text: string }[];
  /** `approved`, `changes-requested`, `review-required`, or null. */
  decision: string | null;
  /** The newest review of each other person or bot, newest first. */
  reviews: { by: string; bot: boolean; state: string; at: number }[];
  headSha: string;
  mergedAt: number;
  closedAt: number;
  updatedAt: number;
}

export interface PullAnswer {
  prs: PullState[] | null;
  /** False when there are more than were read: a count of them is "at least". */
  all: boolean;
  warnings: string[];
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

const ms = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) || 0 : 0);

/** GitHub Apps that review; any other check is CI. A bot this does not know counts as CI: that hides nothing. */
const REVIEW_APPS = /^(coderabbitai|cubic-dev-ai|devin-ai-integration|greptile-apps|copilot-pull-request-reviewer|sourcery-ai|cursor|qodo-merge(-pro)?|ellipsis-dev|korbit-ai|gemini-code-assist|chatgpt-codex-connector)$/;
/** The ones that report as a commit status, which has no app: by its name. */
const REVIEW_STATUS = /^(coderabbit|cubic|devin review|greptile)/i;

/**
 * What a review bot's own words say. Its colour is no evidence: the same green
 * tick stands for "reviewed" and "never ran". Pure.
 */
export const botVerdict = (text: string): BotVerdict => {
  if (/rate.?limit|line limit|review limit|limit (was |has been )?reached|quota|out of credits/i.test(text)) return 'rate-limited';
  if (/not needed|not reviewed|\b(no|0|zero) (files|changes)[^.]* reviewed|reviewed (no|0|zero) (files|changes)|could not (be )?review|with 0 reviews|skipped|cancel+ed|disabled|not enabled|paused|ignored|draft/i.test(text)) return 'skipped';
  if (/in progress|queued|pending|waiting|started|running/i.test(text)) return 'pending';
  if (/review completed|completed analysis|reviewed|completed with \d+ reviews?|\d+ issues? found|no issues/i.test(text)) return 'reviewed';
  return 'unknown';
};

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'CANCELLED', 'STALE', 'ERROR']);
const RUNNING = new Set(['EXPECTED', 'PENDING']);

interface Check {
  name: string;
  state: 'passed' | 'failed' | 'running' | 'skipped';
  /** When it began; the newest run of a check is the one that began last. */
  began: number;
  at: number;
}

/**
 * One head commit's checks as CI and bots. Pure.
 *
 * A check that ran again is listed once per run, and the last one counts, as
 * in `gh pr checks`: of one workflow, one event and one name. A run that was
 * skipped takes nothing back. When this says "passed" and GitHub calls the
 * whole red with no bot to blame, it is "unknown": a red check that is not
 * seen here must not read as a green one.
 */
export const checksOf = (rollup: Json): Pick<PullState, 'ci' | 'bots'> => {
  const nodes: Json[] = Array.isArray(rollup?.contexts?.nodes) ? rollup.contexts.nodes.filter(Boolean) : [];
  const bots = new Map<string, PullState['bots'][number]>();
  let botFailed = false;
  const checks = new Map<string, Check>();
  for (const n of nodes) {
    const isRun = n.__typename === 'CheckRun';
    const name = String((isRun ? n.name : n.context) ?? '');
    const suite = n.checkSuite;
    const app = String(suite?.app?.slug ?? '');
    const word = String((isRun ? n.conclusion : n.state) ?? '');
    if (isRun ? REVIEW_APPS.test(app) : REVIEW_STATUS.test(name)) {
      const text = isRun ? [n.title, String(n.summary ?? '').split('\n')[0]].filter(Boolean).join(' — ') : String(n.description ?? '');
      const done = isRun ? n.status === 'COMPLETED' : !RUNNING.has(n.state);
      bots.set(name, { name, verdict: done ? botVerdict(text) : 'pending', text: text.slice(0, 200) });
      botFailed ||= FAILED.has(word);
      continue;
    }
    const waiting = isRun ? n.status !== 'COMPLETED' : RUNNING.has(word);
    const state: Check['state'] = waiting ? 'running' : FAILED.has(word) ? 'failed' : word === 'SKIPPED' ? 'skipped' : 'passed';
    // One that waits for a machine has not begun: it is the newest there is.
    const began = ms(isRun ? n.startedAt : n.createdAt) || (waiting ? Infinity : 0);
    const at = ms(isRun ? (n.completedAt ?? n.startedAt) : n.createdAt);
    const run = suite?.workflowRun;
    const key = [run?.workflow?.name ?? app, run?.event ?? '', name].join('\0');
    const have = checks.get(key);
    if (!have || have.state === 'skipped' || (state !== 'skipped' && began >= have.began)) checks.set(key, { name, state, began, at });
  }
  const all = [...checks.values()].filter((c) => c.state !== 'skipped');
  const failed = all.filter((c) => c.state === 'failed');
  const total = Number(rollup?.contexts?.totalCount ?? nodes.length);
  const seenAll = total <= nodes.length || rollup.state === 'SUCCESS';
  const redUnseen = (rollup?.state === 'FAILURE' || rollup?.state === 'ERROR') && !botFailed;
  const state: CiState = failed.length
    ? 'failed'
    : !seenAll
      ? 'unknown' // one of those not seen may have failed
      : all.some((c) => c.state === 'running')
        ? 'running'
        : redUnseen
          ? 'unknown'
          : all.length
            ? 'passed'
            : 'none'; // also when every one was skipped: nothing looked at it
  // When it became so: a failure at its first red check, a pass at its last green one.
  const times = (failed.length ? failed : all).map((c) => c.at).filter(Boolean);
  const at = !times.length ? 0 : failed.length ? Math.min(...times) : Math.max(...times);
  return { ci: { state, failed: [...new Set(failed.map((c) => c.name))], at }, bots: [...bots.values()] };
};

/**
 * One node of the query's answer; null when it is no pull request. `partly`:
 * GitHub left something out (a login that may not read checks), so checks
 * that are not there are not known, which is not "none". Pure.
 */
export const parsePull = (n: Json, partly = false): PullState | null => {
  if (typeof n?.number !== 'number' || typeof n.url !== 'string') return null;
  const found = n.commits?.nodes?.[0]?.commit;
  const commit = found && !(partly && !found.statusCheckRollup) ? found : null;
  const threads = n.reviewThreads;
  const open = (threads?.nodes ?? []).filter((t: Json) => t && !t.isResolved).length;
  return {
    repo: String(n.repository?.nameWithOwner ?? ''),
    number: n.number,
    title: String(n.title ?? ''),
    url: n.url,
    state: n.state === 'MERGED' ? 'merged' : n.state === 'OPEN' ? 'open' : 'closed',
    draft: n.isDraft === true,
    mergeable: n.mergeable === 'MERGEABLE' ? 'yes' : n.mergeable === 'CONFLICTING' ? 'conflicts' : 'unknown',
    openThreads: threads && threads.totalCount <= (threads.nodes ?? []).length ? open : null,
    // Not asked for one that is merged or closed: not known, which is not "no checks".
    ...(commit ? checksOf(commit.statusCheckRollup) : { ci: { state: 'unknown' as const, failed: [], at: 0 }, bots: [] }),
    decision: typeof n.reviewDecision === 'string' ? n.reviewDecision.toLowerCase().replace(/_/g, '-') : null,
    reviews: (n.latestReviews?.nodes ?? [])
      // An answer in a review thread is a review by the author too: no news.
      .filter((r: Json) => r?.author?.login && r.author.login !== n.author?.login && r.submittedAt)
      .map((r: Json) => ({
        by: String(r.author.login),
        bot: r.author.__typename === 'Bot',
        state: String(r.state ?? '').toLowerCase().replace(/_/g, '-'),
        at: ms(r.submittedAt),
      }))
      .sort((a: Json, b: Json) => b.at - a.at),
    headSha: String(found?.oid ?? ''),
    mergedAt: ms(n.mergedAt),
    closedAt: ms(n.closedAt),
    updatedAt: ms(n.updatedAt),
  };
};

/** The pages. GitHub needs about 0.3 s for one open pull request with all its checks, and little for a merged one. */
const OPEN_PAGE = 40;
const DONE_PAGE = 100;
const BASIC = `issueCount nodes { ... on PullRequest {
  number title url state isDraft updatedAt mergedAt closedAt author { login }
  repository { nameWithOwner }
  latestReviews(first: 10) { nodes { state submittedAt author { login __typename } } }`;
/** Only for open ones: what happened to the checks of a merged one is no question any more. */
const CHECKS = `mergeable reviewDecision
  reviewThreads(first: 100) { totalCount nodes { isResolved } }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { totalCount nodes {
    __typename
    ... on CheckRun { name status conclusion startedAt completedAt title summary checkSuite { app { slug } workflowRun { event workflow { name } } } }
    ... on StatusContext { context state description createdAt }
  } } } } } }`;
const query = (fields: string, page: number): string =>
  `query($q: String!) { search(type: ISSUE, query: $q, first: ${page}) { ${fields} } } } }`;
export const OPEN_QUERY = query(`${BASIC} ${CHECKS}`, OPEN_PAGE);
export const DONE_QUERY = query(BASIC, DONE_PAGE);

/** An open pull request nobody touched for this long is not work in hand. */
export const OPEN_DAYS = 14;

/**
 * Two searches: the open ones, and those merged or closed since `since`. The
 * open ones go back further, because a check that turns red does not count as
 * an update on GitHub.
 */
export const pullSearches = (since: number, now: number): { open: string; done: string } => {
  const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + 'Z';
  return {
    open: `is:pr is:open author:@me archived:false updated:>=${iso(Math.min(since, now - OPEN_DAYS * 86_400_000))} sort:updated-desc`,
    done: `is:pr is:closed author:@me closed:>=${iso(since)} sort:updated-desc`,
  };
};

/** One search's answer. Throws when it is none. Pure. */
export const parsePulls = (stdout: string, what: string): { prs: PullState[]; warnings: string[]; all: boolean } => {
  const answer = JSON.parse(stdout);
  const found = answer?.data?.search;
  if (!Array.isArray(found?.nodes)) throw new Error(String(answer?.errors?.[0]?.message ?? 'an answer CodeV cannot read'));
  const prs: PullState[] = found.nodes.map((n: Json) => parsePull(n, !!answer.errors?.length)).filter(Boolean);
  const warnings: string[] = [];
  // One the login may not see comes as null, with the reason in `errors`.
  const unread = found.nodes.length - prs.length;
  const why = answer.errors?.[0]?.message;
  if (unread || why) warnings.push(`pull requests: ${unread || 'some'} could not be read${why ? ` (${why})` : ''}`);
  const all = !unread && found.issueCount <= found.nodes.length;
  if (found.issueCount > found.nodes.length) warnings.push(`pull requests: only the newest ${found.nodes.length} of ${found.issueCount} ${what} were read`);
  return { prs, warnings, all };
};

export type PullChange = 'merged' | 'closed' | 'red' | 'approved' | 'changes-requested' | 'commented';

/** What happened to a pull request since a time, the thing to look at first in front. Pure. */
export const pullChanges = (p: PullState, since: number): { what: PullChange; at: number; by?: string }[] => {
  const out: { what: PullChange; at: number; by?: string }[] = [];
  if (p.state === 'open' && p.ci.state === 'failed' && p.ci.at >= since) out.push({ what: 'red', at: p.ci.at });
  for (const r of p.reviews) {
    if (r.at < since) continue;
    if (r.state === 'approved' || r.state === 'changes-requested' || r.state === 'commented') out.push({ what: r.state, at: r.at, by: r.by });
  }
  if (p.state === 'merged' && p.mergedAt >= since) out.push({ what: 'merged', at: p.mergedAt });
  if (p.state === 'closed' && p.closedAt >= since) out.push({ what: 'closed', at: p.closedAt });
  const rank: Record<PullChange, number> = { red: 0, 'changes-requested': 1, approved: 2, commented: 3, merged: 4, closed: 5 };
  return out.sort((a, b) => rank[a.what] - rank[b.what] || b.at - a.at);
};
