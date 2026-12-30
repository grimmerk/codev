import { describe, expect, it, vi } from 'vitest';

import { PROGRAM_STATUS_SOURCE } from '../program-status';
import type { ListViewSession } from '../session-list-view';
import { RowLoad } from '../session-load/RowLoad';
import { parseQuery } from '../session-search';
import { SessionRow } from './SessionRow';
import { StopBadge } from '../usage-line/UsageLine';
import { SessionRowBadges } from './SessionRowBadges';
import type { SessionRowContext } from './session-row-context';
import { SessionRowDot } from './SessionRowDot';
import { SessionRowMatches } from './SessionRowMatches';
import { SessionRowPrompts } from './SessionRowPrompts';
import { SessionRowReply } from './SessionRowReply';
import { SessionRowTitle } from './SessionRowTitle';
import { elementsOf, fakeEvent, textOf, theElement } from './test-elements';

const row = (over: Partial<ListViewSession> = {}): ListViewSession => ({
  sessionId: 's1',
  project: '/w/widgets',
  projectName: 'widgets',
  firstUserMessage: 'build the gizmo',
  lastUserMessage: 'now test it',
  ...over,
});

const ctx = (over: Partial<SessionRowContext> = {}): SessionRowContext =>
  ({
    identityUi: { openMenu: vi.fn(), runAction: vi.fn() },
    customTitles: {},
    expiredSessions: {},
    archivedSessions: {},
    liveBySession: {},
    openSessionRowModified: vi.fn(),
    openSessionRowByClick: vi.fn(),
    selectedSessionIndex: 0,
    hoverSelectRow: vi.fn(),
    checklist: null,
    toggleMemberTick: vi.fn(),
    isFullTextSearch: false,
    fullTextMatches: {},
    expandedIndex: 0,
    parsedSearch: parseQuery(''),
    jumpableMatches: null,
    statusEntries: {},
    sessionStatuses: {},
    sessionMarks: { pins: {}, hidden: [] },
    hiddenSet: new Set(),
    searchHighlightWords: [],
    fitToRow: (text: string) => text,
    liveTitleDupes: new Set(),
    branches: {},
    togglePin: vi.fn(),
    toggleHide: vi.fn(),
    backgroundPidOf: (): undefined => undefined,
    stoppedLoops: {},
    liveOnlyActive: false,
    liveStats: false,
    isSearchingSessions: false,
    prLinks: {},
    terminalApps: {},
    terminalBadgesDiffer: false,
    searchWordsLower: [],
    sessionPreview: { userPrompt: 'both', assistantReply: true },
    previewOpenFor: () => true,
    searchSnippets: {},
    hitIndex: {},
    expandedHits: new Set(),
    setExpandedHits: vi.fn(),
    recaps: {},
    assistantResponses: {},
    rowDensity: 'comfortable',
    ...over,
  }) as unknown as SessionRowContext;

const live = (over: Record<string, unknown> = {}) =>
  ({ pid: 7, rssKb: 2048, uptimeSec: 60, registered: true, ...over }) as any;

