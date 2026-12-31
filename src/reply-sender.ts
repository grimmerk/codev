/**
 * The renderer's side of sending a reply to a session: what to do with the
 * answer `deliverReply` gave, and the keys of the quick reply under a
 * Sessions row (`r`). Pure; the React parts are in reply-sender-ui.tsx.
 *
 * Where a reply goes is decided in ONE place, main's `deliverReply`
 * (session-reply.ts → `planLiveReply`): the conversation view (⌘O), the
 * quick reply and the remote page all send through it, and a new route (a
 * background session with no attach viewer, say) is added there, not here.
 * The renderer only sends, and turns a refusal it can act on into a second,
 * explicit button.
 */
import { isQuoting } from './quote-reply/quote-draft';
import type { ReplyResult } from './session-reply';

/**
 * Refusals the person can answer with one more click: send anyway (busy),
 * resume with the text (stopped), attach in a new tab (background session
 * with no viewer). Everything else is the outcome as it is.
 */
export const PENDING_VIAS = [
  'confirm-busy',
  'confirm-resume',
  'background',
  // A background session waiting at a prompt, or one whose transcript did
  // not show the text: attaching it is how to see what happened.
  'background-waiting',
  'background-unconfirmed',
] as const;

/** A pending refusal whose button attaches the background session in a new tab. */
export const isAttachVia = (via: string): boolean =>
  via === 'background' || via === 'background-waiting' || via === 'background-unconfirmed';

/**
 * A Send-anyway question about a background session with no viewer (it
 * carries the pid) also offers to attach it instead, beside Send anyway.
 */
export const offersAttach = (pending: ReplyResult): boolean => pending.via === 'confirm-busy' && !!pending.pid;

/**
 * How long a send runs before the button says a background session takes a
 * while: a reply typed into a tab returns in well under a second, a hidden
 * `claude --resume` (background-reply.ts) in ~8 s or more.
 */
export const SLOW_SEND_MS = 1500;

/** The hint under a reply box for a background session with no attach viewer. */
export const BACKGROUND_REPLY_HINT =
  'A background session: handed over as its next turn by a hidden claude --resume, not typed anywhere — several seconds, longer on a busy machine.';

/**
 * The Send button's label while a reply is on its way: the background note
 * only for a background session (`slow` is already false for any other).
 */
export const sendingLabel = (slow: boolean): string =>
  slow ? 'Sending… (a background session takes ~8 s)' : 'Sending…';

/** Said when the message Claude got held more than the reply. Pure. */
export const wentAlongNote = (extra: string, max = 160): string => {
  const line = Array.from(extra.replace(/\s+/g, ' ').trim());
  return `Text that was waiting in its input box went along, in the same message: “${line.length > max ? `${line.slice(0, max - 1).join('')}…` : line.join('')}”`;
};

/**
 * For a banner, when a reply did not go out and its box is closed, so that
 * nobody can see the answer there. Null: it went out. Pure.
 */
export const refusedAwayNote = (title: string | undefined, result: Pick<ReplyResult, 'ok' | 'via' | 'message' | 'maybeDelivered'> | null): string | null => {
  if (result?.ok) return null;
  const said = (result?.message ?? 'The request failed').trim().replace(/[.…]?$/, '.');
  // After a failure on the way it may be there already: "not sent" would make somebody send it twice.
  const unsure = !result || !!result.maybeDelivered || result.via === 'error';
  return `${unsure ? 'Your reply to' : 'Not sent to'} “${title || 'the session'}”: ${said} Your text is still in its reply box.`;
};

export type ReplyStep = { kind: 'pending'; result: ReplyResult } | { kind: 'outcome'; result: ReplyResult };

export const replyStep = (result: ReplyResult): ReplyStep =>
  !result.ok && (PENDING_VIAS as readonly string[]).includes(result.via)
    ? { kind: 'pending', result }
    : { kind: 'outcome', result };

/** The second button's label for a pending refusal. */
export const pendingActionLabel = (via: string): string =>
  via === 'confirm-busy' ? 'Send anyway' : isAttachVia(via) ? 'Attach in a new tab' : 'Resume with this message';

/** What confirming a pending refusal sends again (not used for the attach vias). */
export const confirmExtra = (
  pending: ReplyResult,
): { confirmBusy: string } | { resumeIfNotRunning: true } =>
  pending.via === 'confirm-busy' ? { confirmBusy: pending.confirmKey ?? '' } : { resumeIfNotRunning: true };

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** An IME is composing: its Enter picks a candidate, it is not ours. */
  isComposing?: boolean;
  /** 229: the key went to an IME (Chromium may leave `isComposing` unset on it). */
  keyCode?: number;
  /** The physical key (`KeyR`): on macOS ⌥R reports `key` as `®`, so ⌥R is read from here. */
  code?: string;
}

/**
 * Does the key belong to an input method? The repo's one IME rule, the same
 * as the command palette's (`composing` in command-palette-ui.tsx):
 * `isComposing`, or `keyCode` 229.
 */
