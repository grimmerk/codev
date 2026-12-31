import { describe, expect, it, vi } from 'vitest';

import { identityTargetOf } from '../session-identity-ui';
import type { ListViewSession } from '../session-list-view';
import { onShownRow, replyWhereShown, shownRowIndex } from './shown-row';

const row = (
  sessionId: string,
  over: Record<string, unknown> = {},
): ListViewSession => ({
  sessionId,
  project: `/w/${sessionId}`,
  projectName: sessionId,
  accountLabel: 'main',
  ...over,
});
const target = (s: ListViewSession) => identityTargetOf(s, {})!;
/** The rows that the list can have for a session whose animal is `x`, each with a key of its own. */
const as: [string, Record<string, unknown>][] = [
  ['pinned', { __pinnedRow: true }],
  ['in "Waiting for you"', { __waiting: { session: { account: 'main' } } }],
  ['in "Since you were away"', { __away: { account: 'main' } }],
  ['a process of the live view', { __live: { pid: 7 } }],
  ['an ordinary row', {}],
];

describe('the row that a menu on an animal means', () => {
  it.each(as)(
    'is that session’s: %s; "Reply here" opens the box there',
    (_name, over) => {
      const animals = [row('x'), row('x', { __live: { pid: 9 } })];
      const rows = [row('a', { __pinnedRow: true }), row('x', over), row('b')];
      for (const animal of animals) {
        const underRow = vi.fn();
        const conversation = vi.fn();
        replyWhereShown(rows, target(animal), { underRow, conversation });
        expect(underRow.mock.calls).toEqual([
          [{ ...target(animal), rowKey: target(rows[1]).rowKey }],
        ]);
        expect(conversation).not.toHaveBeenCalled();
      }
    },
  );

  it('is the row that was clicked, when the session has two', () => {
    const rows = [row('x', { __pinnedRow: true }), row('x')];
    expect(rows.map((s) => shownRowIndex(rows, target(s)))).toEqual([0, 1]);
  });

  it('is never the one of another account with the same session id', () => {
    const rows = [row('x', { accountLabel: 'work', __pinnedRow: true })];
    expect(onShownRow(rows, target(row('x')))).toBeNull();
  });

  it('without a row in the list, "Reply here" opens the conversation, which has a box', () => {
    const underRow = vi.fn();
    const conversation = vi.fn();
    const t = target(row('x'));
    replyWhereShown([row('a'), row('b')], t, { underRow, conversation });
    expect(conversation.mock.calls).toEqual([[t]]);
    expect(underRow).not.toHaveBeenCalled();
  });
});
