// Pin groups (item 18): the store transitions, the zone arrangement, and the
// `group:` search term. Store tests write to a temp dir, never the real store.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { cleanGroupName, GROUP_NAME_MAX, groupKeyOf } from './pin-groups';
import {
  buildSessionListView,
  BuildListViewArgs,
  groupPinnedRows,
} from './session-list-view';
import {
  emptyMarks,
  mutateMarksFile,
  normalizeMarks,
  pinGroups,
  readMarksFileResult,
  restorePinsInFile,
  SessionMarks,
  unpinManyInFile,
  withHidden,
  withoutGroup,
  withPin,
  withPinGroup,
  withRenamedGroup,
  writeMarksFile,
} from './session-marks';
import {
  compileQuery,
  highlightNeedles,
  mainSideQuery,
  parseQuery,
  rendererOnlyQuery,
} from './session-search';

const pinOf = (id: string, pinnedAt = '2026-01-01T00:00:00.000Z') => ({
  pinnedAt,
  cwd: `/repo/${id}`,
});

/** Pins a, b, c; a and b in `Work`, c ungrouped; `junk` hidden. */
const fixture = (): SessionMarks => {
  let m = emptyMarks();
  for (const id of ['a', 'b', 'c']) m = withPin(m, id, pinOf(id));
  m = withPinGroup(m, ['a', 'b'], 'Work');
  return withHidden(m, 'junk');
};

const groupsById = (m: SessionMarks) =>
  Object.fromEntries(Object.entries(m.pins).map(([id, p]) => [id, p.group]));

describe('group names', () => {
  it('cleans what the user typed: collapses whitespace, caps, empty = no group', () => {
    expect(cleanGroupName('  my   project ')).toBe('my project');
    expect(cleanGroupName('   ')).toBeNull();
    expect(cleanGroupName(42)).toBeNull();
    // A cap that lands on a space must not leave it behind.
    const long = `${'x'.repeat(GROUP_NAME_MAX - 1)} tail`;
    const cleaned = cleanGroupName(long);
    expect(cleaned).toBe('x'.repeat(GROUP_NAME_MAX - 1));
    expect(cleanGroupName(cleaned)).toBe(cleaned);
  });

  it('compares through one key, so a hand-edited name is the same group', () => {
    expect(groupKeyOf(' work ')).toBe('work');
    expect(groupKeyOf('')).toBeNull();
    expect(groupKeyOf(null)).toBeNull();
    expect(groupKeyOf(7)).toBeNull();
  });
});