describe('SessionRow', () => {
  it('a click opens, a ⌘-click takes the other way', () => {
    const rowContext = ctx();
    const session = row();
    const { onClick } = SessionRow({ session, index: 0, rowContext }).props;
    onClick({ metaKey: false });
    expect(rowContext.openSessionRowByClick).toHaveBeenCalledWith(session);
    expect(rowContext.openSessionRowModified).not.toHaveBeenCalled();
    onClick({ metaKey: true });
    expect(rowContext.openSessionRowModified).toHaveBeenCalledWith(
      session,
      'click',
    );
    expect(rowContext.openSessionRowByClick).toHaveBeenCalledTimes(1);
  });

  it('with the side panel, a click shows and a double-click opens', () => {
    const selectRowForPanel = vi.fn();
    const rowContext = ctx({ selectRowForPanel });
    const { onClick } = SessionRow({ session: row(), index: 3, rowContext }).props;
    onClick({ metaKey: false, detail: 1 });
    expect(selectRowForPanel).toHaveBeenCalledWith(3);
    expect(rowContext.openSessionRowByClick).not.toHaveBeenCalled();
    onClick({ metaKey: false, detail: 2 });
    expect(rowContext.openSessionRowByClick).toHaveBeenCalledTimes(1);
    onClick({ metaKey: true, detail: 1 });
    expect(rowContext.openSessionRowModified).toHaveBeenCalledTimes(1);
  });

  it('the tick box ticks and does not open the row', () => {
    const rowContext = ctx({
      checklist: {
        tickableIds: new Set(['s1']),
        tickedIds: new Set(['s1']),
      } as any,
    });
    const tree = SessionRow({ session: row(), index: 0, rowContext });
    const box = theElement(tree, (e) => 'data-row-tick' in e.props);
    const click = fakeEvent();
    box.props.onClick(click);
    expect(rowContext.toggleMemberTick).toHaveBeenCalledWith('s1');
    expect(click.calls).toEqual(['stopPropagation']);
    expect(theElement(box, (e) => e.type === 'input').props.checked).toBe(true);
  });

  it('a running member has the space of the box but no box', () => {
    const rowContext = ctx({
      checklist: {
        tickableIds: new Set(['other']),
        tickedIds: new Set(),
      } as any,
    });
    const tree = SessionRow({
      session: row({ isActive: true }),
      index: 0,
      rowContext,
    });
    expect(elementsOf(tree).some((e) => e.type === 'input')).toBe(false);
  });

  it('gives every part of the row the same context', () => {
    const rowContext = ctx();
    const tree = SessionRow({ session: row(), index: 3, rowContext });
    const parts = elementsOf(tree).filter((e) => 'rowContext' in e.props);
    expect(parts).toHaveLength(6);
    expect(parts.every((e) => e.props.rowContext === rowContext)).toBe(true);
    const indexes = parts
      .map((e) => e.props.index)
      .filter((i) => i !== undefined);
    expect(new Set(indexes)).toEqual(new Set([3]));
  });
});

describe('SessionRowDot', () => {
  const dot = (session: ListViewSession, over = {}) =>
    SessionRowDot({ session, rowContext: ctx(over) }).props.children;

  it('is empty for a session that is not running', () => {
    expect(dot(row(), { sessionStatuses: { s1: 'working' } })).toBeFalsy();
  });

  it('is still when the terminal is gone, whatever the hook last said', () => {
    const running = row({ isActive: true });
    const sessionStatuses = { s1: 'needs-attention' };
    expect(dot(running, { sessionStatuses }).props['data-moves']).toBe('waiting');
    const gone = dot(running, {
      sessionStatuses,
      liveBySession: { s1: live({ terminalGone: true }) },
    });
    expect(gone.props['data-moves']).toBeUndefined();
    expect(gone.props['data-tip']).toContain('its terminal is closed');
  });

  it('moves while it works or waits, and is another element once it is idle', () => {
    const at = (status: string) => dot(row({ isActive: true }), { sessionStatuses: { s1: status } });
    expect(['working', 'needs-attention', 'idle'].map((s) => at(s).props['data-moves'])).toEqual(['working', 'waiting', undefined]);
    expect(new Set(['working', 'needs-attention', 'idle'].map((s) => at(s).key)).size).toBe(3);
  });
});

describe('SessionRowTitle', () => {
  const text = (session: ListViewSession, over = {}) =>
    textOf(SessionRowTitle({ session, rowContext: ctx(over) }));

  it('falls back from the title to what a list captured, then the project', () => {
    const member = { __listMember: { title: 'Captured' } } as any;
    expect(text(row(), { customTitles: { s1: 'Named' } })).toContain('Named');
    expect(text(row(member))).toContain('Captured');
    expect(text(row(member), { customTitles: { s1: 'Named' } })).not.toContain(
      'Captured',
    );
    expect(text(row())).toBe('widgets');
  });

  it('tells two running sessions of one title apart by their terminal', () => {
    const over = {
      customTitles: { s1: 'Twin' },
      liveTitleDupes: new Set(['Twin']),
      liveBySession: { s1: live({ tty: 'ttys004' }) },
    };
    expect(text(row({ isActive: true }), over)).toContain('ttys004');
    expect(text(row({ isActive: false }), over)).not.toContain('ttys004');
  });
});

