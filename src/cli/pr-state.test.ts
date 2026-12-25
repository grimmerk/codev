import { describe, expect, it } from 'vitest';

import { readPulls } from './pr-github';
import { botVerdict, checksOf, parsePull, parsePulls, pullChanges, pullSearches } from './pr-state';

const NOW = Date.parse('2026-12-25T08:00:00Z');
const at = (h: number) => new Date(NOW - h * 3600_000).toISOString();

const run = (name: string, conclusion: string | null, more: object = {}) => ({
  __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt: at(3), completedAt: conclusion ? at(2) : null,
  title: null as string | null, summary: '', checkSuite: { app: { slug: 'github-actions' }, workflowRun: { event: 'pull_request', workflow: { name: 'CI' } } }, ...more,
});
const bot = (slug: string, conclusion: string, title: string, summary = '') =>
  run(slug, conclusion, { title, summary, checkSuite: { app: { slug }, workflowRun: null } });
const rollup = (...nodes: object[]) => ({ contexts: { totalCount: nodes.length, nodes } });
const node = (over: object = {}) => ({
  number: 12, title: 'Fix the total', url: 'https://github.com/acme/shop/pull/12', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE',
  updatedAt: at(1), mergedAt: null, closedAt: null, author: { login: 'me' }, repository: { nameWithOwner: 'acme/shop' }, reviewDecision: null,
  reviewThreads: { totalCount: 2, nodes: [{ isResolved: true }, { isResolved: false }] },
  latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { oid: 'abc', statusCheckRollup: rollup(run('test', 'SUCCESS')) } }] }, ...over,
});
const withChecks = (...nodes: object[]) => node({ commits: { nodes: [{ commit: { oid: 'abc', statusCheckRollup: rollup(...nodes) } }] } });
const answer = (nodes: object[], more: object = {}) => JSON.stringify({ data: { search: { issueCount: nodes.length, nodes } }, ...more });

describe('botVerdict', () => {
  // What the bots wrote on public pull requests, 2026-12.
  it.each([
    ['Review completed', 'reviewed'],
    ['Finished — Result: Success - Review completed', 'reviewed'],
    ['AI review completed with 1 review. 0 issues found across 4 files', 'reviewed'],
    ['Completed analysis in 1m 17s', 'reviewed'],
    ['Review rate limited', 'rate-limited'],
    ['Review rate limited — Result: Rate limited - Review rate limited', 'rate-limited'],
    ['AI review line limit reached', 'rate-limited'],
    ["AI review line limit reached — You've reached your plan's monthly review limit. cubic has reviewed 82,533 of the lines", 'rate-limited'],
    ['AI review not needed for merge commit', 'skipped'],
    ['Review cancelled — Result: Cancelled - Pull request is closed', 'skipped'],
    ['Review skipped', 'skipped'],
    ['No files could be reviewed', 'skipped'],
    ['Review completed — 0 files reviewed', 'skipped'],
    ['Reviewed 0 files', 'skipped'],
    ['Reviewed 10 files, 0 issues found', 'reviewed'],
    ['10 files reviewed', 'reviewed'],
    ['This commit was not reviewed', 'skipped'],
    ['AI review completed with 0 reviews', 'skipped'],
    ['Review in progress', 'pending'],
    ['', 'unknown'],
    ['Success', 'unknown'],
  ])('%s → %s', (text, verdict) => expect(botVerdict(text)).toBe(verdict));
});

