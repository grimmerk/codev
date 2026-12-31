import { describe, expect, it, vi } from 'vitest';
import {
  COMMAND_IDS,
  COMMANDS,
  CommandActions,
  CommandState,
  defaultSelection,
  evaluateCommand,
  fuzzyMatch,
  interpretSearchBox,
  parseMru,
  pushMru,
  rankChoices,
  rankCommands,
  termCommandOf,
} from './commands';

const state = (over: Partial<CommandState> = {}): CommandState => ({
  tab: 'sessions',
  selected: { title: 'Fix the login bug', pinned: false, expired: false },
  pinCount: 3,
  canSaveList: false,
  liveOnly: false,
  pinnedOnly: false,
  rexLive: true,
  remoteAccess: 'off',
  archive: 'on',
  projects: [
    { path: '/Users/me/git/codev', name: 'codev' },
    { path: '/Users/me/git/notes', name: 'notes' },
  ],
  defaultTerminal: 'ghostty',
  ide: 'VSCode',
  ...over,
});

const byId = (id: string) => {
  const def = COMMANDS.find((c) => c.id === id);
  if (!def) throw new Error(`no command ${id}`);
  return def;
};

const fakeActions = (): CommandActions => ({
  switchTab: vi.fn(),
  openSettings: vi.fn(),
  openConversation: vi.fn(),
  showTerminalHere: vi.fn(),
  openDetails: vi.fn(),
  copyReference: vi.fn(),
  resumeSelected: vi.fn(),
  resumeSelectedInTerminal: vi.fn(),
  attachSelected: vi.fn(),
  newSession: vi.fn(),
  togglePin: vi.fn(),
  moveToGroup: vi.fn(),
  unpinAll: vi.fn(),
  saveList: vi.fn(),
  toggleLiveOnly: vi.fn(),
  togglePinnedOnly: vi.fn(),
  fullTextSearch: vi.fn(),
  setRemoteAccess: vi.fn(),
  archiveNow: vi.fn(),
  reloadSessions: vi.fn(),
  toggleSidePanel: vi.fn(),
  replyToSeveral: vi.fn(),
  showWaiting: vi.fn(),
  showAway: vi.fn(),
  showRoom: vi.fn(),
  decide: vi.fn(),
  showCheatSheet: vi.fn(),
  runInTerm: vi.fn(),
});

describe('Show its terminal here', () => {
  const found = (over: Partial<CommandState>) => rankCommands(COMMANDS, state(over), 'terminal here', []).find((c) => c.def.id === 'session.terminalHere');
  const selected = { title: 'api tests', pinned: false, expired: false };
  it('is not there while the setting is off', () => {
    expect(found({ rexLive: false })).toBeUndefined();
  });
  it('says why a session of another terminal cannot be shown', () => {
    expect(found({ selected: { ...selected, whyNotLive: 'only in Rex' } })?.disabledReason).toBe('only in Rex');
    expect(found({ selected: { ...selected, whyNotLive: null } })?.disabledReason).toBeNull();
  });
});

describe('the search box: command mode or search', () => {
  it('enters command mode when > is typed as the first character', () => {
    expect(interpretSearchBox('', '>')).toEqual({ kind: 'command', query: '' });
    // A paste that starts with > carries its query along.
    expect(interpretSearchBox('', '>pin')).toEqual({
      kind: 'command',
      query: 'pin',
    });
    // > typed in front of an existing search: the rest is the query.
    expect(interpretSearchBox('foo', '>foo')).toEqual({
      kind: 'command',
      query: 'foo',
    });
  });

  it('leaves the query language alone', () => {
    for (const v of [
      'title:x',
      'is:live',
      'text:"two words"',
      'group:work',
      'a > b',
      '#147',
    ]) {
      expect(interpretSearchBox('', v)).toEqual({ kind: 'search', value: v });
    }
  });

  it('turns a leading \\> into a literal > search, which then stays a search', () => {
    expect(interpretSearchBox('\\', '\\>')).toEqual({
      kind: 'search',
      value: '>',
    });
    expect(interpretSearchBox('', '\\>foo')).toEqual({
      kind: 'search',
      value: '>foo',
    });
    // Editing that literal search does not re-enter command mode.
    expect(interpretSearchBox('>', '>f')).toEqual({
      kind: 'search',
      value: '>f',
    });
    expect(interpretSearchBox('>foo', '>fo')).toEqual({
      kind: 'search',
      value: '>fo',
    });
    // A backslash elsewhere is not an escape.
    expect(interpretSearchBox('', 'a\\>b')).toEqual({
      kind: 'search',
      value: 'a\\>b',
    });
  });
});