describe('SessionRowBadges', () => {
  const badges = (session: ListViewSession, over = {}, index = 0) => {
    const rowContext = ctx(over);
    return {
      rowContext,
      tree: SessionRowBadges({ session, index, rowContext }),
    };
  };

  it('pins from the selected row only, without opening it', () => {
    const { tree, rowContext } = badges(row());
    const pin = theElement(tree, (e) => e.props['data-tip'] === 'Pin (⌘D)');
    const click = fakeEvent();
    pin.props.onClick(click);
    expect(rowContext.togglePin).toHaveBeenCalledTimes(1);
    expect(click.calls).toEqual(['stopPropagation']);
    expect(textOf(badges(row(), {}, 1).tree)).not.toContain('📌');
  });

  it('shows process figures only in the live scope with stats on', () => {
    const shown = (over: Record<string, unknown>) =>
      textOf(
        badges(row({ isActive: true }), {
          liveBySession: { s1: live() },
          ...over,
        }).tree,
      ).includes('2MB');
    expect(shown({ liveOnlyActive: true, liveStats: true })).toBe(true);
    expect(shown({ liveOnlyActive: true, liveStats: false })).toBe(false);
    expect(shown({ liveOnlyActive: false, liveStats: true })).toBe(false);
  });

  it('shows what the session uses with all it started, and never another session’s figures', () => {
    const load = (sessionId: string) => ({
      pid: 7, sessionId, cpu: 243, rssKb: 2900 * 1024, processes: 9, adopted: 0, own: { cpu: 3, rssKb: 2048 },
      programs: [{ name: 'vitest', processes: 8, cpu: 240, rssKb: 2600 * 1024 }],
    });
    const text = (sessionId: string) => {
      const { tree } = badges(row({ isActive: true }), {
        liveOnlyActive: true, liveStats: true, liveBySession: { s1: live() }, loadByPid: new Map([[7, load(sessionId)]]),
      });
      return { load: elementsOf(tree).some((e) => e.type === RowLoad), own: textOf(tree).includes('2MB') };
    };
    expect(text('s1')).toEqual({ load: true, own: false });
    // The number of the process that ended is another session's now, and this list is older than the figures.
    expect(text('s2')).toEqual({ load: false, own: true });
  });

  it('warns about an unregistered process even with stats off', () => {
    const { tree } = badges(row({ isActive: true }), {
      liveOnlyActive: true,
      liveBySession: { s1: live({ registered: false }) },
    });
    expect(textOf(tree)).toContain('unregistered');
    expect(textOf(tree)).not.toContain('2MB');
  });

  it('names the terminal only when it tells this row from another', () => {
    const text = (terminalBadgesDiffer: boolean) =>
      textOf(
        badges(row({ isActive: true }), {
          terminalApps: { s1: 'ghostty' },
          terminalBadgesDiffer,
        }).tree,
      );
    expect(text(true)).toContain('ghostty');
    expect(text(false)).not.toContain('ghostty');
  });
});

describe('SessionRowPrompts', () => {
  const prompts = (over = {}, session = row()) =>
    SessionRowPrompts({ session, index: 0, rowContext: ctx(over) });

  it('renders no line at all when there is nothing to show', () => {
    expect(prompts({ previewOpenFor: () => false })).toBeNull();
    expect(
      prompts({ sessionPreview: { userPrompt: 'none', assistantReply: true } }),
    ).toBeNull();
  });

  it('leaves out a first prompt that repeats the title, unless a search is after it', () => {
    const over = { customTitles: { s1: 'build the gizmo' } };
    expect(textOf(prompts(over))).toBe('now test it');
    expect(
      textOf(
        prompts({
          ...over,
          isSearchingSessions: true,
          searchHighlightWords: ['gizmo'],
        }),
      ),
    ).toContain('build the gizmo');
  });
});

