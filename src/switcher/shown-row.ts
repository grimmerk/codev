/**
 * The row on screen that a menu or a key means. What was clicked need not be
 * that row: an animal of the thin row (src/session-room) is a session, which
 * can stand in the list as a pinned one or in "Waiting for you"; and a row
 * can get another key, or leave, while its menu is open.
 */
import { isRowOf } from '../session-panel/use-session-panel';
import { IdentityTarget, sessionRowKey } from '../session-identity-ui';
import type { ListViewSession } from '../session-list-view';

/** -1: that session has no row now. */
export const shownRowIndex = (
  rows: readonly ListViewSession[],
  target: Pick<IdentityTarget, 'rowKey' | 'sessionId' | 'accountLabel'>,
): number => {
  // An ordinary row's key is the session id alone, which two accounts can share.
  const theirs = (s: ListViewSession) =>
    !!s.accountLabel &&
    !!target.accountLabel &&
    s.accountLabel !== target.accountLabel;
  const same = rows.findIndex(
    (s) => sessionRowKey(s) === target.rowKey && !theirs(s),
  );
  return same >= 0 ? same : rows.findIndex((s) => isRowOf(s, target));
};

/** The same target, on the row it has now; null without one. */
export const onShownRow = (
  rows: readonly ListViewSession[],
  target: IdentityTarget,
): IdentityTarget | null => {
  const row = rows[shownRowIndex(rows, target)];
  return row ? { ...target, rowKey: sessionRowKey(row) } : null;
};

/**
 * "Reply here" without the side panel: the box under the session's row. With
 * no row for it to stand under, its conversation, which has a box as well;
 * but not when another account has a session with this id (`all` knows it):
 * the conversation goes by the id first, and could be that one's.
 */
export const replyWhereShown = (
  rows: readonly ListViewSession[],
  all: readonly ListViewSession[],
  target: IdentityTarget,
  open: {
    underRow: (target: IdentityTarget) => void;
    conversation: (target: IdentityTarget) => void;
    notHere: () => void;
  },
): void => {
  const shown = onShownRow(rows, target);
  if (shown) open.underRow(shown);
  else if (
    all.some((s) => s.sessionId === target.sessionId && !isRowOf(s, target))
  )
    open.notHere();
  else open.conversation(target);
};