describe('fuzzy matching', () => {
  it('ranks a prefix over a word start over a substring over a subsequence', () => {
    const prefix = fuzzyMatch('pin', 'Pin session')!.score;
    const word = fuzzyMatch('pin', 'Unpin all, then pin')!.score;
    const sub = fuzzyMatch('pin', 'Unpin all')!.score;
    const initials = fuzzyMatch('sc', 'Show conversation')!.score;
    const scattered = fuzzyMatch('sn', 'Show conversation')!.score;
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(initials);
    expect(initials).toBeGreaterThan(scattered);
  });

  it('needs every word to match, in any order, and reports what matched', () => {
    expect(
      fuzzyMatch('settings remote', 'Open Settings: Remote'),
    ).not.toBeNull();
    expect(
      fuzzyMatch('remote settings', 'Open Settings: Remote'),
    ).not.toBeNull();
    expect(fuzzyMatch('settings xyz', 'Open Settings: Remote')).toBeNull();
    expect(fuzzyMatch('conv', 'Show the conversation')!.indices).toEqual([
      9, 10, 11, 12,
    ]);
  });

  it('is case-insensitive and treats an empty query as a match of everything', () => {
    expect(fuzzyMatch('OPEN', 'Open Settings')!.score).toBe(1000);
    expect(fuzzyMatch('  ', 'anything')).toEqual({ score: 0, indices: [] });
  });
});

