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
        replyWhereShown(rows, rows, target(animal), {
          underRow,
          conversation,
          notHere: vi.fn(),
        });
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
    // An ordinary row's key is the session id, so both have the same one.
    for (const over of [{ __pinnedRow: true }, {}]) {
      const work = row('x', { accountLabel: 'work', ...over });
      expect(onShownRow([work], target(row('x')))).toBeNull();
      expect(shownRowIndex([work, row('x')], target(row('x')))).toBe(1);
      expect(shownRowIndex([row('x'), work], target(work))).toBe(1);
    }
  });

  it('without a row in the list, "Reply here" opens the conversation, which has a box', () => {
    const underRow = vi.fn();
    const conversation = vi.fn();
    const t = target(row('x'));
    const notHere = vi.fn();
    const rows = [row('a'), row('b')];
    const open = { underRow, conversation, notHere };
    replyWhereShown(rows, [...rows, row('x')], t, open);
    expect(conversation.mock.calls).toEqual([[t]]);
    // The conversation goes by the id first, and another account has one with it.
    const theirs = row('x', { accountLabel: 'work' });
    replyWhereShown(rows, [...rows, theirs], t, open);
    expect(notHere).toHaveBeenCalledTimes(1);
    expect(conversation).toHaveBeenCalledTimes(1);
    expect(underRow).not.toHaveBeenCalled();
  });
});
