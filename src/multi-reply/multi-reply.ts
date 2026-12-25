/**
 * One reply to several sessions: the person ticks sessions, types once, and
 * each gets the text as their own words. Pure parts; the state is in
 * use-multi-reply.ts, the bar in MultiReplyBar.tsx.
 *
 * ```
 *  write ─► Review ─► one line per session ─► Send to N ─► one result per session
 *           (preview)  will send · asks · cannot            sent · resuming · check it · not sent
 * ```
 *
 * There is no second way to send: every text goes through `deliverReply`
 * (session-reply.ts), one session after another, and its own checks run again
 * for each at that moment. The review asks the same function what it would
 * say, so a question (busy, not running) is seen for all sessions at once,
 * before anything is typed anywhere.
 */
import { confirmExtra } from '../reply-sender';
import { isExpiredRow } from '../session-expired';
import { isClaudeRow, ListViewSession } from '../session-list-view';
import type { ReplyResult } from '../session-reply';

export interface Receiver {
  sessionId: string;
  project: string;
  accountLabel?: string;
  title: string;
}

/**
 * Whether two receivers are one session. Two accounts can each have a job
 * with the same session id, so two different labels are two. A row can also
 * lack its label (an old saved-list member, a process without a
 * registration): then it is taken for the same one, or a session seen in two
 * places would get the text twice.
 */
export const sameReceiver = (
  a: Pick<Receiver, 'sessionId' | 'accountLabel'>,
  b: Pick<Receiver, 'sessionId' | 'accountLabel'>,
): boolean => a.sessionId === b.sessionId && (!a.accountLabel || !b.accountLabel || a.accountLabel === b.accountLabel);

/** Names a line on screen (React's key). Whether two are the same session is `sameReceiver`. */
export const receiverKey = (r: Pick<Receiver, 'sessionId' | 'accountLabel'>): string => `${r.accountLabel ?? ''}/${r.sessionId}`;

/** Who a row stands for; null for one that cannot get a reply. */
export const receiverOfRow = (
  s: ListViewSession | null | undefined,
  titles: Record<string, string>,
  expired: Record<string, true>,
): Receiver | null =>
  !isClaudeRow(s) || !s.sessionId || isExpiredRow(s, expired)
    ? null
    : {
        sessionId: s.sessionId,
        project: s.project || '',
        accountLabel: s.accountLabel ?? s.__listMember?.accountLabel,
        title: titles[s.sessionId] || s.__listMember?.title || s.firstUserMessage || s.projectName || s.sessionId.slice(0, 8),
      };

/**
 * What tells a receiver from the others: `/branch` copies share a title, so
 * one whose title is not unique also shows its folder and the start of its id.
 */
export const receiverLabel = (r: Receiver, all: readonly Receiver[]): string =>
  all.some((x) => !sameReceiver(x, r) && x.title === r.title)
    ? `${r.title} · ${r.project.split('/').filter(Boolean).pop() ?? ''} · ${r.sessionId.slice(0, 8)}`
    : r.title;

/** What ⌥X does to the highlighted row: the mode that is on decides. */
export const tickAction = (on: { multiReply: boolean; checklist: boolean }): 'receiver' | 'member' | 'start' =>
  on.multiReply ? 'receiver' : on.checklist ? 'member' : 'start';

export type ConfirmExtra = { confirmBusy: string } | { resumeIfNotRunning: true };

/**
 * What the review says about one session:
 * - `ready`: it gets the text;
 * - `ask`: only if the person ticks it (it is busy, or has to be resumed in
 *   a new tab);
 * - `no`: it does not get it, `message` says why.
 */
export interface PlanLine {
  receiver: Receiver;
  kind: 'ready' | 'ask' | 'no';
  message: string;
  /** Sent along: confirms exactly the state the person saw. */
  extra?: ConfirmExtra;
  ticked: boolean;
  /** It goes into the input box of its tab. */
  typed?: true;
  /** The model reads this many tokens anew for it: its prompt cache is over. */
  coldTokens?: number;
}

/**
 * A paste goes behind what is already in the input box, and Enter sends both
 * as one message. CodeV cannot see a draft there, so the review says it.
 */
export const DRAFT_NOTE =
  'Text you left unsent in a session’s input box goes along with this one, as one message. CodeV cannot see such a draft.';

/** Whether any session that may get the text gets it typed into its input box. A busy one is taken to. */
export const typesIntoABox = (lines: readonly PlanLine[]): boolean =>
  lines.some((l) => l.typed || (l.kind === 'ask' && !!l.extra && 'confirmBusy' in l.extra));

/** One session's line from what `previewReply` answered for it. */
export const planLine = (receiver: Receiver, answer: ReplyResult): PlanLine =>
  answer.coldTokens ? { ...lineOf(receiver, answer), coldTokens: answer.coldTokens } : lineOf(receiver, answer);

