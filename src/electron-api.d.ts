/** Type definitions for the Electron IPC API exposed via preload.ts */

type IpcCallback = (event: Electron.IpcRendererEvent, ...args: any[]) => void;

/** One configured Claude Code account (codev multi-account). */
interface CodevAccountInfo {
  label: string;
  dir: string;
  isAnchor: boolean; // the anchor ~/.claude account (not the dispatcher default)
  isCurrentDefault: boolean; // what bare `claude` resolves to
  // Launch this account with its auto-memory redirected to the anchor's, per
  // project. Always false/absent on the anchor itself.
  shareMemoryWithAnchor?: boolean;
  email?: string;
  org?: string;
  loggedIn?: boolean;
}

/** One captured member of a saved session list (see src/session-lists.ts). */
interface SessionListMemberRecord {
  sessionId: string;
  project: string;
  projectName: string;
  accountLabel?: string;
  title?: string;
  branch?: string;
  pinned: boolean;
  lastTimestamp: number;
  recap?: { text: string; at: string };
  lastUserMessage?: string;
  lastAssistantMessage?: string;
  /** A background session (`claude --bg`) at capture. */
  background?: boolean;
}

interface SessionListRecord {
  id: string;
  name: string;
  createdAt: string;
  members: SessionListMemberRecord[];
  /** `auto`: an auto backup of the running sessions (rotated). */
  kind?: 'auto';
}

interface AIAssistantOptionsInfo {
  options: { model: string; captureSelection: boolean; openNearCursor: boolean };
  /** '' when the user has not picked a model (the default applies). */
  storedModel: string;
  defaultModel: string;
  modelOptions: { id: string; label: string }[];
  accessibilityTrusted: boolean;
  isMac: boolean;
}

/** Settings → Sessions → Session Status health (#93); see session-status-hooks.ts. */
interface StatusHookHealthReport {
  health: {
    script: { path: string; state: 'ok' | 'missing' | 'outdated' | 'not-executable' };
    accounts: {
      label: string;
      settingsPath: string;
      state: 'ok' | 'missing' | 'partial' | 'unreadable';
      missingEvents: string[];
    }[];
    healthy: boolean;
    events: string[];
  };
  enabled: boolean;
  testInstance: boolean;
}