describe('pin group transitions', () => {
  it('assigns pins to a group and ignores ids that are not pinned', () => {
    const m = withPinGroup(fixture(), ['c', 'not-pinned'], 'Side');
    expect(groupsById(m)).toEqual({ a: 'Work', b: 'Work', c: 'Side' });
    expect(m.pins['not-pinned']).toBeUndefined();
    expect(m.hidden).toEqual(['junk']);
  });

  it('a blank group ungroups', () => {
    const m = withPinGroup(fixture(), ['a'], '  ');
    expect(groupsById(m)).toEqual({ a: null, b: 'Work', c: null });
  });

  it('joins an existing group that differs only in case instead of making a twin', () => {
    const m = withPinGroup(fixture(), ['c'], ' work ');
    expect(m.pins.c.group).toBe('Work');
    expect(pinGroups(m)).toEqual(['Work']);
  });

  it('renames every pin of the group, and only those', () => {
    let m = fixture();
    // A hand-edited spelling of the same group is renamed with it.
    m = { ...m, pins: { ...m.pins, b: { ...m.pins.b, group: ' Work ' } } };
    m = withPinGroup(m, ['c'], 'Other');
    const r = withRenamedGroup(m, 'Work', 'Client X');
    expect(groupsById(r)).toEqual({ a: 'Client X', b: 'Client X', c: 'Other' });
  });

  it('renaming onto an existing group merges into it, keeping its spelling', () => {
    const m = withPinGroup(fixture(), ['c'], 'Other');
    const r = withRenamedGroup(m, 'Work', 'other');
    expect(groupsById(r)).toEqual({ a: 'Other', b: 'Other', c: 'Other' });
  });

  it('a case-only rename of the group itself is taken as typed', () => {
    const r = withRenamedGroup(fixture(), 'Work', 'WORK');
    expect(groupsById(r)).toEqual({ a: 'WORK', b: 'WORK', c: null });
  });

  it('a blank new name changes nothing (deleting is its own action)', () => {
    const m = fixture();
    expect(withRenamedGroup(m, 'Work', '   ')).toEqual(m);
  });

  it('deleting a group ungroups its pins and never unpins them', () => {
    const m = withPinGroup(fixture(), ['c'], 'Other');
    const r = withoutGroup(m, 'Work');
    expect(Object.keys(r.pins).sort()).toEqual(['a', 'b', 'c']);
    expect(groupsById(r)).toEqual({ a: null, b: null, c: 'Other' });
    expect(r.pins.a.pinnedAt).toBe(m.pins.a.pinnedAt);
    expect(r.hidden).toEqual(['junk']);
  });

  it('pinning a session that is already pinned keeps its group', () => {
    const m = withPin(fixture(), 'a', pinOf('a', '2026-05-05T00:00:00.000Z'));
    expect(m.pins.a.group).toBe('Work');
  });

  it('does not mutate its input', () => {
    const m = fixture();
    const snapshot = JSON.stringify(m);
    withPinGroup(m, ['c'], 'X');
    withRenamedGroup(m, 'Work', 'Y');
    withoutGroup(m, 'Work');
    expect(JSON.stringify(m)).toBe(snapshot);
  });

  it('lists groups in use in zone order', () => {
    const m = withPinGroup(fixture(), ['c'], 'apple');
    expect(pinGroups(m)).toEqual(['apple', 'Work']);
  });
});

describe('pin groups in the store file', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-pin-groups-'));
    file = path.join(dir, 'session-marks.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('loads a store an older build wrote (every group null) as authoritative', () => {
    const older =
      '{"version":1,"pins":{"a":{"pinnedAt":"2026-01-01T00:00:00.000Z","cwd":"/r","group":null}},"hidden":[]}\n';
    fs.writeFileSync(file, older);
    const read = readMarksFileResult(file);
    expect(read.known).toBe(true);
    expect(pinGroups(read.marks)).toEqual([]);
  });

  // The lesson of PR #147: a normalizer that is not its own fixed point makes
  // the store refuse every write after the first. Groups are written through
  // the same mutate path, so a store holding them must read back as written.
  it('a store with groups reads back authoritative — normalize is a fixed point', () => {
    const long = `${'y'.repeat(GROUP_NAME_MAX - 1)} cut-here`;
    mutateMarksFile(file, () => withPinGroup(fixture(), ['c'], long));
    const read = readMarksFileResult(file);
    expect(read.known).toBe(true);
    expect(normalizeMarks(read.marks)).toEqual(read.marks);
    expect(
      normalizeMarks(JSON.parse(JSON.stringify(normalizeMarks(read.marks)))),
    ).toEqual(read.marks);
    // A second mutation is accepted, so the first did not poison the store.
    const again = mutateMarksFile(file, (p) => withRenamedGroup(p, 'Work', 'W2'));
    expect(again.known).toBe(true);
    expect(groupsById(readMarksFileResult(file).marks)).toEqual({
      a: 'W2',
      b: 'W2',
      c: 'y'.repeat(GROUP_NAME_MAX - 1),
    });
  });

  it('refuses group changes on an unreadable store, leaving it byte-identical', () => {
    const corrupt = '{"version":1,"pins":{},"hidden":[],"future":true}';
    fs.writeFileSync(file, corrupt);
    expect(mutateMarksFile(file, (p) => withPinGroup(p, ['a'], 'X')).known).toBe(false);
    expect(mutateMarksFile(file, (p) => withRenamedGroup(p, 'A', 'B')).known).toBe(false);
    expect(mutateMarksFile(file, (p) => withoutGroup(p, 'A')).known).toBe(false);
    expect(fs.readFileSync(file, 'utf-8')).toBe(corrupt);
  });

  it('unpin all of a group and its undo put the pins back in that group', () => {
    writeMarksFile(file, fixture());
    const res = unpinManyInFile(file, ['a', 'b']);
    expect(Object.keys(res.marks.pins)).toEqual(['c']);
    const restored = restorePinsInFile(file, res.removed);
    expect(restored.known).toBe(true);
    expect(groupsById(restored.marks)).toEqual({ a: 'Work', b: 'Work', c: null });
  });
});