describe('ranking commands', () => {
  const ids = (q: string, mru: string[] = [], s = state()) =>
    rankCommands(COMMANDS, s, q, mru).map((c) => c.def.id);

  it('lists every command, recently used first, with no query', () => {
    const all = ids('');
    expect(all).toHaveLength(COMMANDS.length);
    expect(ids('', ['archive.now', 'tab.term']).slice(0, 2)).toEqual([
      'archive.now',
      'tab.term',
    ]);
    // The rest keep registry order.
    expect(ids('', ['archive.now']).slice(1, 3)).toEqual(
      all.filter((x) => x !== 'archive.now').slice(0, 2),
    );
  });

  it('puts the obvious command first for a short query', () => {
    expect(ids('conv')[0]).toBe('session.conversation');
    expect(ids('pin')[0]).toBe('session.pin');
    expect(ids('unpin')[0]).toBe('list.unpinAll');
    expect(ids('new')[0]).toBe('session.new');
    expect(ids('remote')[0]).toBe('remote.toggle');
    expect(ids('settings short')[0]).toBe('settings.shortcuts');
    expect(ids('term')[0]).toBe('tab.term');
    expect(ids('desktop')[0]).toBe('session.resumeInTerminal');
    expect(ids('terminal')).toContain('session.resumeInTerminal');
  });

  it('finds a command by a keyword when the title does not match', () => {
    expect(ids('tailscale')).toEqual(['remote.toggle']);
    expect(ids('refresh')).toContain('sessions.reload');
  });

  it('lifts a recently used command over a peer, not over a better match', () => {
    // Two word-start matches for "show": MRU decides.
    const peers = ids('show', ['search.help']);
    expect(peers.indexOf('search.help')).toBeLessThan(
      peers.indexOf('session.details'),
    );
    // A prefix match still beats a recently used substring match.
    expect(ids('pin', ['list.unpinAll'])[0]).toBe('session.pin');
  });

  it('keeps a disabled command in the list, with its reason', () => {
    const r = rankCommands(COMMANDS, state({ selected: null }), 'conv', []);
    expect(r[0].def.id).toBe('session.conversation');
    expect(r[0].disabledReason).toMatch(/Select a session first/);
  });

  it('returns nothing for a query that matches nothing', () => {
    expect(ids('zzqqx')).toEqual([]);
  });

  it('on the Projects tab, Sessions-only commands come after the rest', () => {
    const projects = state({ tab: 'projects', selected: null });
    const all = ids('', [], projects);
    const firstSessionsOnly = all.findIndex((id) => byId(id).sessionsOnly);
    expect(firstSessionsOnly).toBeGreaterThan(0);
    expect(all.slice(firstSessionsOnly).every((id) => byId(id).sessionsOnly)).toBe(true);
    // Even a better match: "pin" on Projects offers Unpin all before Pin session.
    const pin = ids('pin', [], projects);
    expect(pin.indexOf('list.unpinAll')).toBeLessThan(pin.indexOf('session.pin'));
    // …and on Sessions the order is unchanged.
    expect(ids('pin')[0]).toBe('session.pin');
  });

  it('on the Sessions tab with no row selected, commands that can run come first', () => {
    const none = rankCommands(COMMANDS, state({ selected: null }), '', []);
    const firstDisabled = none.findIndex((c) => c.disabledReason !== null);
    expect(firstDisabled).toBeGreaterThan(0);
    expect(none.slice(firstDisabled).every((c) => c.disabledReason !== null)).toBe(true);
    // The disabled ones are still listed (with their reason), and a query
    // that matches only them still finds them first.
    expect(none.some((c) => c.def.id === 'session.conversation')).toBe(true);
    // With a row selected the session commands lead again.
    const selected = rankCommands(COMMANDS, state(), '', []);
    expect(selected[0].disabledReason).toBeNull();
    expect(byId(selected[0].def.id).sessionsOnly).toBe(true);
  });

  it('names ⌘G and ⌘D after what they will do to the selected row', () => {
    const pinned = state({ selected: { title: 't', pinned: true, expired: false } });
    const g = rankCommands(COMMANDS, pinned, 'group', []).find((c) => c.def.id === 'session.group');
    expect(g?.title).toBe('Move to group…');
    expect(rankCommands(COMMANDS, state(), 'group', []).find((c) => c.def.id === 'session.group')?.title).toBe(
      'Pin to group…',
    );
    const d = rankCommands(COMMANDS, pinned, 'unpin', []).find((c) => c.def.id === 'session.pin');
    expect(d?.description).toMatch(/out of the pinned/);
  });
});

