/**
 * The command palette's registry and its pure parts.
 *
 * Every CodeV action the palette offers is defined ONCE, in `COMMANDS`: an
 * id, a title, a one-line description, keywords, the action's existing key
 * (if any), a `when` predicate that says why it cannot run right now, and
 * `run`. A new feature adds one entry here; the palette UI
 * (command-palette-ui.tsx) needs nothing else.
 *
 * The commands do not reach into the switcher: they read a `CommandState`
 * snapshot and call `CommandActions`, both built by switcher-ui.tsx on every
 * render. That keeps this file free of React and testable with a fake.
 *
 * Also here, all pure: how the search box decides it is in command mode
 * (`>` first; `\>` for a literal `>`), fuzzy ranking, `when` evaluation and
 * the recently-used (MRU) list. Design: docs/command-palette-design.md.
 */

import { desktopTerminalResumeRefusal } from './desktop-terminal-resume';
import { LAUNCH_TERMINALS, launchTerminalLabel } from './launch-terminals';

// ---------------------------------------------------------------------------
// Context: what the switcher tells a command
// ---------------------------------------------------------------------------

export type SettingsSection =
  | 'general'
  | 'sessions'
  | 'accounts'
  | 'shortcuts'
  | 'remote';

export interface CommandState {
  /** The tab under the palette. */
  tab: 'projects' | 'sessions';
  /** The explicitly selected session row (Sessions tab only), or null. */
  selected: {
    title: string;
    pinned: boolean;
    /** Claude Code deleted its transcript and no archive copy exists. */
    expired: boolean;
    /** A Claude Desktop Code-tab session (entrypoint `claude-desktop`). */
    desktop?: boolean;
    /** A running process holds it (the green dot). */
    running?: boolean;
    /** It runs in the background (`claude --bg`): in no terminal tab. */
    background?: boolean;
    /** Why its terminal cannot be shown in the Term tab (src/rex-live); null when it can. */
    whyNotLive?: string | null;
  } | null;
  /** Pinned sessions, every account. */
  pinCount: number;
  /** Something to save as a list: live / only is on, or a search is typed. */
  canSaveList: boolean;
  liveOnly: boolean;
  pinnedOnly: boolean;
  /** Settings → Sessions → "Rex terminals in the Term tab" is on. */
  rexLive?: boolean;
  /** The Remote settings state; 'unknown' until read (or when it failed). */
  remoteAccess: 'on' | 'off' | 'unknown';
  /** Transcript archive setting; 'running' while a run is going. */
  archive: 'on' | 'off' | 'running' | 'unknown';
  /** Projects for "New session in …" (the Projects tab's list). */
  projects: { path: string; name: string }[];
  /** The "Launch Terminal" setting, for the default choice's label. */
  defaultTerminal: string;
  /** The IDE setting: the app the choice `vscode` opens. */
  ide: string;
}

export interface CommandActions {
  switchTab: (tab: 'projects' | 'sessions' | 'terminal') => void;
  openSettings: (section: SettingsSection) => void;
  openConversation: () => void;
  /** The selected session's Rex pane, live in the Term tab. */
  showTerminalHere: () => void;
  openDetails: () => void;
  copyReference: () => void;
  resumeSelected: () => void;
  /** A Claude Desktop session: `claude --resume` in the terminal (#167). */
  resumeSelectedInTerminal: () => void;
  /** A background session: `claude attach` in a new tab. */
  attachSelected: () => void;
  /** `terminal`: a LAUNCH_TERMINALS id, or undefined for the setting. */
  newSession: (projectPath: string, terminal?: string) => void;
  togglePin: () => void;
  moveToGroup: () => void;
  unpinAll: () => void;
  saveList: () => void;
  toggleLiveOnly: () => void;
  togglePinnedOnly: () => void;
  fullTextSearch: () => void;
  setRemoteAccess: (on: boolean) => void;
  archiveNow: () => void;
  reloadSessions: () => void;
  toggleSidePanel: () => void;
  replyToSeveral: () => void;
  showWaiting: () => void;
  showAway: () => void;
  /** Opens the room (src/session-room). */
  showRoom: () => void;
  decide: () => void;
  showCheatSheet: () => void;
  runInTerm: (text: string) => void;
}