describe('groupPinnedRows', () => {
  const rows = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => ({ sessionId: id }));
  const pins = {
    r1: { group: 'beta' },
    r2: { group: null },
    r3: { group: 'Alpha' },
    r4: { group: ' beta ' },
    r5: {},
  };

  it('puts ungrouped pins first, then groups by name, keeping row order inside each', () => {
    const z = groupPinnedRows(rows, pins);
    expect(z.rows.map((r) => r.sessionId)).toEqual(['r2', 'r5', 'r3', 'r1', 'r4']);
    expect(z.sections).toEqual([
      { group: null, sessionIds: ['r2', 'r5'], collapsed: false, headerIndex: 0 },
      { group: 'Alpha', sessionIds: ['r3'], collapsed: false, headerIndex: 2 },
      { group: 'beta', sessionIds: ['r1', 'r4'], collapsed: false, headerIndex: 3 },
    ]);
  });

  it('a collapsed group keeps its header and count but contributes no rows', () => {
    const z = groupPinnedRows(rows, pins, new Set(['Alpha']));
    expect(z.rows.map((r) => r.sessionId)).toEqual(['r2', 'r5', 'r1', 'r4']);
    expect(z.sections[1]).toEqual({
      group: 'Alpha',
      sessionIds: ['r3'],
      collapsed: true,
      headerIndex: 2,
    });
    // The next header sits where the folded one does: both above row 2.
    expect(z.sections[2].headerIndex).toBe(2);
  });

  it('a trailing collapsed group points one past the last visible zone row', () => {
    const z = groupPinnedRows(rows, pins, new Set(['beta']));
    expect(z.rows).toHaveLength(3);
    expect(z.sections[2]).toMatchObject({ group: 'beta', headerIndex: 3, collapsed: true });
  });

  it('with no groups at all, one ungrouped section — the zone as it was', () => {
    const z = groupPinnedRows(rows.slice(0, 2), { r1: {}, r2: { group: null } });
    expect(z.sections).toEqual([
      { group: null, sessionIds: ['r1', 'r2'], collapsed: false, headerIndex: 0 },
    ]);
  });
});