describe('when a command can run', () => {
  const reason = (id: string, s: CommandState) =>
    evaluateCommand(byId(id), s).disabledReason;

  it('says a session command needs a selection, and where', () => {
    for (const id of [
      'session.conversation',
      'session.details',
      'session.copyReference',
      'session.pin',
      'session.group',
      'session.resume',
    ]) {
      expect(reason(id, state())).toBeNull();
      expect(reason(id, state({ selected: null }))).toMatch(
        /Select a session first/,
      );
      expect(reason(id, state({ tab: 'projects', selected: null }))).toMatch(
        /Only in the Sessions tab/,
      );
    }
  });

  it('does not resume an expired session', () => {
    const expired = state({
      selected: { title: 't', pinned: false, expired: true },
    });
    expect(reason('session.resume', expired)).toMatch(/expired/);
    expect(reason('session.conversation', expired)).toBeNull();
  });

  it('offers "Attach in a new tab" only for a background session', () => {
    const sel = (over: Partial<NonNullable<CommandState['selected']>>) =>
      state({ selected: { title: 't', pinned: false, expired: false, ...over } });
    expect(reason('session.attachInNewTab', sel({ running: true, background: true }))).toBeNull();
    expect(reason('session.attachInNewTab', sel({ running: true }))).toMatch(/background/);
    expect(reason('session.attachInNewTab', sel({}))).toMatch(/background/);
    expect(reason('session.attachInNewTab', state({ selected: null }))).toMatch(/Select a session first/);
    const actions = fakeActions();
    byId('session.attachInNewTab').run({ state: sel({ running: true, background: true }), actions }, []);
    expect(actions.attachSelected).toHaveBeenCalledOnce();
  });

  it('offers a terminal resume only for a Claude Desktop session that Desktop is not running (#167)', () => {
    const sel = (over: Partial<NonNullable<CommandState['selected']>>) =>
      state({ selected: { title: 't', pinned: false, expired: false, ...over } });
    expect(reason('session.resumeInTerminal', sel({ desktop: true }))).toBeNull();
    expect(reason('session.resumeInTerminal', sel({ desktop: true, running: false }))).toBeNull();
    // Desktop's own process would be a second writer of the transcript.
    expect(reason('session.resumeInTerminal', sel({ desktop: true, running: true }))).toMatch(
      /Claude Desktop is running this session/,
    );
    expect(reason('session.resumeInTerminal', sel({ desktop: true, expired: true }))).toMatch(
      /expired/,
    );
    // A CLI session already resumes in a terminal with ↩.
    expect(reason('session.resumeInTerminal', sel({}))).toMatch(/Only for a Claude Desktop session/);
    expect(reason('session.resumeInTerminal', sel({ running: true }))).toMatch(
      /Only for a Claude Desktop session/,
    );
    expect(reason('session.resumeInTerminal', state({ selected: null }))).toMatch(
      /Select a session first/,
    );
  });

  it('names the Launch Terminal in the terminal resume’s title', () => {
    expect(evaluateCommand(byId('session.resumeInTerminal'), state()).title).toBe(
      'Resume in Ghostty instead of Claude Desktop',
    );
  });

  it('runs the terminal resume through its own action, not the plain resume', () => {
    const actions = fakeActions();
    byId('session.resumeInTerminal').run({ state: state(), actions }, []);
    expect(actions.resumeSelectedInTerminal).toHaveBeenCalledTimes(1);
    expect(actions.resumeSelected).not.toHaveBeenCalled();
  });

  it('gates the list commands on what is there', () => {
    expect(reason('list.unpinAll', state({ pinCount: 0 }))).toBe(
      'Nothing is pinned',
    );
    expect(reason('list.save', state())).toMatch(
      /live or only, or type a search/,
    );
    expect(reason('list.save', state({ canSaveList: true }))).toBeNull();
    expect(
      reason('list.save', state({ canSaveList: true, tab: 'projects' })),
    ).toMatch(/Sessions tab/);
    // "only" can always be turned OFF, even with no pins left.
    expect(reason('list.pinnedOnly', state({ pinCount: 0 }))).toBe(
      'Nothing is pinned',
    );
    expect(
      reason('list.pinnedOnly', state({ pinCount: 0, pinnedOnly: true })),
    ).toBeNull();
  });

  it('gates the archive and remote access on their settings', () => {
    expect(reason('archive.now', state({ archive: 'off' }))).toMatch(
      /Settings → Sessions/,
    );
    expect(reason('archive.now', state({ archive: 'running' }))).toMatch(
      /going now/,
    );
    expect(reason('archive.now', state({ archive: 'on' }))).toBeNull();
    expect(reason('remote.toggle', state({ remoteAccess: 'unknown' }))).toMatch(
      /could not be read/,
    );
  });

  it('names the state in a toggle’s title', () => {
    const title = (id: string, s: CommandState) =>
      evaluateCommand(byId(id), s).title;
    expect(title('session.pin', state())).toBe('Pin session');
    expect(
      title(
        'session.pin',
        state({ selected: { title: 't', pinned: true, expired: false } }),
      ),
    ).toBe('Unpin session');
    expect(title('remote.toggle', state({ remoteAccess: 'on' }))).toBe(
      'Remote access: turn off',
    );
    expect(title('remote.toggle', state({ remoteAccess: 'off' }))).toBe(
      'Remote access: turn on',
    );
    expect(title('list.live', state({ liveOnly: true }))).toBe(
      'Show every session',
    );
  });
});