/** What the ticked sessions cost to start again; null while less than 100k tokens. A fact to weigh, no warning. */
export const coldNote = (lines: readonly PlanLine[]): string | null => {
  const cold = lines.filter((l) => l.ticked && l.coldTokens);
  const sum = cold.reduce((n, l) => n + (l.coldTokens ?? 0), 0);
  if (sum < 100_000) return null;
  const about = sum >= 995_000 ? `${(sum / 1e6).toFixed(1)}M` : `${Math.round(sum / 10_000) * 10}k`;
  return `${cold.length} of them ${cold.length === 1 ? 'starts' : 'start'} cold: about ${about} tokens to read again, since the prompt cache is over.`;
};

const lineOf = (receiver: Receiver, answer: ReplyResult): PlanLine => {
  if (answer.ok) return { receiver, kind: 'ready', message: answer.message, ticked: true, ...(answer.typed ? { typed: true as const } : {}) };
  if (answer.via === 'confirm-busy' && answer.confirmKey?.split('+').includes('needs-attention')) {
    // The confirmation names the state, not the prompt. With others sent
    // first, minutes may pass, and the text could answer another prompt.
    return { receiver, kind: 'no', message: 'It waits for an answer, maybe at a permission prompt: answer it there first.', ticked: false };
  }
  if (answer.via === 'confirm-busy' && answer.confirmKey?.split('+').includes('unknown')) {
    // Not known: it may be at a prompt all the same.
    return { receiver, kind: 'no', message: 'CodeV does not know its state, so it may be at a permission prompt: reply to it alone, where you see it.', ticked: false };
  }
  if (answer.via === 'confirm-busy' || answer.via === 'confirm-resume') {
    return { receiver, kind: 'ask', message: answer.message, extra: confirmExtra(answer), ticked: false };
  }
  return { receiver, kind: 'no', message: answer.message, ticked: false };
};

/**
 * What happened to one session's text:
 * - `sent`;
 * - `resuming`: a tab that resumes it with the text was opened; whether
 *   Claude Code took it shows there;
 * - `unsure`: it may be there already (pasted but not submitted, or handed
 *   over and not seen). Offering it again could deliver it twice;
 * - `not-sent`: nothing reached the session.
 */
export interface ResultLine {
  receiver: Receiver;
  kind: 'sent' | 'resuming' | 'unsure' | 'not-sent';
  message: string;
}

export const resultLine = (receiver: Receiver, r: ReplyResult | null): ResultLine => {
  if (r?.ok) return { receiver, kind: r.via.startsWith('resume:') ? 'resuming' : 'sent', message: r.message };
  // The request itself failed: the text may have gone in before that.
  if (!r) return { receiver, kind: 'unsure', message: 'No answer from CodeV; check the session before sending again.' };
  return { receiver, kind: r.maybeDelivered ? 'unsure' : 'not-sent', message: r.message };
};

/**
 * Send to the ticked lines, one after another: two pastes at once would share
 * the terminal app's scripting, and a session that is resumed takes the front.
 * `onResult` gets each answer as it comes. `stopped` is read before each
 * session; those not reached are reported as not sent.
 */
export const sendToAll = async (
  lines: readonly PlanLine[],
  deliver: (r: Receiver, extra: ConfirmExtra | undefined) => Promise<ReplyResult>,
  onResult: (line: ResultLine) => void,
  stopped: () => boolean = () => false,
): Promise<void> => {
  for (const line of lines) {
    if (!line.ticked || line.kind === 'no') continue;
    if (stopped()) {
      onResult({ receiver: line.receiver, kind: 'not-sent', message: 'Stopped before this one.' });
      continue;
    }
    const answer = await deliver(line.receiver, line.extra).catch((): null => null);
    onResult(resultLine(line.receiver, answer));
  }
};

/** Whom a next try is for: only those the text surely did not reach. */
export const leftAfter = (receivers: readonly Receiver[], results: readonly ResultLine[]): Receiver[] => {
  const settled = results.filter((r) => r.kind !== 'not-sent');
  return receivers.filter((r) => !settled.some((x) => sameReceiver(x.receiver, r)));
};

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The line over the review. */
export const planSummary = (lines: readonly PlanLine[]): string =>
  [
    `${lines.filter((l) => l.kind === 'ready').length} of ${count(lines.length, 'session')} can take it now`,
    lines.some((l) => l.kind === 'ask') ? `${lines.filter((l) => l.kind === 'ask').length} only if you tick them` : '',
    lines.some((l) => l.kind === 'no') ? `${lines.filter((l) => l.kind === 'no').length} do not get it` : '',
  ]
    .filter(Boolean)
    .join(' · ');

/** The line over the results. */
export const resultSummary = (results: readonly ResultLine[], total: number): string => {
  const n = (k: ResultLine['kind']) => results.filter((r) => r.kind === k).length;
  return [
    `Sent to ${n('sent')} of ${total}`,
    n('resuming') ? `${n('resuming')} resuming in a new tab` : '',
    n('unsure') ? `${n('unsure')} to check yourself` : '',
    n('not-sent') ? `${n('not-sent')} not sent` : '',
    results.length < total ? 'sending…' : '',
  ]
    .filter(Boolean)
    .join(' · ');
};