describe('buildSessionListView with pin groups', () => {
  const s = (id: string, t: number) => ({ sessionId: id, lastTimestamp: t, messageCount: 30 });
  const sessions = [s('p1', 900), s('p2', 800), s('free', 700), s('p3', 600)];
  const pins = {
    p1: { pinnedAt: '2026-01-01T00:00:00Z', group: 'G' },
    p2: { pinnedAt: '2026-01-01T00:00:00Z', group: null },
    p3: { pinnedAt: '2026-01-01T00:00:00Z', group: 'G' },
  };
  const build = (over: Partial<BuildListViewArgs> = {}) =>
    buildSessionListView({
      sessions,
      allSessions: sessions,
      extraPinnedSessions: [],
      pins,
      hidden: [],
      activePids: {},
      hasCustomTitle: () => false,
      hasPrLink: () => false,
      isSearching: false,
      pinnedOnly: false,
      pinnedCollapsed: false,
      minorsExpanded: false,
      activeDetectionReady: true,
      ...over,
    });
  const ids = (rows: { sessionId: string }[]) => rows.map((r) => r.sessionId);

  it('renders the zone in section order above the timeline', () => {
    const v = build();
    expect(ids(v.displayedSessions)).toEqual(['p2', 'p1', 'p3', 'free']);
    expect(v.pinSections.map((x) => x.group)).toEqual([null, 'G']);
    expect(v.minorFoldHeaderIndex).toBe(4);
  });

  it('a collapsed group folds its rows out of the zone without dropping them into the timeline', () => {
    const v = build({ collapsedPinGroups: new Set(['G']) });
    expect(ids(v.displayedSessions)).toEqual(['p2', 'free']);
    expect(v.pinSections[1]).toMatchObject({ group: 'G', collapsed: true, sessionIds: ['p1', 'p3'] });
    // Every pin is still counted by the zone.
    expect(ids(v.pinnedRows).sort()).toEqual(['p1', 'p2', 'p3']);
  });

  it('search and the ungrouped zone ignore group collapse — nothing pinned goes missing', () => {
    const searching = build({ isSearching: true, collapsedPinGroups: new Set(['G']) });
    expect(ids(searching.displayedSessions)).toEqual(['p1', 'p2', 'free', 'p3']);
    expect(searching.pinSections).toEqual([]);
    const flat = build({ pinnedCollapsed: true, collapsedPinGroups: new Set(['G']) });
    expect(ids(flat.displayedSessions)).toEqual(['p1', 'p2', 'free', 'p3']);
    expect(flat.pinSections).toEqual([]);
  });
});

describe('group: in the search language', () => {
  const target = (group?: string) => ({ sessionId: 'x', text: 'hello', group, isPinned: !!group });

  it('matches the pin group by substring, case-insensitively, and never an ungrouped row', () => {
    const m = compileQuery(parseQuery('group:clie'));
    expect(m.test(target('Client X'))).toBe(true);
    expect(m.test(target('Other'))).toBe(false);
    expect(m.test(target(undefined))).toBe(false);
    expect(compileQuery(parseQuery('group:"client x" hello')).test(target('Client X'))).toBe(true);
  });

  it('is a renderer-only term: the main side drops it, the renderer re-applies it', () => {
    const q = parseQuery('group:work is:live title:fix bug');
    const main = mainSideQuery(q);
    expect(main.fields).toEqual([{ field: 'title', value: 'fix' }]);
    expect(main.is).toEqual([]);
    expect(main.words).toEqual(['bug']);
    const rest = rendererOnlyQuery(q);
    expect(rest?.fields).toEqual([{ field: 'group', value: 'work' }]);
    expect(rest?.is).toEqual(['live']);
    expect(rest?.words).toEqual([]);
    expect(rendererOnlyQuery(parseQuery('title:fix bug'))).toBeNull();
  });

  it('the two halves together judge exactly what the whole query judges', () => {
    const q = parseQuery('group:work is:pinned hello');
    const whole = compileQuery(q);
    const main = compileQuery(mainSideQuery(q));
    const rest = compileQuery(rendererOnlyQuery(q) ?? parseQuery(''));
    for (const t of [
      { sessionId: 'x', text: 'hello', group: 'Work', isPinned: true },
      { sessionId: 'x', text: 'hello', group: 'Home', isPinned: true },
      { sessionId: 'x', text: 'bye', group: 'Work', isPinned: true },
      { sessionId: 'x', text: 'hello', isPinned: false },
    ]) {
      expect(main.test(t) && rest.test(t)).toBe(whole.test(t));
    }
  });

  it('does not highlight the group name in row text (it is not on the row)', () => {
    expect(highlightNeedles(parseQuery('group:work title:fix'))).toEqual(['fix']);
  });
});
