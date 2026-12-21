import { describe, expect, it } from 'vitest';

import type { ListViewSession } from '../session-list-view';
import type { SessionListMember } from '../session-lists';
import { liveTitleDupesOf } from './title-dupes';

const row = (
  sessionId: string,
  extra: Partial<ListViewSession> = {},
): ListViewSession => ({
  sessionId,
  ...extra,
});

describe('liveTitleDupesOf', () => {
  it('names a title two live rows share, and only those', () => {
    const dupes = liveTitleDupesOf({
      displayedSessions: [
        row('a', { isActive: true }),
        row('b', { isActive: true }),
        row('c', { isActive: true }),
      ],
      customTitles: { a: 'fix login', b: 'fix login', c: 'other' },
    });
    expect([...dupes]).toEqual(['fix login']);
  });

  it('ignores rows that are not running', () => {
    const dupes = liveTitleDupesOf({
      displayedSessions: [row('a', { isActive: true }), row('b')],
      customTitles: { a: 'same', b: 'same' },
    });
    expect(dupes.size).toBe(0);
  });

  it("falls back to a saved list's captured title", () => {
    const member = { sessionId: 'b', title: 'same' } as SessionListMember;
    const dupes = liveTitleDupesOf({
      displayedSessions: [
        row('a', { isActive: true }),
        row('b', { isActive: true, __listMember: member }),
      ],
      customTitles: { a: 'same' },
    });
    expect([...dupes]).toEqual(['same']);
  });

  it('prefers the enrichment title over the captured one when a row has both', () => {
    const member = { sessionId: 'b', title: 'same' } as SessionListMember;
    const dupes = liveTitleDupesOf({
      displayedSessions: [
        row('a', { isActive: true }),
        row('b', { isActive: true, __listMember: member }),
      ],
      customTitles: { a: 'same', b: 'renamed' },
    });
    expect(dupes.size).toBe(0);
  });
});