interface IElectronAPI {
  /** The local NestJS server, e.g. http://localhost:55688 (src/instance.ts). */
  serverUrl: string;
  // App actions
  getHomeDir: () => Promise<string>;
  // codev multi-account (Settings → Accounts)
  getAccounts: () => Promise<{
    ok: boolean;
    error?: string;
    accounts?: CodevAccountInfo[];
    shellInstalled?: boolean;
    /** Set in a test instance (its name): account changes are refused there. */
    readOnlyInstance?: string;
    // #163: accounts.sh on disk vs the registry, now and at launch.
    shellFile?: import('./accounts-sh-notice').ShellFileCheck | null;
    shellFileAtLaunch?: import('./accounts-sh-notice').ShellFileCheck | null;
    shellFileManaged?: boolean;
  }>;
  regenerateAccountsSh: () => Promise<{ ok: boolean; error?: string }>;
  // Codex accounts (docs/codex-accounts-design.md)
  getCodexAccounts: () => Promise<{
    ok: boolean;
    error?: string;
    codexAccounts?: { label: string; home: string; hasLogin: boolean; realHome?: string }[];
    /** Claude label → its default Codex label. */
    defaults?: Record<string, string>;
    /** Work organisation → Codex label. */
    orgs?: Record<string, string>;
    /** Organisations whose rule is enforced (#265). */
    enforcedOrgs?: string[];
  }>;
  addCodexAccount: (label: string, home?: string) => Promise<{ ok: boolean; error?: string }>;
  removeCodexAccount: (label: string) => Promise<{ ok: boolean; error?: string }>;
  setDefaultCodex: (
    claudeLabel: string,
    codexLabel: string | null,
  ) => Promise<{ ok: boolean; error?: string }>;
  setCodexOrg: (
    org: string,
    codexLabel: string | null,
    enforce?: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  addAccount: (label: string, anchorName?: string) => Promise<{
    ok: boolean;
    error?: string;
    account?: CodevAccountInfo;
  }>;
  removeAccount: (label: string) => Promise<{ ok: boolean; error?: string }>;
  renameAccount: (
    oldLabel: string,
    newLabel: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  setDefaultAccount: (label: string) => Promise<{ ok: boolean; error?: string }>;
  setAccountsShellHook: (action: 'install' | 'uninstall') => Promise<{
    ok: boolean;
    error?: string;
    changed?: boolean;
    path?: string;
  }>;
  setAccountShareMemory: (
    label: string,
    on: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  getAccountShareStatus: (label: string) => Promise<{
    ok: boolean;
    error?: string;
    status?: Record<
      'claude-md' | 'skills' | 'commands',
      {
        state: {
          kind: 'none' | 'own' | 'linked' | 'broken-link' | 'mixed';
          to?: string;
          linked?: string[];
          own?: string[];
        };
        backups: string[];
        source: string;
        target: string;
      }
    >;
    syncableKeys?: string[];
  }>;
  shareAccountItem: (
    label: string,
    item: string,
    mode: 'link' | 'copy',
  ) => Promise<{ ok: boolean; error?: string; backedUpTo?: string }>;
  unshareAccountItem: (
    label: string,
    item: string,
    opts: { restoreBackup?: boolean; keepCopy?: boolean },
  ) => Promise<{ ok: boolean; error?: string; restoredFrom?: string }>;
  syncAccountSettings: (
    label: string,
    keys: string[],
  ) => Promise<{
    ok: boolean;
    error?: string;
    copied?: string[];
    missingInSource?: string[];
  }>;
  getBannerSeen: () => Promise<boolean>;
  setBannerSeen: () => void;
  invokeVSCode: (path: string, option: string) => void;
  hideApp: () => void;
  /** Tell main which switcher tab is showing (the copy-session shortcut reads it). */
  reportSwitcherMode: (mode: string) => void;
  openFolderSelector: () => void;
  closeAppClick: () => void;
  popupAlert: (alert: string) => void;
  searchWorkingFolder: (path: string) => void;

  // IDE data
  openIDEDataSelector: (idePath: string) => void;
  onIDEDataFolderSelected: (callback: IpcCallback) => void;
  checkIDEDataAccess: (ideMode: string) => Promise<boolean>;
  notifyIDEPreferenceChanged: (preferredIDE: string) => void;
  getIDEPreference: () => Promise<string>;
  getIsMAS: () => Promise<boolean>;
  getLeftClickBehavior: () => Promise<string>;
  setLeftClickBehavior: (behavior: string) => void;

  // App version & update
  getAppVersion: () => Promise<string>;
  checkForUpdate: () => void;
  installUpdate: () => void;
  getUpdateStatus: () => Promise<{ status: string; releaseName?: string; error?: string } | null>;
  onUpdateStatus: (callback: IpcCallback) => void;

  // App mode
  getAppMode: () => Promise<string>;
  setAppMode: (mode: string) => void;
  onAppModeChanged: (callback: IpcCallback) => void;
  onShortcutsUpdated: (callback: IpcCallback) => void;

  // Session terminal settings
  getSessionTerminalApp: () => Promise<string>;
  /** Normal app mode: back to the default size, centred, and forget the remembered bounds (#148). */
  resetSwitcherWindowBounds: () => Promise<void>;
  setSessionTerminalApp: (app: string) => void;
  getSessionTerminalMode: () => Promise<string>;
  setSessionTerminalMode: (mode: string) => void;
  /** Which preview lines a Sessions row shows; the old single setting is migrated on read. */
  getSessionPreview: () => Promise<import('./session-preview').SessionPreviewSettings>;
  setSessionPreviewUserPrompt: (value: import('./session-preview').UserPromptPreview) => void;
  setSessionPreviewAssistantReply: (value: boolean) => void;
  getDefaultSwitcherMode: () => Promise<string>;
  setDefaultSwitcherMode: (mode: string) => void;
  getLoginItemSettings: () => Promise<{ openAtLogin: boolean }>;
  setLoginItemSettings: (openAtLogin: boolean) => void;

  // Session status hooks
  getSessionStatusHooksEnabled: () => Promise<boolean>;
  /** Is the status hook script current and registered in each account (#93)? Read-only. */
  getStatusHookHealth: () => Promise<StatusHookHealthReport>;
  /** Rewrite the hook through the start-up installer; a test instance refuses. */
  reinstallStatusHooks: () => Promise<
    StatusHookHealthReport & {
      ok: boolean;
      reason?: 'test-instance' | 'disabled' | 'failed';
      error?: string;
    }
  >;
  setSessionStatusHooksEnabled: (enabled: boolean) => void;
  getTranscriptArchiveStatus: () => Promise<import('./transcript-archive-service').TranscriptArchiveStatus>;
  runTranscriptArchiveNow: () => Promise<import('./transcript-archive-service').TranscriptArchiveStatus>;
  setTranscriptArchiveEnabled: (
    enabled: boolean,
  ) => Promise<import('./transcript-archive-service').TranscriptArchiveStatus>;
  getSessionStatuses: () => Promise<Record<string, string | null>>;
  onSessionStatusesUpdated: (callback: IpcCallback) => void;
  // Notch pill (issue #118)
  getNotchPillEnabled: () => Promise<boolean>;
  setNotchPillEnabled: (enabled: boolean) => void;
  notchPill: {
    onState: (callback: (view: import('./notch-pill').PillView) => void) => void;
    onPlacement: (callback: (p: { notched: boolean }) => void) => void;
    open: (sessionId: string) => void;
    setInteractive: (on: boolean) => void;
    onRequests: (callback: (cards: import('./notch-pill-window').RequestCard[]) => void) => void;
    decide: (
      id: string,
      sessionId: string,
      nonce: string,
      behavior: 'allow' | 'deny' | 'answer',
      choices?: import('./pill-question').Choice[],
    ) => void;
    setKeyboard: (on: boolean, id?: string) => void;
    openRequest: (sessionId: string) => void;
  };
  // Answer permission prompts from the pill (T2)
  getPillPermissionEnabled: () => Promise<boolean>;
  getPillPermissionError: () => Promise<string>;
  setPillPermissionEnabled: (enabled: boolean) => Promise<{ ok: boolean; error?: string }>;

  // Session pin/hide marks
  getSessionMarks: () => Promise<{
    version: number;
    pins: Record<
      string,
      { pinnedAt: string; cwd: string; accountLabel?: string; group: string | null }
    >;
    hidden: string[];
    /** False when the store exists but could not be read — the pin set is unknown, not empty. */
    known: boolean;
  }>;
  /** `group` pins straight into a pin group (item 18), in the same write. */
  pinSession: (
    sessionId: string,
    info: { cwd?: string; accountLabel?: string; group?: string },
  ) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  unpinSession: (sessionId: string) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  /** Unpin exactly these ids ("unpin all"); `removed` holds their records, for `restorePins`. */
  unpinSessions: (sessionIds: string[]) => Promise<{
    ok: boolean;
    error?: string;
    marks?: any;
    removed?: Record<
      string,
      { pinnedAt: string; cwd: string; accountLabel?: string; group: string | null }
    >;
  }>;
  /** Undo of `unpinSessions`: puts those records back, except ids pinned again or hidden since. */
  restorePins: (
    removed: Record<
      string,
      { pinnedAt: string; cwd: string; accountLabel?: string; group: string | null }
    >,
  ) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  /** Move pinned sessions into a group; null or blank ungroups. Never pins or unpins. */
  setPinGroup: (
    sessionIds: string[],
    group: string | null,
  ) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  /** Rename a pin group (onto an existing name = merge). */
  renamePinGroup: (from: string, to: string) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  /** Delete a pin group: its pins become ungrouped, never unpinned. */
  deletePinGroup: (group: string) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  hideSession: (sessionId: string) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  unhideSession: (sessionId: string) => Promise<{ ok: boolean; error?: string; marks?: any }>;
  onSessionMarksUpdated: (callback: IpcCallback) => () => void;
  getSessionsByIds: (ids: string[]) => Promise<any[]>;

  // Saved session lists (issue #145)
  getSessionLists: () => Promise<{
    version: number;
    lists: SessionListRecord[];
    /** False when the store exists but could not be read — the lists are unknown, not empty. */
    known: boolean;
    /** Present when `known` is false: what the file holds, so the UI can say so. */
    inspection?: {
      known: boolean;
      parseable: boolean;
      rawLists: number;
      rawMembers: number;
      keptLists: number;
      keptMembers: number;
    };
  }>;
  saveSessionList: (
    name: string,
    members: SessionListMemberRecord[],
  ) => Promise<{ ok: boolean; error?: string; lists?: { lists: SessionListRecord[] }; list?: SessionListRecord }>;
  deleteSessionList: (id: string) => Promise<{ ok: boolean; error?: string; lists?: { lists: SessionListRecord[] } }>;
  renameSessionList: (
    id: string,
    name: string,
  ) => Promise<{ ok: boolean; error?: string; lists?: { lists: SessionListRecord[] } }>;
  onSessionListsUpdated: (callback: IpcCallback) => () => void;
  /** Turn an auto backup into a manual list (out of rotation). */
  keepSessionList: (id: string) => Promise<{ ok: boolean; error?: string; lists?: { lists: SessionListRecord[] } }>;
  getSessionAutoBackupEnabled: () => Promise<boolean>;
  /** When this Mac started and was shut down before (src/before-restart); null with the backups off. */
  getRestart: () => Promise<import('./before-restart/before-restart').Restart | null>;
  setSessionAutoBackupEnabled: (enabled: boolean) => Promise<boolean>;

  // Live claude processes (issue #94)
  /** What each registered session is called now, by session id. */
  getSessionNames: () => Promise<import('./live-names').SessionNames>;
  getLiveSessions: () => Promise<{
    live: {
      pid: number;
      sessionId: string | null;
      cwd: string | null;
      rssKb: number;
      tty: string | null;
      uptimeSec: number;
      registered: boolean;
      entrypoint?: string;
      accountLabel?: string;
      accountIsAnchor?: boolean;
      /** A terminal session whose terminal is closed (#94); absent otherwise. */
      terminalGone?: boolean;
      /** A background session (`claude --bg`), in no terminal tab; absent otherwise. */
      background?: boolean;
      /** With `background`: the id `claude attach` takes. */
      attachId?: string;
      /** With `background`: the job runs a /branch copy; the original session's short id. */
      branchedFrom?: string;
      /** With `background`: an open `claude attach` viewer and the terminal it runs in. */
      viewer?: { pid: number; tty: string; terminal?: string };
    }[];
    staleRegistrations: { pid: number; sessionId: string; cwd: string }[];
    totalRssKb: number;
    measuredAt: number;
    /** Machine-wide swap and pressure level (1 normal, 2 warn, 4 critical); absent when unreadable. */
    memory?: { swapUsedMb: number; swapTotalMb: number; level: number };
  }>;

  /** CPU and memory of each running session with all it started; takes two seconds the first time. */
  sessionLoad: () => Promise<import('./session-load/load-view').LoadAnswer>;
  /** Who uses the memory, by footprint; costs about a second of CPU, one answer serves a minute. */
  memoryUsers: () => Promise<import('./session-load/use-memory').UsersAnswer>;
  /** Stops the heavy programs that the session in this process started. */
  pauseSession: (pid: number, sessionId: string) => Promise<import('./session-load/use-memory').ActionAnswer>;
  unpauseSession: (sessionPid: number, sessionStart: string) => Promise<import('./session-load/use-memory').ActionAnswer>;
  pausedPrograms: () => Promise<import('./session-load/use-memory').PausedAnswer>;
  onPausedProgramsChanged: (callback: () => void) => void;
  /** A memory warning has measured again who uses the memory. */
  onMemoryUsersChanged: (callback: () => void) => void;
  /** A click on the memory warning: show the live view with `stats` on. */
  onShowSessionLoad: (callback: () => void) => void;
  getMemoryWarningEnabled: () => Promise<boolean>;
  setMemoryWarningEnabled: (enabled: boolean) => Promise<boolean>;

  /**
   * Stop a session whose terminal is gone (#94), after the user confirms in
   * a dialog the main process shows. Refuses anything else.
   */
  stopTerminalGoneSession: (
    pid: number,
    sessionId: string,
    title?: string,
  ) => Promise<
    | { ok: true }
    | { ok: false; reason: 'not-terminal-gone' | 'cancelled' | 'changed' | 'failed'; error?: string }
  >;

  /**
   * Attach a running background session (`claude --bg`) in a new tab of
   * the launch terminal: `claude attach <id>` (background-session.ts).
   */
  attachBackgroundSession: (
    sessionId: string,
    pid: number,
  ) => Promise<import('./claude-session-utility').AttachBackgroundResult>;

  // Claude Code sessions
  /** The threads of every Codex account; exec, subagent and archived ones left out. */
  codexSessions: () => Promise<import('./codex-rows').CodexRowData[]>;
  /** Goes to its tab, or resumes it in a new one; a notice says why not. */
  openCodexSession: (sessionId: string, home: string) => void;
  /** How much of each account's usage limits is used, when some program writes it down. */
  usageReadings: () => Promise<import('./cli/usage-reading').UsageAnswer>;
  /** Which of these sessions a usage limit has stopped, by id. */
  limitStops: (
    sessions: import('./usage-line/usage-line').LimitQuestion[],
  ) => Promise<Record<string, import('./usage-line/usage-line').LimitStop>>;
  /** What `codev session waiting` finds, with what the user put away marked. */
  waitingList: () => Promise<import('./waiting-view/waiting-view').WaitingAnswer>;
  setWaitingAway: (item: { key: string; kind: string; since: string }, on: boolean) => Promise<void>;
  /** What happened since a time (`8h`, `07:30`; null: the last break), from `codev session now`. */
  awaySessions: (since: string | null) => Promise<import('./away-view/away-view').Answer<import('./away-view/away-view').AwaySessions>>;
  awayPulls: (since: string | null) => Promise<import('./away-view/away-view').Answer<import('./away-view/away-view').AwayPulls>>;
  getClaudeSessions: (limit?: number) => Promise<any>;
  searchClaudeSessions: (query: string) => Promise<{
    sessions: any[];
    snippets: Record<
      string,
      {
        snippet: string;
        promptIndex: number;
        isLastPrompt: boolean;
        /** Prompts in the index for this session — what `promptIndex` counts against (not `messageCount`). */
        promptCount: number;
        /** Every prompt hit (up to 20): where, when, and the prompts around it. */
        hits: {
          promptIndex: number;
          snippet: string;
          at: number;
          before?: string;
          after?: string;
        }[];
        /** Epoch ms of the latest hit; 0 when the match was not in a prompt. */
        matchedAt: number;
        /** Fields the query matched in — the `MatchField` union the main process produces. */
        reasons: import('./session-search').MatchField[];
      }
    >;
  }>;
  /** `text:` queries — the full-text index's sessions, best first (docs/transcript-search-design.md). */
  searchTranscripts: (
    query: string,
  ) => Promise<import('./claude-session-utility').TranscriptSearchResponse>;
  getTranscriptIndexStatus: () => Promise<{
    available: boolean;
    binary: string | null;
    indexDir: string;
    updating: boolean;
    lastUpdate: { at: number; ok: boolean; summary: string } | null;
  }>;
  detectActiveSessions: () => Promise<{
    activeMap: Record<string, number>;
    vscodeSessions: any[];
    entrypoints: Record<string, string>;
  }>;
  detectTerminalApps: (pidMap: Record<string, number>, entrypointMap?: Record<string, string>) => Promise<Record<string, string>>;
  scanClosedVSCodeSessions: (activeSessionIds: string[]) => Promise<any[]>;
  refreshSessionPreview: (sessions: any[]) => Promise<Record<string, { lastUserMessage: string; lastAssistantMessage: string; lastTimestamp: number }>>;
  /** `accountLabel` resolves the account for a session no history knows (a saved-list member). */
  openClaudeSession: (
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    activePid?: number,
    customTitle?: string,
    accountLabel?: string,
    /** When the switch was asked for; feeds the switch timing log only. */
    stamp?: { wallMs: number; perfEpochMs: number; via: 'enter' | 'click'; rows: number },
  ) => void;
  /**
   * Resume a Claude Desktop session with `claude --resume` in the configured
   * terminal instead of opening it in Desktop (issue #167). Refused in main
   * when `isActive` (Desktop's process would be a second writer).
   */
  resumeSessionInTerminal: (
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    customTitle?: string,
    accountLabel?: string,
    stamp?: { wallMs: number; perfEpochMs: number; via: 'enter' | 'click'; rows: number },
  ) => void;
  /** Resume the given saved-list members that are not running; staggered, skips report why. */
  openSessionListMembers: (
    members: {
      sessionId: string;
      project: string;
      accountLabel?: string;
      title?: string;
      background?: boolean;
      /** Start its stopped loop again: the `/loop …` that was shown (member-loops.ts). */
      restartLoop?: string;
    }[],
  ) => Promise<{
    opened: string[];
    skipped: { sessionId: string; reason: string }[];
    /** Opened with their loop running again. */
    loopsRestarted: string[];
    /** Opened without the loop that was asked for, and why. */
    loopsLeft: { sessionId: string; reason: string }[];
    /** Set when nothing could be attempted at all (e.g. the embedded terminal is selected). */
    error?: string;
  }>;
  /** By session id: the members whose `/loop` stopped without anybody ending it. */
  loadStoppedLoops: (
    members: { sessionId: string; project: string; accountLabel?: string }[],
  ) => Promise<Record<string, import('./member-loops').MemberLoop>>;
  /** `terminalApp`: one launch in another terminal than the setting (command palette). */
  launchNewClaudeSession: (projectPath: string, accountLabel?: string, terminalApp?: string) => void;
  launchNewClaudeSessionInCodev: (projectPath: string) => void;
  copyClaudeSessionCommand: (sessionId: string, projectPath: string) => void;
  /** null when the id is unusable or the lookup failed. */
  getSessionIdentity: (
    sessionId: string,
    project: string,
    accountLabel?: string,
    fallbackTitle?: string,
    /** Leaves `resumeCommand` empty: it can take a git (seconds on a busy Mac). */
    noCommand?: boolean,
  ) => Promise<import('./cli/session-identity-fields').SessionIdentity | null>;
  copyText: (text: string) => Promise<boolean>;
  /**
   * Conversation view (⌘O): the last page of a session's transcript, and the
   * path to pass back to `transcriptEarlier` / `transcriptTail`. `path` null:
   * no transcript was found. Null: the lookup failed. `view: 'panel'` reads
   * the last turn only (the Sessions side panel, src/session-panel).
   */
  transcriptOpen: (
    sessionId: string,
    project: string,
    accountLabel?: string,
    view?: 'panel',
  ) => Promise<{
    path: string | null;
    page: import('./cli/transcript-pages').TranscriptPage | null;
    /** Read from CodeV's transcript archive: Claude Code has deleted the original. */
    archived?: boolean;
  } | null>;
  /** The page that ends at byte `before`; null when refused or failed. */
  transcriptEarlier: (
    file: string,
    before: number,
  ) => Promise<import('./cli/transcript-pages').TranscriptPage | null>;
  /** Is the session in the middle of a turn; null when refused or failed. */
  sessionTurn: (
    sessionId: string,
    file: string,
  ) => Promise<import('./cli/session-turn').TurnState | null>;
  /** The question the session waits with, for the view that shows `transcript`; `shown`: the one on screen (session-asks.ts). */
  sessionAsk: (sessionId: string, transcript: string, shown?: string) => Promise<import('./session-asks').SessionAsk | null>;
  /** Answer it. Applied once, and only while exactly this question is open. */
  answerSessionAsk: (
    sessionId: string,
    id: string,
    nonce: string,
    choices: import('./pill-question').Choice[],
  ) => Promise<import('./session-asks').AnswerResult>;
  /** Switch to the running session; false when it was not found. */
  openAskingSession: (sessionId: string) => Promise<boolean>;
  /** A question was opened, answered or ended, in any session. Returns the way to stop listening. */
  onSessionAsksChanged: (callback: () => void) => () => void;
  /** One more use of a feature; nothing happens unless the person turned counting on (feature-use.ts). */
  countUse: (name: import('./feature-use').Feature) => void;
  getFeatureUse: () => Promise<boolean>;
  setFeatureUse: (on: boolean) => Promise<void>;
  /** Show the file in the Finder; false when nothing has been counted yet. */
  showFeatureUse: () => Promise<boolean>;
  /** What the session asked since the user last wrote to it, oldest first; null when refused or failed. */
  openQuestions: (file: string) => Promise<import('./cli/open-questions').OpenQuestion[] | null>;
  /** Where a pasted or dropped file is; empty when it is not a file on this Mac. */
  pathForFile: (file: File) => string;
  /** Save a picture from the clipboard for a reply that names it (reply-images/reply-image.ts). */
  saveReplyImage: (bytes: Uint8Array) => Promise<import('./reply-images/reply-image').SavedImage>;
  /** Complete lines appended since byte `after`; null when refused or failed. */
  transcriptTail: (
    file: string,
    after: number,
    maxGap?: number,
  ) => Promise<import('./cli/transcript-pages').TranscriptTail | null>;
  /** Type a reply into the session's terminal, or resume it with the reply; `ok` when its transcript shows it (session-reply.ts). */
  deliverReply: (
    target: import('./session-reply').ReplyTarget,
    text: string,
  ) => Promise<import('./session-reply').ReplyResult>;
  /** What `deliverReply` would answer now; nothing is typed, sent or started. */
  previewReply: (
    target: import('./session-reply').ReplyTarget,
    text: string,
  ) => Promise<import('./session-reply').ReplyResult>;
  /**
   * Conversation view: the commits memsaga made for this session (its
   * `Session:` line), newest first. Null: memsaga's data repository is not
   * there (or the id is not a session id) — hide the tab.
   */
  memsagaChanges: (
    sessionId: string,
  ) => Promise<import('./cli/memsaga-changes').MemoryChangesResult | null>;
  /** One of this session's memsaga commits as a patch, capped; null when refused or failed. */
  memsagaDiff: (
    sessionId: string,
    sha: string,
  ) => Promise<import('./cli/memsaga-changes').CommitDiff | null>;
  /** Remote access over Tailscale Serve (src/remote-access/). */
  getRemoteAccessState: () => Promise<import('./remote-access/controller').RemoteAccessState>;
  enableRemoteAccess: (opts: {
    localPort?: number;
    httpsPort?: number;
    allowedLogins?: string[];
  }) => Promise<import('./remote-access/controller').RemoteAccessState>;
  disableRemoteAccess: () => Promise<import('./remote-access/controller').RemoteAccessState>;
  rotateRemoteAccessToken: () => Promise<import('./remote-access/controller').RemoteAccessState>;
  loadSessionEnrichment: (sessions: any[]) => Promise<{
    titles: Record<string, string>;
    branches: Record<string, string>;
    prLinks: Record<string, { prNumber: number; prUrl: string }>;
    /** The transcript's `away_summary` recap line, when the session has one. */
    recaps: Record<string, { text: string; at: string }>;
    /** Per session of the call: true when its transcript is gone (#135). */
    expired: Record<string, boolean>;
    /** Per session of the call: true when it is gone but CodeV's archive has a copy (resumable). */
    archived: Record<string, boolean>;
  }>;
  loadLastAssistantResponses: (sessions: any[]) => Promise<Record<string, string>>;
  loadProjectBranches: (paths: string[]) => Promise<Record<string, string>>;
  detectActiveIDEProjects: () => Promise<string[]>;

  // VS Code SQLite
  fetchVSCodeBasedIDESqlite: () => void;
  onVSCodeBasedSqliteRead: (callback: IpcCallback) => void;
  deleteVSCodeBasedIDESqliteRecord: (path: string) => void;
  onVSCodeBasedSqliteRecordDeleted: (callback: IpcCallback) => void;

  // Window events
  openExternal: (url: string) => void;
  onFolderSelected: (callback: IpcCallback) => void;
  onWorkingFolderIterated: (callback: IpcCallback) => void;
  onFocusWindow: (callback: IpcCallback) => void;
  /** The person asked for the window (a shortcut, the Dock, the tray), hidden or behind others. */
  onSwitcherOpened: (callback: IpcCallback) => void;
  /** Whether the window can be seen (src/window-seen.ts). */
  onWindowSeen: (callback: (event: unknown, seen: boolean) => void) => void;
  onSwitchToTerminal: (callback: IpcCallback) => void;
  /** A switch or launch script was killed by its timeout: text for the banner. */
  onSwitchNotice: (callback: IpcCallback) => void;
  /** Quick Switcher was shown: if the window sits on Term, go to the default tab. */
  onQuickSwitcherLeaveTerminal: (callback: IpcCallback) => void;
  onCheckTerminalAndHide: (callback: IpcCallback) => void;
  /** ⌃⌘K: open the command palette; `toggle` = the window was already in front. */
  onCommandPaletteShortcut: (callback: IpcCallback) => void;
  onXWinNotFound: (callback: IpcCallback) => void;

  // AI Assistant insight events
  onCodeToGenerateInsight: (callback: IpcCallback) => void;
  onAIAssistantInsightStart: (callback: IpcCallback) => void;
  onAIAssistantInsightChunk: (callback: IpcCallback) => void;
  onAIAssistantInsightComplete: (callback: IpcCallback) => void;
  onAIAssistantInsightError: (callback: IpcCallback) => void;
  onDetectedLanguage: (callback: IpcCallback) => void;
  onSkipInsight: (callback: IpcCallback) => void;

  // UI mode
  notifyAIAssistantInsightCompleted?: (completed: boolean) => void;
  notifyInsightCompleted?: (completed: boolean) => void;
  onSetUIMode: (callback: IpcCallback) => void;
  notifyUIMode: (mode: string) => void;
  onLoadLatestConversation: (callback: IpcCallback) => void;
  onFindConversationByCode: (callback: IpcCallback) => void;

  // Chat
  sendChatMessage: (message: string, messageHistory: any[], additionalContext?: any) => void;
  onChatResponse: (callback: IpcCallback) => void;
  onChatResponseStart: (callback: IpcCallback) => void;
  onChatResponseChunk: (callback: IpcCallback) => void;
  onChatResponseComplete: (callback: IpcCallback) => void;
  onChatResponseError: (callback: IpcCallback) => void;
  onChatConversationSaved: (callback: IpcCallback) => void;
  onAIAssistantNotice: (callback: IpcCallback) => void;

  // AI Assistant options
  getAIAssistantOptions: () => Promise<AIAssistantOptionsInfo>;
  setAIAssistantOptions: (patch: {
    model?: string;
    captureSelection?: boolean;
    openNearCursor?: boolean;
  }) => Promise<AIAssistantOptionsInfo['options']>;
  requestAccessibilityAccess: () => Promise<boolean>;

  // Settings windows
  onOpenAIAssistantSettings: (callback: IpcCallback) => void;
  onOpenApiKeySettings: (callback: IpcCallback) => void;
  onOpenLeftClickSettings: (callback: IpcCallback) => void;
  onOpenIDESettings: (callback: IpcCallback) => void;

  // Conversation history
  saveConversation: (conversation: any) => Promise<any>;
  updateConversation: (id: string, conversation: any) => Promise<any>;
  getConversation: (id: string) => Promise<any>;
  getConversations: (params: any) => Promise<any>;
  getLatestConversation: (isFromCode?: boolean) => Promise<any>;
  deleteConversation: (id: string) => Promise<any>;
  addMessageToConversation: (id: string, message: any) => Promise<any>;
  searchConversations: (searchTerm: string) => Promise<any>;

  // Keyboard shortcuts
  getShortcuts: () => Promise<import('./shortcut-defaults').ShortcutSettings>;
  setShortcut: (key: string, accelerator: string) => Promise<{ success: boolean; error?: string }>;
  resetShortcuts: () => Promise<import('./shortcut-defaults').ShortcutSettings>;
  pauseShortcut: (key: string) => Promise<void>;
  resumeShortcut: (key: string) => Promise<void>;

  // Terminal (node-pty + xterm.js)
  terminalGetCwd: () => Promise<string | null>;
  terminalSpawn: (options: { cwd?: string; cols?: number; rows?: number }) => void;
  terminalAttach: (cols: number, rows: number) => void;
  terminalInput: (data: string) => void;
  /** One OSC 7501 report the Term tab saw (not the probe), unparsed. */
  terminalProgramStatus: (payload: string) => void;
  terminalResize: (cols: number, rows: number) => void;
  terminalIsSpawned: () => Promise<boolean>;
  terminalRunCommand: (text: string) => Promise<import('./term-run').TermRunResult>;
  terminalKill: () => void;
  onTerminalData: (callback: IpcCallback) => void;
  onTerminalExit: (callback: IpcCallback) => void;
  // A pane of Rex shown live in the Term tab (src/rex-live).
  rexLivePanes: () => Promise<import('./rex-live/live-service').PanesAnswer>;
  rexLiveOpen: (view: number, target: import('./rex-live/live-service').OpenTarget) => Promise<import('./rex-live/live-service').OpenAnswer>;
  rexLiveType: (view: number, front: number, input: import('./rex-live/pane-view').PaneInput) => Promise<import('./rex-live/live-service').InputAnswer>;
  rexLiveRedraw: (view: number) => void;
  rexLiveClose: (view: number) => void;
  onRexLive: (callback: IpcCallback) => void;

  // Legacy aliases (ai-assistant-ui.tsx compatibility)
  onInsightStart?: (callback: IpcCallback) => void;
  onInsightChunk?: (callback: IpcCallback) => void;
  onInsightComplete?: (callback: IpcCallback) => void;
  onInsightError?: (callback: IpcCallback) => void;
}

declare global {
  interface Window {
    electronAPI: IElectronAPI;
  }
}

export {};