describe('checksOf', () => {
  it('leaves the review bots out of the CI state, also when GitHub calls the whole red', () => {
    const { ci, bots } = checksOf(rollup(run('test', 'SUCCESS'), bot('coderabbitai', 'CANCELLED', 'Review cancelled')));
    expect(ci).toMatchObject({ state: 'passed', failed: [] });
    expect(bots).toEqual([{ name: 'coderabbitai', verdict: 'skipped', text: 'Review cancelled' }]);
  });
  it('names what failed, whatever else still runs', () => {
    expect(checksOf(rollup(run('test', 'FAILURE'), run('lint', null), run('docs', 'SKIPPED'))).ci).toMatchObject({ state: 'failed', failed: ['test'] });
    expect(checksOf(rollup(run('test', 'SUCCESS'), run('lint', null))).ci.state).toBe('running');
  });
  it('takes the last run of a check that ran again, but not the one of another workflow', () => {
    const early = { startedAt: at(6), completedAt: at(5) };
    expect(checksOf(rollup(run('test', 'SUCCESS'), run('test', 'FAILURE', early))).ci.state).toBe('passed');
    expect(checksOf(rollup(run('test', null), run('test', 'FAILURE', early))).ci.state).toBe('running');
    const nightly = { checkSuite: { app: { slug: 'github-actions' }, workflowRun: { event: 'pull_request', workflow: { name: 'Nightly' } } } };
    expect(checksOf(rollup(run('test', 'SUCCESS'), run('test', 'FAILURE', { ...early, ...nightly }))).ci.state).toBe('failed');
  });
  it('a run that was skipped, or one of another event, takes no failure back', () => {
    const early = { startedAt: at(6), completedAt: at(5) };
    expect(checksOf(rollup(run('test', 'FAILURE', early), run('test', 'SKIPPED'))).ci).toMatchObject({ state: 'failed', failed: ['test'] });
    expect(checksOf(rollup(run('test', 'SKIPPED'), run('test', 'FAILURE', early))).ci.state).toBe('failed');
    // Every one skipped: nothing passed.
    expect(checksOf(rollup(run('test', 'SKIPPED'), run('lint', 'SKIPPED'))).ci.state).toBe('none');
    const push = { checkSuite: { app: { slug: 'github-actions' }, workflowRun: { event: 'push', workflow: { name: 'CI' } } } };
    expect(checksOf(rollup(run('test', 'FAILURE', early), run('test', 'SUCCESS', push))).ci.state).toBe('failed');
  });
  it('goes by when a run began: one cancelled for its successor ends after that one began', () => {
    const old = run('test', 'CANCELLED', { startedAt: at(4), completedAt: at(1) });
    expect(checksOf(rollup(run('test', 'SUCCESS', { startedAt: at(3), completedAt: at(2) }), old)).ci.state).toBe('passed');
    expect(checksOf(rollup(run('test', null, { status: 'QUEUED', startedAt: null }), old)).ci.state).toBe('running');
  });
  it('does not say passed when GitHub calls the whole red and no bot is to blame', () => {
    expect(checksOf({ ...rollup(run('test', 'SUCCESS')), state: 'FAILURE' }).ci.state).toBe('unknown');
    expect(checksOf({ ...rollup(run('test', 'SUCCESS'), bot('coderabbitai', 'CANCELLED', 'Review cancelled')), state: 'FAILURE' }).ci.state).toBe('passed');
  });
  it('does not say passed of a list it saw only a part of', () => {
    const part = { contexts: { totalCount: 80, nodes: [run('test', 'SUCCESS')] } };
    expect(checksOf(part).ci.state).toBe('unknown');
    expect(checksOf({ ...part, state: 'FAILURE' }).ci.state).toBe('unknown');
    // GitHub's own word for all of them, when it is a good one.
    expect(checksOf({ ...part, state: 'SUCCESS' }).ci.state).toBe('passed');
  });
  it('reads commit statuses too, and an unknown app as CI', () => {
    const status = (context: string, state: string, description = '') => ({ __typename: 'StatusContext', context, state, description, createdAt: at(1) });
    const r = checksOf(rollup(status('deploy/preview', 'ERROR'), status('CodeRabbit', 'SUCCESS', 'Review rate limited'), bot('new-review-app', 'SUCCESS', '')));
    expect(r.ci).toMatchObject({ state: 'failed', failed: ['deploy/preview'] });
    expect(r.bots).toEqual([{ name: 'CodeRabbit', verdict: 'rate-limited', text: 'Review rate limited' }]);
  });
  it('tells no checks from checks that were not asked for', () => {
    expect(parsePull(node({ commits: { nodes: [{ commit: { oid: 'a', statusCheckRollup: null } }] } }))?.ci.state).toBe('none');
    expect(parsePull(node({ state: 'MERGED', commits: undefined, reviewThreads: undefined }))).toMatchObject({ ci: { state: 'unknown' }, openThreads: null, state: 'merged' });
  });
});