describe('SessionRowMatches', () => {
  const hit = (promptIndex: number, snippet: string) => ({
    promptIndex,
    snippet,
    at: 1000,
  });
  const search = (hits: ReturnType<typeof hit>[], over = {}) => ({
    isSearchingSessions: true,
    searchHighlightWords: ['gizmo'],
    parsedSearch: parseQuery('gizmo'),
    searchSnippets: { s1: { hits, promptCount: 9, reasons: [] } },
    ...over,
  });
  const matches = (over: Record<string, unknown>, session = row()) => {
    const rowContext = ctx(over);
    return {
      rowContext,
      tree: SessionRowMatches({ session, index: 0, rowContext }),
    };
  };

  it('is nothing outside a search', () => {
    const over = search([hit(4, 'a gizmo')], { isSearchingSessions: false });
    expect(matches(over).tree).toBeNull();
  });

  it('shows a middle prompt, and not one that the row already shows', () => {
    expect(textOf(matches(search([hit(4, 'a gizmo')])).tree)).toContain('#5');
    expect(matches(search([hit(0, 'build the gizmo')])).tree).toBeNull();
  });

  it('a click on the line opens the conversation there, not the session', () => {
    const { tree, rowContext } = matches(search([hit(4, 'a gizmo')]));
    const line = theElement(tree, (e) => 'data-search-match-line' in e.props);
    const click = fakeEvent();
    line.props.onClick(click);
    expect(click.calls).toEqual(['stopPropagation']);
    expect(rowContext.identityUi.runAction).toHaveBeenCalledWith(
      'conversation',
      expect.objectContaining({
        sessionId: 's1',
        jumpTo: { at: 1000, find: 'gizmo' },
      }),
    );
  });

  it('folds the further lines of a compact row that is not open', () => {
    const over = search([hit(4, 'a gizmo')], {
      rowDensity: 'compact',
      expandedIndex: 5,
      assistantResponses: { s1: 'the gizmo works' },
      previewOpenFor: () => false,
    });
    expect(textOf(matches(over).tree)).toContain('+1');
    expect(textOf(matches({ ...over, expandedIndex: 0 }).tree)).toContain(
      'the gizmo works',
    );
  });
});

describe('SessionRowReply', () => {
  const reply = (over = {}, session = row()) =>
    SessionRowReply({ session, index: 0, rowContext: ctx(over) });
  const recap = { recap: { text: 'where we are', at: '' } };

  it('puts what blocks it first, then the recap, then the reply', () => {
    const blocked = {
      s1: { source: PROGRAM_STATUS_SOURCE, state: 'blocked', msg: 'Allow it?' },
    };
    const assistantResponses = { s1: 'all done' };
    const member = row({ isActive: true, __listMember: recap } as any);
    const over = { assistantResponses, statusEntries: blocked };
    expect(textOf(reply(over, member))).toContain('Allow it?');
    expect(textOf(reply({ assistantResponses }, member))).toContain(
      'where we are',
    );
    expect(textOf(reply({ assistantResponses }))).toContain('all done');
  });

  it('the reply can be switched off, the recap cannot', () => {
    const sessionPreview = { userPrompt: 'both', assistantReply: false };
    const over = { sessionPreview, assistantResponses: { s1: 'all done' } };
    expect(reply(over)).toBeNull();
    expect(textOf(reply(over, row({ __listMember: recap } as any)))).toContain(
      'where we are',
    );
  });

  it('stopped by a usage limit: a mark, until it works again; not in "Waiting for you"', () => {
    const stop = { text: "You've hit your weekly limit", at: 1_000_000, resetAt: null as number | null };
    const marked = (over: Record<string, unknown>, status?: string, second = 0) =>
      elementsOf(SessionRowBadges({ index: 0, session: row(over), rowContext: ctx({ limitStops: { s1: stop }, statusEntries: status ? { s1: { status, timestamp: second } } : {} }) })).some((e) => e.type === StopBadge);
    // No hook fires at a limit, so the file still says what was before it.
    expect([marked({}), marked({}, 'working', 990), marked({}, 'needs-attention', 1010), marked({}, 'idle', 1010)]).toEqual([true, true, true, true]);
    expect(marked({}, 'working', 1010)).toBe(false);
    expect(marked({ sessionId: 's2' })).toBe(false);
  });
});