export interface CommandContext {
  state: CommandState;
  actions: CommandActions;
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/** One choice in an argument step ("New session in › <project>"). */
export interface ArgChoice {
  value: string;
  label: string;
  description?: string;
}

export interface ArgSpec {
  /** Shown before the input in this step: "New session in ›". */
  prompt: string;
  placeholder: string;
  /** Enter may skip it (Enter on the step before runs with the default). */
  optional?: boolean;
  choices: (state: CommandState) => ArgChoice[];
  /** Shown when there are no choices at all. */
  empty?: string;
}

export interface CommandDef {
  id: string;
  title: string | ((state: CommandState) => string);
  description: string | ((state: CommandState) => string);
  keywords?: string[];
  /** The action's own key elsewhere in CodeV, as shown in Settings → Shortcuts. */
  shortcut?: string;
  /** Not in the palette at all unless this says so: a command of a feature that is switched off. */
  offered?: (state: CommandState) => boolean;
  /** Why it cannot run now, or null when it can. */
  when?: (state: CommandState) => string | null;
  /**
   * Works on the Sessions tab only (a selected session, the list). On the
   * Projects tab such commands rank below the rest: they can only say
   * "only in the Sessions tab" there.
   */
  sessionsOnly?: true;
  /**
   * For a command that came later: the words that are its own. Until one of
   * them is typed (three letters are enough), every older command that
   * matches stands before it, so `>`, a habit and Enter do what they did.
   */
  ownWords?: string[];
  /**
   * A second Enter is needed; the text says what will happen. null: not in
   * this state (a toggle may ask only one way).
   */
  confirm?: (state: CommandState) => string | null;
  args?: ArgSpec[];
  run: (ctx: CommandContext, args: string[]) => void;
}

const SELECT_FIRST = 'Select a session first (↑↓ or hover in the Sessions tab)';

/** The `when` shared by every command on the selected session. */
export const needsSelection = (state: CommandState): string | null => {
  if (state.tab !== 'sessions')
    return 'Only in the Sessions tab — select a session there first';
  if (!state.selected) return SELECT_FIRST;
  return null;
};

const SETTINGS_SECTIONS: {
  section: SettingsSection;
  name: string;
  what: string;
}[] = [
  {
    section: 'general',
    name: 'General',
    what: 'IDE, working folder, launch terminal, app mode',
  },
  {
    section: 'sessions',
    name: 'Sessions',
    what: 'preview, status dots, notch pill, transcript archive',
  },
  {
    section: 'accounts',
    name: 'Accounts',
    what: 'Claude Code accounts (CLAUDE_CONFIG_DIR)',
  },
  {
    section: 'shortcuts',
    name: 'Shortcuts',
    what: 'global shortcuts and every in-app key',
  },
  { section: 'remote', name: 'Remote', what: 'remote access over Tailscale' },
];

const projectArg: ArgSpec = {
  prompt: 'New session in ›',
  placeholder: 'project — ↩ launch, Tab then pick a terminal',
  choices: (state) =>
    state.projects.map((p) => ({
      value: p.path,
      label: p.name,
      description: p.path,
    })),
  empty:
    'No projects yet — choose a Working Dir or an IDE in Settings → General',
};

const terminalArg: ArgSpec = {
  prompt: 'with ›',
  placeholder: 'terminal',
  optional: true,
  choices: (state) => [
    {
      value: '',
      label: `Default (${launchTerminalLabel(state.defaultTerminal, state.ide)})`,
      description: 'Settings → General → Launch Terminal',
    },
    ...LAUNCH_TERMINALS.map((t) => ({
      value: t.id,
      label: launchTerminalLabel(t.id, state.ide),
    })),
  ],
};

export const COMMANDS: CommandDef[] = [
  // --- The selected session ---
  {
    id: 'session.resume',
    sessionsOnly: true,
    title: 'Open the selected session',
    description: 'Switch to its terminal tab, or resume it',
    keywords: ['resume', 'switch', 'open', 'enter'],
    shortcut: '↩',
    when: (state) =>
      needsSelection(state) ??
      (state.selected?.expired
        ? 'Its transcript is gone (expired) — it cannot be resumed'
        : null),
    run: ({ actions }) => actions.resumeSelected(),
  },
  {
    id: 'session.resumeInTerminal',
    sessionsOnly: true,
    // Names the terminal the resume goes to (the Launch Terminal setting).
    title: (state) =>
      `Resume in ${launchTerminalLabel(state.defaultTerminal, state.ide)} instead of Claude Desktop`,
    description:
      'A Claude Desktop session: claude --resume in the Launch Terminal (Settings → General)',
    // "in a terminal", not "terminal": a keyword that STARTS with the query
    // outranks a title word, and `term` must stay on "Go to Term".
    keywords: ['resume', 'desktop', 'cli', 'in a terminal'],
    shortcut: '⌘↩',
    when: (state) =>
      needsSelection(state) ??
      desktopTerminalResumeRefusal({
        entrypoint: state.selected?.desktop ? 'claude-desktop' : undefined,
        isActive: state.selected?.running,
        expired: state.selected?.expired,
      }),
    run: ({ actions }) => actions.resumeSelectedInTerminal(),
  },
  {
    id: 'session.attachInNewTab',
    sessionsOnly: true,
    title: (state) => `Attach in a new ${launchTerminalLabel(state.defaultTerminal)} tab`,
    description:
      'A background session (claude --bg): claude attach in the Launch Terminal (Settings → General)',
    keywords: ['attach', 'background', 'bg', 'open'],
    shortcut: '⌘↩',
    when: (state) =>
      needsSelection(state) ??
      (state.selected?.background
        ? null
        : 'Only for a session running in the background (claude --bg)'),
    run: ({ actions }) => actions.attachSelected(),
  },
  {
    id: 'session.conversation',
    sessionsOnly: true,
    title: 'Show the conversation',
    description: 'Read the selected session and reply to it',
    keywords: ['conversation', 'reply', 'read', 'transcript'],
    shortcut: '⌘O',
    when: needsSelection,
    run: ({ actions }) => actions.openConversation(),
  },
  {
    id: 'session.terminalHere',
    sessionsOnly: true,
    title: 'Show its terminal here',
    description: 'The selected session’s Rex pane, live in the Term tab. Nothing is typed until you say so',
    keywords: ['rex', 'live', 'watch', 'pane', 'screen'],
    ownWords: ['rex', 'terminal here'],
    shortcut: '⇧⌘O',
    offered: (state) => !!state.rexLive,
    when: (state) => needsSelection(state) ?? state.selected?.whyNotLive ?? null,
    run: ({ actions }) => actions.showTerminalHere(),
  },
  {
    id: 'sessions.sidePanel',
    sessionsOnly: true,
    title: 'Show or hide the side panel',
    description: 'The selected session’s conversation beside the list (turns the setting on)',
    keywords: ['side', 'panel', 'preview', 'split'],
    shortcut: '⇧⌘P',
    run: ({ actions }) => actions.toggleSidePanel(),
  },
  {
    id: 'session.reply-several',
    title: 'Reply to several sessions…',
    description: 'Tick sessions, type once: each gets the text as your own words',
    keywords: ['broadcast', 'send', 'all', 'many', 'multiple', 'message'],
    shortcut: '⌥X',
    run: ({ actions }) => actions.replyToSeveral(),
  },
  {
    id: 'sessions.waiting',
    title: 'Who waits for me',
    description: 'The sessions that ask you something, with the question, of every account',
    keywords: ['waiting', 'for you', 'questions', 'answer', 'needs', 'attention', 'inbox'],
    run: ({ actions }) => actions.showWaiting(),
  },
  {
    id: 'sessions.decide',
    title: 'Answer the open questions one at a time',
    description: 'Each session that waits for you as a card: read, answer, and the next one comes',
    keywords: ['decide', 'decisions', 'waiting', 'questions', 'answer', 'cards', 'inbox', 'triage'],
    ownWords: ['decide', 'one at a time'],
    run: ({ actions }) => actions.decide(),
  },
  {
    id: 'sessions.away',
    title: 'Since you were away',
    description: 'What finished, asks or stopped since your last break, and what became of your pull requests',
    keywords: ['away', 'since', 'happened', 'finished', 'done', 'report', 'digest', 'status', 'pull requests', 'merged', 'now'],
    ownWords: ['since you were away', 'away'],
    run: ({ actions }) => actions.showAway(),
  },
  {
    id: 'session.details',
    sessionsOnly: true,
    title: 'Show session details',
    description: 'Title, id, account, paths and resume command',
    keywords: ['identity', 'id', 'info', 'details'],
    shortcut: '⌘I',
    when: needsSelection,
    run: ({ actions }) => actions.openDetails(),
  },
  {
    id: 'session.copyReference',
    sessionsOnly: true,
    title: 'Copy session reference',
    description: 'The selected session’s title and full id',
    keywords: ['copy', 'id', 'reference', 'clipboard'],
    shortcut: '⇧⌘C',
    when: needsSelection,
    run: ({ actions }) => actions.copyReference(),
  },
  {
    id: 'session.pin',
    sessionsOnly: true,
    title: (state) =>
      state.selected?.pinned ? 'Unpin session' : 'Pin session',
    description: (state) =>
      state.selected?.pinned
        ? 'Take the selected session out of the pinned sessions (and its group)'
        : 'Keep the selected session at the top of the list',
    keywords: ['pin', 'unpin', 'favorite'],
    shortcut: '⌘D',
    when: needsSelection,
    run: ({ actions }) => actions.togglePin(),
  },
  {
    id: 'session.group',
    sessionsOnly: true,
    // The same names as the row's right-click menu.
    title: (state) =>
      state.selected?.pinned ? 'Move to group…' : 'Pin to group…',
    description: 'Pin the selected session into a named group, or move its pin to another',
    keywords: ['group', 'pin', 'folder', 'move'],
    shortcut: '⌘G',
    when: needsSelection,
    run: ({ actions }) => actions.moveToGroup(),
  },
  {
    id: 'session.new',
    title: 'New session in a project…',
    description: 'Start Claude Code in a project, in a terminal you pick',
    keywords: ['new', 'launch', 'start', 'claude', 'create'],
    shortcut: '⌘↩',
    args: [projectArg, terminalArg],
    run: ({ actions }, [path, terminal]) => {
      if (path) actions.newSession(path, terminal || undefined);
    },
  },

  // --- The list ---
  {
    id: 'list.unpinAll',
    title: 'Unpin all',
    description: 'Unpin every pinned session (undo for a few seconds)',
    keywords: ['pin', 'clear', 'remove'],
    when: (state) => (state.pinCount === 0 ? 'Nothing is pinned' : null),
    confirm: (state) =>
      `Unpin all ${state.pinCount} pinned session${state.pinCount === 1 ? '' : 's'}? ↩ unpins (undo for a few seconds) · Esc keeps them`,
    run: ({ actions }) => actions.unpinAll(),
  },
  {
    id: 'list.save',
    sessionsOnly: true,
    title: 'Save the list…',
    description:
      'Save the sessions shown (live, only or a search) as a named list',
    keywords: ['save', 'list', 'snapshot'],
    when: (state) =>
      state.tab !== 'sessions'
        ? 'Only in the Sessions tab'
        : state.canSaveList
          ? null
          : 'Turn on live or only, or type a search first',
    run: ({ actions }) => actions.saveList(),
  },
  {
    id: 'list.live',
    title: (state) =>
      state.liveOnly ? 'Show every session' : 'Show only running sessions',
    description: 'The ● live scope: sessions with a running process',
    keywords: ['live', 'running', 'scope', 'filter'],
    run: ({ actions }) => actions.toggleLiveOnly(),
  },
  {
    id: 'list.pinnedOnly',
    title: (state) =>
      state.pinnedOnly
        ? 'Show unpinned sessions too'
        : 'Show only pinned sessions',
    description: 'The only scope of the pinned zone',
    keywords: ['only', 'pinned', 'scope', 'filter'],
    when: (state) =>
      state.pinCount === 0 && !state.pinnedOnly ? 'Nothing is pinned' : null,
    run: ({ actions }) => actions.togglePinnedOnly(),
  },
  {
    id: 'search.fullText',
    title: 'Full-text search',
    description:
      'Search everything you and Claude said (types text: in the box)',
    keywords: ['text', 'find', 'grep', 'transcript'],
    run: ({ actions }) => actions.fullTextSearch(),
  },
  {
    id: 'search.help',
    title: 'Show the search syntax',
    description:
      'The ? cheat sheet: title:, is:, text:, #147 … and the row keys',
    keywords: ['help', 'cheat', 'syntax', '?', 'keys'],
    run: ({ actions }) => actions.showCheatSheet(),
  },
  {
    id: 'sessions.reload',
    title: 'Reload sessions',
    description: 'Read history, running processes and statuses again',
    keywords: ['refresh', 'reload'],
    run: ({ actions }) => actions.reloadSessions(),
  },

  // --- Tabs and Settings ---
  {
    id: 'tab.sessions',
    title: 'Go to Sessions',
    description: 'Claude Code sessions, every account',
    keywords: ['switch', 'tab'],
    shortcut: '⌘2',
    when: (state) => (state.tab === 'sessions' ? 'You are on Sessions' : null),
    run: ({ actions }) => actions.switchTab('sessions'),
  },
  {
    id: 'tab.projects',
    title: 'Go to Projects',
    description: 'VS Code / Cursor projects and your working folder',
    keywords: ['switch', 'tab'],
    shortcut: '⌘1',
    when: (state) => (state.tab === 'projects' ? 'You are on Projects' : null),
    run: ({ actions }) => actions.switchTab('projects'),
  },
  {
    id: 'tab.term',
    title: 'Go to Term',
    description: 'CodeV’s embedded terminal',
    keywords: ['switch', 'tab', 'terminal', 'shell'],
    shortcut: '⌘3',
    run: ({ actions }) => actions.switchTab('terminal'),
  },
  ...SETTINGS_SECTIONS.map(
    ({ section, name, what }): CommandDef => ({
      id: `settings.${section}`,
      title: section === 'general' ? 'Open Settings' : `Open Settings: ${name}`,
      description: section === 'general' ? `General — ${what}` : what,
      keywords: ['settings', 'preferences', name.toLowerCase()],
      run: ({ actions }) => actions.openSettings(section),
    }),
  ),

  // --- Features with a setting ---
  {
    id: 'remote.toggle',
    title: (state) =>
      state.remoteAccess === 'on'
        ? 'Remote access: turn off'
        : 'Remote access: turn on',
    description: (state) =>
      state.remoteAccess === 'unknown'
        ? 'Remote access over Tailscale (Settings → Remote)'
        : `Remote access over Tailscale — now ${state.remoteAccess}`,
    keywords: ['remote', 'tailscale', 'phone', 'mobile'],
    when: (state) =>
      state.remoteAccess === 'unknown'
        ? 'Its state could not be read — see Settings → Remote'
        : null,
    // Turning it on opens the sessions — and replying to them — to the
    // other devices on your tailnet: asked, as Unpin all is. Off is not.
    confirm: (state) =>
      state.remoteAccess === 'on'
        ? null
        : 'Turn on remote access? Your sessions can then be read and replied to from your devices on your tailnet (Tailscale Serve, never the public internet). ↩ turns it on · Esc cancels',
    run: ({ actions, state }) =>
      actions.setRemoteAccess(state.remoteAccess !== 'on'),
  },
  {
    id: 'archive.now',
    title: 'Archive transcripts now',
    description:
      'Copy transcripts idle 7+ days into CodeV’s compressed archive',
    keywords: ['archive', 'backup', 'transcript', 'zstd'],
    when: (state) =>
      state.archive === 'off'
        ? 'The archive is off — turn it on in Settings → Sessions'
        : state.archive === 'running'
          ? 'A run is going now'
          : state.archive === 'unknown'
            ? 'Its state could not be read'
            : null,
    run: ({ actions }) => actions.archiveNow(),
  },
  {
    id: 'sessions.room',
    title: 'Room',
    description: 'Your running sessions as animals in a workshop: who works, who needs you',
    keywords: ['workshop', 'office'],
    ownWords: ['room'],
    run: ({ actions }) => actions.showRoom(),
  },
];

// ---------------------------------------------------------------------------
// The search box: command mode or search
// ---------------------------------------------------------------------------

export type SearchBoxChange =
  /** Enter command mode; the search text is left as it was. */
  | { kind: 'command'; query: string }
  /** An ordinary search; `value` is what the box should hold. */
  | { kind: 'search'; value: string };

/**
 * Decide what a change of the search box means. Command mode starts when the
 * box goes from not starting with `>` to starting with one — so `>` typed as
 * the first character (or a paste that starts with it) opens the palette,
 * while a search that already starts with a literal `>` stays a search as
 * it is edited. `\>` at the start is the escape: it becomes a literal `>`.
 */
export const interpretSearchBox = (
  prev: string,
  next: string,
): SearchBoxChange => {
  if (next.startsWith('\\>')) return { kind: 'search', value: next.slice(1) };
  if (next.startsWith('>') && !prev.startsWith('>')) {
    return { kind: 'command', query: next.slice(1) };
  }
  return { kind: 'search', value: next };
};

// ---------------------------------------------------------------------------
// Fuzzy matching and ranking
// ---------------------------------------------------------------------------

export interface FuzzyMatch {
  score: number;
  /** Matched character positions in the text, for highlighting. */
  indices: number[];
}

const isWordStart = (text: string, i: number) =>
  i === 0 ||
  /[\s\-_:./…(]/.test(text[i - 1]) ||
  (/[a-z]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));

/**
 * Score one query token against a text; null when it does not match.
 * Bands (higher wins): prefix of the text 1000, prefix of a word 800,
 * substring 500, word-initials subsequence 300, other subsequence 100 —
 * minus a little for where it starts and how spread out it is.
 */
const matchToken = (token: string, text: string): FuzzyMatch | null => {
  const lower = text.toLowerCase();
  const at = lower.indexOf(token);
  const range = (start: number) =>
    Array.from({ length: token.length }, (_, k) => start + k);
  if (at === 0) return { score: 1000, indices: range(0) };
  // A word-start occurrence beats an earlier mid-word one.
  for (let i = lower.indexOf(token); i >= 0; i = lower.indexOf(token, i + 1)) {
    if (isWordStart(text, i))
      return { score: 800 - Math.min(i, 50), indices: range(i) };
  }
  if (at > 0) return { score: 500 - Math.min(at, 50), indices: range(at) };
  // Subsequence: prefer word starts (greedy, then a word-start pass).
  const pick = (preferWordStarts: boolean): number[] | null => {
    const out: number[] = [];
    let from = 0;
    for (const ch of token) {
      let found = -1;
      if (preferWordStarts) {
        for (let i = from; i < lower.length; i++) {
          if (lower[i] === ch && isWordStart(text, i)) {
            found = i;
            break;
          }
        }
      }
      if (found < 0) found = lower.indexOf(ch, from);
      if (found < 0) return null;
      out.push(found);
      from = found + 1;
    }
    return out;
  };
  const indices = pick(true);
  if (!indices) return null;
  const allWordStarts = indices.every((i) => isWordStart(text, i));
  const spread = indices[indices.length - 1] - indices[0];
  return { score: (allWordStarts ? 300 : 100) - Math.min(spread, 50), indices };
};

/**
 * Every whitespace-separated token must match; the score is the weakest
 * token's (so one poor token pulls a command down). Empty query: score 0.
 */
export const fuzzyMatch = (query: string, text: string): FuzzyMatch | null => {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { score: 0, indices: [] };
  let score = Infinity;
  const indices = new Set<number>();
  for (const token of tokens) {
    const m = matchToken(token, text);
    if (!m) return null;
    score = Math.min(score, m.score);
    for (const i of m.indices) indices.add(i);
  }
  return { score, indices: [...indices].sort((a, b) => a - b) };
};

export interface EvaluatedCommand {
  def: CommandDef;
  title: string;
  description: string;
  /** Null when it can run; otherwise why not. */
  disabledReason: string | null;
}

export const evaluateCommand = (
  def: CommandDef,
  state: CommandState,
): EvaluatedCommand => ({
  def,
  title: typeof def.title === 'function' ? def.title(state) : def.title,
  description:
    typeof def.description === 'function'
      ? def.description(state)
      : def.description,
  disabledReason: def.when ? def.when(state) : null,
});

export interface RankedCommand extends EvaluatedCommand {
  /** Matched positions in `title` (none when the match was a keyword). */
  indices: number[];
}

/**
 * The palette's list for a query. A command matches on its title or on a
 * keyword (a keyword match ranks a band below the same title match). Order:
 * on the Projects tab, Sessions-only commands last, and on every tab the
 * commands that cannot run now (disabled) below the ones that can; then
 * score, then recently used first, then registry order. A command with
 * `ownWords` stands behind all of these until one is typed. With no query the
 * recently used come first, then the registry order. Disabled commands stay
 * in the list — with their reason — so "why can't I" has an answer.
 */
export const rankCommands = (
  defs: CommandDef[],
  state: CommandState,
  query: string,
  mru: string[],
): RankedCommand[] => {
  const q = query.trim();
  const mruRank = (id: string) => {
    const i = mru.indexOf(id);
    return i < 0 ? Infinity : i;
  };
  const scored: { cmd: RankedCommand; score: number; order: number }[] = [];
  defs.forEach((def, order) => {
    if (def.offered && !def.offered(state)) return;
    const ev = evaluateCommand(def, state);
    const inTitle = fuzzyMatch(q, ev.title);
    let best: { score: number; indices: number[] } | null = inTitle;
    for (const kw of def.keywords ?? []) {
      const m = fuzzyMatch(q, kw);
      if (m && (!best || m.score - 150 > best.score))
        best = { score: m.score - 150, indices: [] };
    }
    if (!best) return;
    // Recently used: a small lift inside a band, never across one (bands
    // are 150+ apart), so a recent command beats a peer, not a better match.
    const lift = q && mruRank(def.id) !== Infinity ? MRU_LIFT : 0;
    scored.push({
      cmd: { ...ev, indices: best.indices },
      score: best.score + lift,
      order,
    });
  });
  // Below the rest, in two bands: on any tab, commands that cannot run now
  // (on Sessions with no row selected, every session command), so the top
  // of the list is something Enter will do; lowest, on Projects, commands
  // that only work on Sessions.
  const demoted = (c: RankedCommand) =>
    state.tab === 'projects' && c.def.sessionsOnly
      ? 2
      : c.disabledReason !== null
        ? 1
        : 0;
  const typed = q.toLowerCase();
  const yields = (c: RankedCommand) =>
    q &&
    c.def.ownWords &&
    !(q.length > 2 && c.def.ownWords.some((w) => w.startsWith(typed)))
      ? 1
      : 0;
  scored.sort((a, b) => {
    const d = yields(a.cmd) - yields(b.cmd) || demoted(a.cmd) - demoted(b.cmd);
    if (d !== 0) return d;
    if (q && b.score !== a.score) return b.score - a.score;
    const ma = mruRank(a.cmd.def.id);
    const mb = mruRank(b.cmd.def.id);
    if (ma !== mb) return ma - mb;
    return a.order - b.order;
  });
  return scored.map((s) => s.cmd);
};

/** Rank an argument step's choices by label, then by description. */
export const rankChoices = (
  choices: ArgChoice[],
  query: string,
): (ArgChoice & { indices: number[] })[] => {
  const q = query.trim();
  if (!q) return choices.map((c) => ({ ...c, indices: [] }));
  const scored: {
    c: ArgChoice & { indices: number[] };
    score: number;
    order: number;
  }[] = [];
  choices.forEach((c, order) => {
    const byLabel = fuzzyMatch(q, c.label);
    const byDesc = c.description ? fuzzyMatch(q, c.description) : null;
    if (byLabel)
      scored.push({
        c: { ...c, indices: byLabel.indices },
        score: byLabel.score,
        order,
      });
    else if (byDesc)
      scored.push({
        c: { ...c, indices: [] },
        score: byDesc.score - 200,
        order,
      });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((s) => s.c);
};

// ---------------------------------------------------------------------------
// "Run in Term tab: <text>"
// ---------------------------------------------------------------------------

/**
 * The palette's last entry runs the typed text as a shell command in the
 * Term tab. It is never the default for ordinary words — a typo of a command
 * name must not become a shell command — except when the text starts with
 * `$`, the explicit form (`>$ git status`). Returns the command line and
 * whether it is the explicit form, or null when there is nothing to run.
 */
export const termCommandOf = (
  query: string,
): { text: string; explicit: boolean } | null => {
  const q = query.trim();
  if (!q) return null;
  if (q.startsWith('$')) {
    const text = q.slice(1).trim();
    return text ? { text, explicit: true } : null;
  }
  return { text: q, explicit: false };
};

/**
 * Which row Enter runs when the list is first shown: the first command, or
 * the Term entry only in its explicit `$` form. -1 = nothing (Enter does
 * nothing but say how to pick the Term entry).
 */
export const defaultSelection = (
  commandCount: number,
  term: { explicit: boolean } | null,
): number => {
  if (term?.explicit) return 0; // the Term entry is put first in this form
  return commandCount > 0 ? 0 : -1;
};

// ---------------------------------------------------------------------------
// Recently used
// ---------------------------------------------------------------------------

export const MRU_KEY = 'codev-command-mru';
/** How much a recently used command is lifted while a query is typed. */
export const MRU_LIFT = 60;
export const MRU_MAX = 8;

export const pushMru = (mru: string[], id: string, max = MRU_MAX): string[] =>
  [id, ...mru.filter((x) => x !== id)].slice(0, max);

/** Read the list; anything unreadable is an empty list, unknown ids dropped. */
export const parseMru = (raw: string | null, known: Set<string>): string[] => {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is string => typeof x === 'string' && known.has(x))
      .slice(0, MRU_MAX);
  } catch {
    return [];
  }
};

export const COMMAND_IDS = new Set(COMMANDS.map((c) => c.id));