describe('readPulls', () => {
  it('counts unresolved threads, and says null when it did not see them all', () => {
    expect(parsePull(node())?.openThreads).toBe(1);
    expect(parsePull(node({ reviewThreads: { totalCount: 140, nodes: [{ isResolved: false }] } }))?.openThreads).toBeNull();
  });
  it('gives null and the reason when GitHub cannot be asked: never "no pull requests"', async () => {
    const failing = [
      () => Promise.reject(new Error('gh: not logged in')),
      () => Promise.resolve('{"errors":[{"message":"Bad credentials"}]}'),
      () => Promise.resolve('<html>'),
      // Only the second of the two calls fails.
      (args: string[]) => (args.some((a) => a.includes('is:closed')) ? Promise.reject(new Error('timeout')) : Promise.resolve(answer([node()]))),
    ];
    for (const f of failing) {
      const r = await readPulls(NOW - 3600_000, NOW, f);
      expect(r.prs).toBeNull();
      expect(r.warnings).toEqual([expect.stringMatching(/^pull requests: ./)]);
    }
  });
  it('a login that may not read checks does not make them "none"', () => {
    const hidden = node({ commits: { nodes: [{ commit: { oid: 'a', statusCheckRollup: null } }] } });
    expect(parsePulls(answer([hidden], { errors: [{ message: 'Resource not accessible' }] }), 'open ones').prs[0].ci.state).toBe('unknown');
  });
  it('lists one that was merged between the two calls once, as merged', async () => {
    const merged = node({ state: 'MERGED', mergedAt: at(0.01), updatedAt: at(0.01) });
    const r = await readPulls(NOW - 3600_000, NOW, (args) => Promise.resolve(answer([args.some((a) => a.includes('is:closed')) ? merged : node()])));
    expect(r.prs?.map((p) => p.state)).toEqual(['merged']);
  });
  it('warns when it did not read all of them', () => {
    expect(parsePulls(JSON.stringify({ data: { search: { issueCount: 90, nodes: [node()] } } }), 'open ones').warnings).toEqual(['pull requests: only the newest 1 of 90 open ones were read']);
    expect(parsePulls(answer([node(), null as never], { errors: [{ message: 'SAML' }] }), 'open ones')).toMatchObject({ warnings: ['pull requests: 1 could not be read (SAML)'], all: false });
    expect(parsePulls(answer([node()]), 'open ones').all).toBe(true);
  });
  it('asks for open ones further back than the time: a check that turns red is no update', () => {
    const day = 86_400_000;
    expect(pullSearches(NOW - 3600_000, NOW).open).toContain('updated:>=2026-12-11T08:00:00Z');
    expect(pullSearches(NOW - 20 * day, NOW).open).toContain('updated:>=2026-12-05T08:00:00Z');
    expect(pullSearches(NOW - 3600_000, NOW).done).toContain('closed:>=2026-12-25T07:00:00Z');
  });
});

describe('pullChanges', () => {
  const changes = (n: object, hours: number) => {
    const p = parsePull(n);
    return p && pullChanges(p, NOW - hours * 3600_000).map((c) => (c.by ? `${c.what} ${c.by}` : c.what));
  };
  const review = (login: string, state: string, h: number, type = 'User') => ({ state, submittedAt: at(h), author: { login, __typename: type } });

  it('tells what is new since the time, what needs a look first', () => {
    const n = { ...withChecks(run('test', 'FAILURE')), latestReviews: { nodes: [review('ana', 'APPROVED', 1), review('bo', 'CHANGES_REQUESTED', 3), review('old', 'COMMENTED', 9)] } };
    expect(changes(n, 5)).toEqual(['red', 'changes-requested bo', 'approved ana']);
    expect(changes(n, 0.5)).toEqual([]);
  });
  it('does not report the author answering a review', () => {
    expect(changes({ ...node(), latestReviews: { nodes: [review('me', 'COMMENTED', 1)] } }, 5)).toEqual([]);
  });
  it('a merged one is merged, whatever its checks say', () => {
    expect(changes({ ...withChecks(run('test', 'FAILURE')), state: 'MERGED', mergedAt: at(1), closedAt: at(1) }, 5)).toEqual(['merged']);
  });
});
