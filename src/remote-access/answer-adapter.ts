/**
 * An open question answered from the phone page. It goes the way every answer
 * goes (`src/session-asks.ts`: one list of open requests, one nonce, one look
 * for a stale one); this file adds the page's own rule, the second tap.
 *
 * The first request sends nothing. It is refused with `confirm-answer`, the
 * answer in words as the Mac understood it, and a key for exactly this answer
 * to exactly this question. Only a request that brings that key back is
 * applied; with other choices, or after the question changed, it is a first
 * tap again or refused.
 *
 * Questions only: a permission prompt (Allow / Deny) cannot be answered here,
 * whatever the request says (docs/pill-permission-approval-design.md § 7).
 */
import * as crypto from 'crypto';

import type { SessionAsks } from '../session-asks';

/** A request body, checked only for its shape (server.ts). */
export interface RemoteAnswer {
  /** The session. */
  id: string;
  /** The question's request id and nonce, as `GET /api/session` gave them. */
  request: string;
  nonce: string;
  choices: unknown;
  /** The key of the answer the person confirmed. */
  confirm?: string;
}

export interface RemoteAnswerResult {
  ok: boolean;
  /** `sent`, `confirm-answer` (tap again), `incomplete` (still open), `over` (nothing to answer any more). */
  via: 'sent' | 'confirm-answer' | 'incomplete' | 'over';
  message: string;
  /** With `confirm-answer`: what `confirm` must be. */
  key?: string;
}

const clip = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const keyOf = (a: RemoteAnswer, answers: Record<string, string>): string =>
  crypto.createHash('sha256').update(JSON.stringify([a.id, a.request, answers])).digest('hex').slice(0, 32);

export const answerFromPhone = (asks: Pick<SessionAsks, 'check' | 'answer'>, a: RemoteAnswer): RemoteAnswerResult => {
  const seen = asks.check(a.request, a.id, a.nonce, a.choices);
  if (seen.ok === false) return { ok: false, via: seen.open ? 'incomplete' : 'over', message: seen.message };
  const key = keyOf(a, seen.answers);
  if (a.confirm !== key) {
    const lines = Object.entries(seen.answers).map(([q, answer]) => `${clip(q, 120)}\n→ ${clip(answer, 400)}`);
    return { ok: false, via: 'confirm-answer', message: `Send this answer?\n${lines.join('\n')}`, key };
  }
  const sent = asks.answer(a.request, a.id, a.nonce, a.choices);
  return sent.ok === false
    ? { ok: false, via: sent.open ? 'incomplete' : 'over', message: sent.message }
    : { ok: true, via: 'sent', message: 'Sent.' };
};