describe('running commands', () => {
  it('calls the action, with the arguments the steps chose', () => {
    const actions = fakeActions();
    byId('session.new').run({ state: state(), actions }, [
      '/Users/me/git/codev',
      'ghostty',
    ]);
    expect(actions.newSession).toHaveBeenCalledWith(
      '/Users/me/git/codev',
      'ghostty',
    );
    // The "Default" choice is an empty value: the setting decides.
    byId('session.new').run({ state: state(), actions }, [
      '/Users/me/git/notes',
      '',
    ]);
    expect(actions.newSession).toHaveBeenLastCalledWith(
      '/Users/me/git/notes',
      undefined,
    );
    byId('session.new').run({ state: state(), actions }, [
      '/Users/me/git/notes',
    ]);
    expect(actions.newSession).toHaveBeenLastCalledWith(
      '/Users/me/git/notes',
      undefined,
    );
  });

  it('turns remote access the other way', () => {
    const actions = fakeActions();
    byId('remote.toggle').run(
      { state: state({ remoteAccess: 'on' }), actions },
      [],
    );
    expect(actions.setRemoteAccess).toHaveBeenCalledWith(false);
    byId('remote.toggle').run(
      { state: state({ remoteAccess: 'off' }), actions },
      [],
    );
    expect(actions.setRemoteAccess).toHaveBeenLastCalledWith(true);
  });

  it('asks before turning remote access on, not before turning it off', () => {
    expect(byId('remote.toggle').confirm!(state({ remoteAccess: 'off' }))).toMatch(
      /Turn on remote access\?.*tailnet/,
    );
    expect(byId('remote.toggle').confirm!(state({ remoteAccess: 'on' }))).toBeNull();
  });

  it('asks before unpinning everything', () => {
    expect(byId('list.unpinAll').confirm!(state({ pinCount: 1 }))).toMatch(
      /Unpin all 1 pinned session\?/,
    );
  });

  it('offers projects, then terminals with the setting first', () => {
    const [projects, terminals] = byId('session.new').args!;
    expect(projects.choices(state()).map((c) => c.label)).toEqual([
      'codev',
      'notes',
    ]);
    const t = terminals.choices(state());
    expect(t[0]).toMatchObject({ value: '', label: 'Default (Ghostty)' });
    expect(t.map((c) => c.value)).toContain('codev');
    expect(terminals.optional).toBe(true);
  });

  it('names the IDE that will open, not always VS Code', () => {
    const [, terminals] = byId('session.new').args!;
    const labels = (ide: string) => {
      const all = terminals.choices(state({ ide, defaultTerminal: 'vscode' }));
      return ['', 'vscode'].map((v) => all.find((c) => c.value === v)?.label);
    };
    expect(labels('VSCode')).toEqual(['Default (VS Code)', 'VS Code']);
    expect(labels('Cursor')).toEqual(['Default (Cursor)', 'Cursor']);
  });

  it('defines every id once', () => {
    expect(COMMAND_IDS.size).toBe(COMMANDS.length);
  });
});

describe('argument choices', () => {
  it('ranks by label, then by description', () => {
    const choices = [
      { value: '/a/notes', label: 'notes', description: '/a/notes' },
      { value: '/b/codev', label: 'codev', description: '/b/codev' },
      { value: '/c/x', label: 'x', description: '/c/codev-old/x' },
    ];
    expect(rankChoices(choices, 'codev').map((c) => c.value)).toEqual([
      '/b/codev',
      '/c/x',
    ]);
    expect(rankChoices(choices, '').map((c) => c.value)).toEqual([
      '/a/notes',
      '/b/codev',
      '/c/x',
    ]);
  });
});

