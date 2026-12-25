/**
 * The state of a pull request as one or two words beside its number, on a row
 * and in the side panel. Pure; where it comes from is in use-pull-states.ts.
 */
import type { AwayPull } from '../away-view/away-view';
import { ageText, pullPhrases } from '../cli/now';

export interface PullMark {
  /** '' when there is nothing certain to say: then the badge looks as it always did. */
  text: string;
  tone: 'trouble' | 'good' | 'quiet';
  /** Everything known, one line. */
  tip: string;
}

/** What decides whether something is to be done comes first. */
const wordOf = (p: AwayPull): Pick<PullMark, 'text' | 'tone'> => {
  if (p.state === 'merged') return { text: 'merged', tone: 'good' };
  if (p.state === 'closed') return { text: 'closed', tone: 'quiet' };
  const draft = p.draft ? 'draft, ' : '';
  if (p.ci.state === 'failed') return { text: `${draft}red`, tone: 'trouble' };
  if (p.mergeable === 'conflicts') return { text: `${draft}conflicts`, tone: 'trouble' };
  if (p.decision === 'changes-requested') return { text: `${draft}changes asked`, tone: 'trouble' };
  if (p.openThreads) return { text: `${draft}${p.openThreads} thread${p.openThreads === 1 ? '' : 's'}`, tone: 'quiet' };
  if (p.draft) return { text: 'draft', tone: 'quiet' };
  if (p.ci.state === 'running') return { text: 'checks run', tone: 'quiet' };
  if (p.decision === 'approved') return { text: 'approved', tone: 'good' };
  // Green checks alone; nobody has said yes, so not "ready".
  if (p.ci.state === 'passed') return { text: '✓', tone: 'good' };
  return { text: '', tone: 'quiet' };
};

/** Null: nothing is known of it, or it was asked too long ago to be shown. */
export const pullMark = (p: AwayPull | undefined, askedAt: number, now: number): PullMark | null => {
  if (!p) return null;
  const word = wordOf(p);
  if (!word.text) return null;
  return { ...word, tip: `${pullPhrases(p).join(' · ')} — GitHub, ${ageText(now - askedAt)} ago` };
};

/** One spelling for one pull request: transcripts have links to its files and comments too. */
export const pullKey = (url: string): string => /^https?:\/\/([^/]+\/[^/]+\/[^/]+)\/pull\/(\d+)/i.exec(url)?.slice(1).join('#').toLowerCase() ?? url;