export const isImeKey = (e: Partial<KeyLike>): boolean => !!e.isComposing || e.keyCode === 229;

/**
 * Does this key in the Sessions search box open the quick reply under the
 * selected row?
 *
 * `⌥R` (read from the physical key, since macOS reports `®`): yes whenever a
 * replyable row is highlighted — with text in the box too, however the row
 * got selected — because no letter is typed while ⌥ is held. Still no with
 * ⌘ / ⌃ / ⇧ or while an IME composes.
 *
 * Plain `r`: only when it cannot be typing:
 * - the box is empty — with text in it, `r` is the next letter of a search;
 * - the selected row was picked by the keyboard (↑↓, PageUp/PageDown) and
 *   nothing has moved the selection since — a row under a resting pointer,
 *   or one a click selected, does not count, or the first letter of a
 *   search ("review…") would open a reply box;
 * - the row is a session that can be replied to (not a process with no
 *   session id, not an expired session whose transcript is gone);
 * - no modifier (⇧R is a capital R someone is typing).
 */
export const quickReplyKeyOpens = ({ replyable, ...facts }: RowKeyFacts & { replyable: boolean }): boolean => {
  const { e } = facts;
  // ⌥R works anywhere, a search or filter included: no letter is typed with
  // ⌥ held, so it cannot be the next letter of a query. It opens on the row
  // the list highlights, however it got there.
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !isImeKey(e)) {
    return e.code === 'KeyR' && facts.selectedIndex >= 0 && replyable;
  }
  return rowKeyActs('r', { ...facts, actsOn: replyable });
};

interface RowKeyFacts {
  e: KeyLike;
  searchText: string;
  selectedIndex: number;
  pickedByKeyboard: boolean;
}

/** The rule of plain `r` for any letter that acts on the highlighted row (`d` in "Waiting for you"). */
export const rowKeyActs = (letter: string, facts: RowKeyFacts & { actsOn: boolean }): boolean => {
  const { e } = facts;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || isImeKey(e)) return false;
  return e.key === letter && facts.searchText === '' && facts.selectedIndex >= 0 && facts.pickedByKeyboard && facts.actsOn;
};

/**
 * Where the Sessions selection goes when the list under it is replaced — a
 * search typed or cleared, a scope, a fold or a chip toggled: the first row
 * while the search box has text (the best match, which Enter opens), and NO
 * row while it is empty.
 *
 * Why no row: plain `r` opens the quick reply only on a row the arrow keys
 * picked (quickReplyKeyOpens), so that the first letter of a search typed
 * into an empty box is never taken. A first row highlighted by a reset
 * looked exactly like a picked one, yet `r` typed into the box — the one
 * row of the list where ↓ then `r` did not reply, because ↓ was never
 * needed to reach it. With no row highlighted, ↓ picks the first row like
 * any other, and a highlight on an empty box always means `r` replies
 * (the pointer's highlight aside: a resting mouse never counts).
 */
export const selectionAfterReset = (searchText: string): number => (searchText !== '' ? 0 : -1);

/**
 * The text the box should hold after `sent` was delivered: empty when it
 * still holds exactly what was sent, otherwise what the person typed while
 * the reply was on its way (it is not the reply, so it is not cleared).
 * Quotes added meanwhile stand under the sent text (`addQuoteToBox`) and are
 * the next reply alone: with it they would send it a second time.
 */
export const textAfterSent = (current: string, sent: string): string => {
  if (current === sent) return '';
  const added = current.startsWith(`${sent}\n`) ? current.slice(sent.length + 1) : '';
  return isQuoting(added) ? added : current;
};

/**
 * A key in the quick reply's box: Enter sends, ⇧Enter (or ⌥Enter) is a new
 * line — the textarea's own default, so the caller lets it through — Esc
 * closes it (the text stays as a draft), anything else types.
 */
export const quickReplyKey = (e: KeyLike): 'send' | 'newline' | 'close' | 'type' => {
  // An input method's own keys first: its Esc cancels the composition and
  // its Enter picks a candidate; neither is ours.
  if (isImeKey(e)) return 'type';
  if (e.key === 'Escape') return 'close';
  if (e.key !== 'Enter') return 'type';
  // The same rule as the conversation view's reply box.
  return e.shiftKey || e.altKey ? 'newline' : 'send';
};

/** Is the person in a text field that is not this reply box? Its next words and their ↩ must stay there. */
export const isOtherField = (at: Element | null, box: Element | null): boolean => !!at && at !== box && at.matches('input, textarea');

/** Do the keys stay with whoever has them when an answer comes? Yes, unless nobody has them (Send was clicked) or the box's own `frame` does. */
export const keysStayWith = (at: Element | null, box: Element | null, frame: string): boolean =>
  !!at && at !== document.body && (isOtherField(at, box) || !at.closest(frame));