describe('Run in Term tab', () => {
  it('is explicit only with a leading $', () => {
    expect(termCommandOf('$ git status')).toEqual({
      text: 'git status',
      explicit: true,
    });
    expect(termCommandOf('$git status')).toEqual({
      text: 'git status',
      explicit: true,
    });
    expect(termCommandOf('git status')).toEqual({
      text: 'git status',
      explicit: false,
    });
    expect(termCommandOf('$')).toBeNull();
    expect(termCommandOf('  ')).toBeNull();
  });

  it('is never what Enter runs for ordinary words', () => {
    // Commands matched: the first command.
    expect(defaultSelection(3, { explicit: false })).toBe(0);
    // Nothing matched: nothing selected, rather than the Term entry.
    expect(defaultSelection(0, { explicit: false })).toBe(-1);
    // The $ form: the Term entry (put first).
    expect(defaultSelection(0, { explicit: true })).toBe(0);
  });
});

describe('recently used', () => {
  it('keeps the newest first, once each, and at most eight', () => {
    let mru: string[] = [];
    for (const id of ['a', 'b', 'c', 'a']) mru = pushMru(mru, id);
    expect(mru).toEqual(['a', 'c', 'b']);
    for (let i = 0; i < 20; i++) mru = pushMru(mru, `x${i}`);
    expect(mru).toHaveLength(8);
    expect(mru[0]).toBe('x19');
  });

  it('reads back only known ids, and survives a broken store', () => {
    const known = new Set(['tab.term', 'archive.now']);
    expect(parseMru('["tab.term","gone","archive.now",3]', known)).toEqual([
      'tab.term',
      'archive.now',
    ]);
    expect(parseMru('{not json', known)).toEqual([]);
    expect(parseMru('{"a":1}', known)).toEqual([]);
    expect(parseMru(null, known)).toEqual([]);
  });
});

describe('commands that came later', () => {
  const LATER = COMMANDS.filter((c) => c.ownWords);
  const old = COMMANDS.filter((c) => !c.ownWords);
  // With every feature on that adds a command of its own.
  const states = [
    state({ rexLive: true }),
    state({ rexLive: true, selected: null }),
    state({ rexLive: true, tab: 'projects', selected: null }),
  ];
  const first = (defs: typeof COMMANDS, s: CommandState, q: string) =>
    rankCommands(defs, s, q, [])[0]?.def.id;
  /** What a person types on the way to each word and each title of the older commands. */
  const typed = [
    ...new Set(
      states
        .flatMap((s) =>
          old.flatMap((c) => [
            typeof c.title === 'string' ? c.title : c.title(s),
            ...(c.keywords ?? []),
          ]),
        )
        .flatMap((t) => [t.toLowerCase(), ...t.toLowerCase().split(/[^a-z]+/)])
        .filter(Boolean)
        .flatMap((w) =>
          Array.from({ length: w.length }, (_, n) => w.slice(0, n + 1)),
        ),
    ),
  ];

  it('are these; the next one needs words of its own too', () => {
    expect(LATER.map((c) => c.id)).toEqual([
      'session.terminalHere',
      'sessions.decide',
      'sessions.away',
      'sessions.room',
    ]);
  });

  it('take no first place that an older command had, except for their own words', () => {
    const taken = states.flatMap((s) =>
      typed.filter((q) => first(COMMANDS, s, q) !== first(old, s, q)),
    );
    const own = (q: string) =>
      q.length > 2 &&
      LATER.some((c) => c.ownWords!.some((w) => w.startsWith(q)));
    expect([...new Set(taken)].filter((q) => !own(q))).toEqual([]);
    // The ones that a habit met.
    for (const [q, id] of [
      ['now', 'archive.now'],
      ['fin', 'search.fullText'],
      ['sta', 'session.new'],
      ['you', 'sessions.waiting'],
      ['answer', 'sessions.waiting'],
    ]) {
      expect(first(COMMANDS, state(), q), q).toBe(id);
    }
  });

  it('come first for their own words, and are found by the others', () => {
    for (const c of LATER)
      for (const w of c.ownWords!)
        for (const s of states) expect(first(COMMANDS, s, w), w).toBe(c.id);
    expect(first(COMMANDS, state(), 'Since you')).toBe('sessions.away');
    expect(
      rankCommands(COMMANDS, state(), 'now', []).map((c) => c.def.id),
    ).toContain('sessions.away');
  });
});
