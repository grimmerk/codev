// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // The local NestJS server's URL. Asked once, synchronously, so renderer
  // modules can keep a plain constant; main owns the port (src/instance.ts).
  serverUrl: ipcRenderer.sendSync('get-server-url') as string,
  getHomeDir: () => ipcRenderer.invoke('get-home-dir'),
  // codev multi-account (Settings → Accounts)
  getAccounts: () => ipcRenderer.invoke('accounts-get'),
  addAccount: (label: string, anchorName?: string) =>
    ipcRenderer.invoke('accounts-add', label, anchorName),
  removeAccount: (label: string) => ipcRenderer.invoke('accounts-remove', label),
  renameAccount: (oldLabel: string, newLabel: string) =>
    ipcRenderer.invoke('accounts-rename', oldLabel, newLabel),
  setDefaultAccount: (label: string) =>
    ipcRenderer.invoke('accounts-set-default', label),
  setAccountsShellHook: (action: 'install' | 'uninstall') =>
    ipcRenderer.invoke('accounts-shell-hook', action),
  regenerateAccountsSh: () => ipcRenderer.invoke('accounts-regenerate'),
  // Codex accounts (docs/codex-accounts-design.md)
  getCodexAccounts: () => ipcRenderer.invoke('codex-accounts-get'),
  addCodexAccount: (label: string, home?: string) =>
    ipcRenderer.invoke('codex-accounts-add', label, home),
  removeCodexAccount: (label: string) =>
    ipcRenderer.invoke('codex-accounts-remove', label),
  setDefaultCodex: (claudeLabel: string, codexLabel: string | null) =>
    ipcRenderer.invoke('codex-accounts-set-default', claudeLabel, codexLabel),
  setCodexOrg: (org: string, codexLabel: string | null, enforce?: boolean) =>
    ipcRenderer.invoke('codex-accounts-set-org', org, codexLabel, enforce),
  setAccountShareMemory: (label: string, on: boolean) =>
    ipcRenderer.invoke('accounts-share-memory', label, on),
  getAccountShareStatus: (label: string) =>
    ipcRenderer.invoke('accounts-share-status', label),
  shareAccountItem: (label: string, item: string, mode: 'link' | 'copy') =>
    ipcRenderer.invoke('accounts-share', label, item, mode),
  unshareAccountItem: (
    label: string,
    item: string,
    opts: { restoreBackup?: boolean; keepCopy?: boolean },
  ) => ipcRenderer.invoke('accounts-unshare', label, item, opts),
  syncAccountSettings: (label: string, keys: string[]) =>
    ipcRenderer.invoke('accounts-sync-settings', label, keys),
  getBannerSeen: () => ipcRenderer.invoke('get-banner-seen'),
  setBannerSeen: () => ipcRenderer.send('set-banner-seen'),
  invokeVSCode: (path: string, option: string) =>
    ipcRenderer.send('invoke-vscode', path, option),

  hideApp: () => ipcRenderer.send('hide-app'),
  reportSwitcherMode: (mode: string) => ipcRenderer.send('switcher-mode', mode),
  openFolderSelector: () => ipcRenderer.send('open-folder-selector'),
  closeAppClick: () => ipcRenderer.send('close-app-click'),
  popupAlert: (alert: string) => ipcRenderer.send('pop-alert', alert),
  searchWorkingFolder: (path: string) =>
    ipcRenderer.send('search-working-folder', path),

  openIDEDataSelector: (idePath: string) =>
    ipcRenderer.send('open-ide-data-selector', idePath),
  onIDEDataFolderSelected: (callback: any) =>
    ipcRenderer.on('ide-data-folder-selected', callback),
  checkIDEDataAccess: (ideMode: string) => ipcRenderer.invoke('check-ide-data-access', ideMode),
  notifyIDEPreferenceChanged: (preferredIDE: string) => ipcRenderer.send('ide-preference-changed', preferredIDE),
  getIDEPreference: () => ipcRenderer.invoke('get-ide-preference'),
  getIsMAS: () => ipcRenderer.invoke('get-is-mas'),
  getLeftClickBehavior: () => ipcRenderer.invoke('get-left-click-behavior'),
  setLeftClickBehavior: (behavior: string) => ipcRenderer.send('set-left-click-behavior', behavior),

  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  checkForUpdate: () => ipcRenderer.send('check-for-update'),
  installUpdate: () => ipcRenderer.send('install-update'),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  onUpdateStatus: (callback: any) => ipcRenderer.on('update-status', callback),
  getAppMode: () => ipcRenderer.invoke('get-app-mode'),
  setAppMode: (mode: string) => ipcRenderer.send('set-app-mode', mode),
  onAppModeChanged: (callback: any) => ipcRenderer.on('app-mode-changed', callback),
  onShortcutsUpdated: (callback: any) => ipcRenderer.on('shortcuts-updated', callback),
  getSessionTerminalApp: () => ipcRenderer.invoke('get-session-terminal-app'),
  resetSwitcherWindowBounds: () =>
    ipcRenderer.invoke('reset-switcher-window-bounds'),
  setSessionTerminalApp: (app: string) => ipcRenderer.send('set-session-terminal-app', app),
  getSessionTerminalMode: () => ipcRenderer.invoke('get-session-terminal-mode'),
  setSessionTerminalMode: (mode: string) => ipcRenderer.send('set-session-terminal-mode', mode),
  getSessionPreview: () => ipcRenderer.invoke('get-session-preview'),
  setSessionPreviewUserPrompt: (value: string) => ipcRenderer.send('set-session-preview-user-prompt', value),
  setSessionPreviewAssistantReply: (value: boolean) => ipcRenderer.send('set-session-preview-assistant-reply', value),
  getDefaultSwitcherMode: () => ipcRenderer.invoke('get-default-switcher-mode'),
  setDefaultSwitcherMode: (mode: string) => ipcRenderer.send('set-default-switcher-mode', mode),
  getLoginItemSettings: () => ipcRenderer.invoke('get-login-item-settings'),
  setLoginItemSettings: (openAtLogin: boolean) => ipcRenderer.send('set-login-item-settings', openAtLogin),

  // Session status hooks
  getSessionStatusHooksEnabled: () => ipcRenderer.invoke('get-session-status-hooks-enabled'),
  getStatusHookHealth: () => ipcRenderer.invoke('get-status-hook-health'),
  reinstallStatusHooks: () => ipcRenderer.invoke('reinstall-status-hooks'),
  setSessionStatusHooksEnabled: (enabled: boolean) => ipcRenderer.send('set-session-status-hooks-enabled', enabled),
  getTranscriptArchiveStatus: () => ipcRenderer.invoke('get-transcript-archive-status'),
  setTranscriptArchiveEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('set-transcript-archive-enabled', enabled),
  runTranscriptArchiveNow: () => ipcRenderer.invoke('run-transcript-archive-now'),
  getSessionStatuses: () => ipcRenderer.invoke('get-session-statuses'),
  onSessionStatusesUpdated: (callback: any) => ipcRenderer.on('session-statuses-updated', callback),
  // Notch pill (issue #118): the setting, and the pill window's own channel
  getNotchPillEnabled: () => ipcRenderer.invoke('get-notch-pill-enabled'),
  setNotchPillEnabled: (enabled: boolean) => ipcRenderer.send('set-notch-pill-enabled', enabled),
  notchPill: {
    onState: (callback: (view: unknown) => void) =>
      ipcRenderer.on('notch-pill-state', (_e: unknown, view: unknown) => callback(view)),
    onPlacement: (callback: (p: unknown) => void) =>
      ipcRenderer.on('notch-pill-placement', (_e: unknown, p: unknown) => callback(p)),
    open: (sessionId: string) => ipcRenderer.send('notch-pill-open', sessionId),
    setInteractive: (on: boolean) => ipcRenderer.send('notch-pill-interactive', on),
    // Permission requests (T2): the cards, a card's Allow / Deny, its Open
    onRequests: (callback: (cards: unknown) => void) =>
      ipcRenderer.on('notch-pill-requests', (_e: unknown, cards: unknown) => callback(cards)),
    decide: (
      id: string,
      sessionId: string,
      nonce: string,
      behavior: 'allow' | 'deny' | 'answer',
      choices?: unknown,
    ) => ipcRenderer.send('notch-pill-decide', { id, sessionId, nonce, behavior, choices }),
    // The own-text field of a question was clicked (true), or is done with
    setKeyboard: (on: boolean, id?: string) => ipcRenderer.send('notch-pill-keyboard', on, id),
    openRequest: (sessionId: string) => ipcRenderer.send('notch-pill-open-request', sessionId),
  },
  // Answer permission prompts from the pill (T2, Settings → Sessions, off by default)
  getPillPermissionEnabled: () => ipcRenderer.invoke('get-pill-permission-enabled'),
  getPillPermissionError: () => ipcRenderer.invoke('get-pill-permission-error'),
  setPillPermissionEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('set-pill-permission-enabled', enabled),

  // Session pin/hide marks
  getSessionMarks: () => ipcRenderer.invoke('get-session-marks'),
  pinSession: (sessionId: string, info: { cwd?: string; accountLabel?: string; group?: string }) =>
    ipcRenderer.invoke('pin-session', sessionId, info),
  unpinSession: (sessionId: string) => ipcRenderer.invoke('unpin-session', sessionId),
  unpinSessions: (sessionIds: string[]) => ipcRenderer.invoke('unpin-sessions', sessionIds),
  restorePins: (removed: Record<string, unknown>) => ipcRenderer.invoke('restore-pins', removed),
  setPinGroup: (sessionIds: string[], group: string | null) =>
    ipcRenderer.invoke('set-pin-group', sessionIds, group),
  renamePinGroup: (from: string, to: string) => ipcRenderer.invoke('rename-pin-group', from, to),
  deletePinGroup: (group: string) => ipcRenderer.invoke('delete-pin-group', group),
  hideSession: (sessionId: string) => ipcRenderer.invoke('hide-session', sessionId),
  unhideSession: (sessionId: string) => ipcRenderer.invoke('unhide-session', sessionId),
  onSessionMarksUpdated: (callback: any) => {
    ipcRenderer.on('session-marks-updated', callback);
    return () => ipcRenderer.removeListener('session-marks-updated', callback);
  },
  getSessionsByIds: (ids: string[]) => ipcRenderer.invoke('get-sessions-by-ids', ids),

  // Saved session lists (issue #145) + live processes (issue #94)
  getSessionLists: () => ipcRenderer.invoke('get-session-lists'),
  saveSessionList: (name: string, members: any[]) =>
    ipcRenderer.invoke('save-session-list', name, members),
  deleteSessionList: (id: string) => ipcRenderer.invoke('delete-session-list', id),
  renameSessionList: (id: string, name: string) =>
    ipcRenderer.invoke('rename-session-list', id, name),
  onSessionListsUpdated: (callback: any) => {
    ipcRenderer.on('session-lists-updated', callback);
    return () => ipcRenderer.removeListener('session-lists-updated', callback);
  },
  keepSessionList: (id: string) => ipcRenderer.invoke('keep-session-list', id),
  getSessionAutoBackupEnabled: () => ipcRenderer.invoke('get-session-auto-backup-enabled'),
  getRestart: () => ipcRenderer.invoke('get-restart'),
  setSessionAutoBackupEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('set-session-auto-backup-enabled', enabled),
  getSessionNames: () => ipcRenderer.invoke('get-session-names'),
  getLiveSessions: () => ipcRenderer.invoke('get-live-sessions'),
  sessionLoad: () => ipcRenderer.invoke('session-load'),
  memoryUsers: () => ipcRenderer.invoke('memory-users'),
  pauseSession: (pid: number, sessionId: string) => ipcRenderer.invoke('pause-session', pid, sessionId),
  unpauseSession: (sessionPid: number, sessionStart: string) => ipcRenderer.invoke('unpause-session', sessionPid, sessionStart),
  pausedPrograms: () => ipcRenderer.invoke('paused-programs'),
  onPausedProgramsChanged: (callback: () => void) => ipcRenderer.on('paused-programs-changed', () => callback()),
  onMemoryUsersChanged: (callback: () => void) => ipcRenderer.on('memory-users-changed', () => callback()),
  onShowSessionLoad: (callback: () => void) => ipcRenderer.on('show-session-load', () => callback()),
  getMemoryWarningEnabled: () => ipcRenderer.invoke('get-memory-warning-enabled'),
  setMemoryWarningEnabled: (enabled: boolean) => ipcRenderer.invoke('set-memory-warning-enabled', enabled),
  stopTerminalGoneSession: (pid: number, sessionId: string, title?: string) =>
    ipcRenderer.invoke('stop-terminal-gone-session', pid, sessionId, title),
  attachBackgroundSession: (sessionId: string, pid: number) =>
    ipcRenderer.invoke('attach-background-session', sessionId, pid),

  // Codex threads as rows (src/codex-rows.ts)
  codexSessions: () => ipcRenderer.invoke('codex-sessions'),
  openCodexSession: (sessionId: string, home: string) => ipcRenderer.send('open-codex-session', sessionId, home),
  // "Waiting for you" (src/waiting-view)
  waitingList: () => ipcRenderer.invoke('waiting-list'),
  usageReadings: () => ipcRenderer.invoke('usage-readings'),
  limitStops: (sessions: unknown) => ipcRenderer.invoke('limit-stops', sessions),
  setWaitingAway: (item: unknown, on: boolean) => ipcRenderer.invoke('waiting-set-away', item, on),
  // "Since you were away" (src/away-view)
  awaySessions: (since: string | null) => ipcRenderer.invoke('away-report', 'sessions', since),
  awayPulls: (since: string | null) => ipcRenderer.invoke('away-report', 'prs', since),

  // Claude Code session APIs
  getClaudeSessions: (limit?: number) => ipcRenderer.invoke('get-claude-sessions', limit),
  searchClaudeSessions: (query: string) => ipcRenderer.invoke('search-claude-sessions', query),
  searchTranscripts: (query: string) => ipcRenderer.invoke('search-transcripts', query),
  getTranscriptIndexStatus: () => ipcRenderer.invoke('get-transcript-index-status'),
  detectActiveSessions: () => ipcRenderer.invoke('detect-active-sessions'),
  detectTerminalApps: (pidMap: Record<string, number>, entrypointMap?: Record<string, string>) => ipcRenderer.invoke('detect-terminal-apps', pidMap, entrypointMap),
  scanClosedVSCodeSessions: (activeSessionIds: string[]) => ipcRenderer.invoke('scan-closed-vscode-sessions', activeSessionIds),
  refreshSessionPreview: (sessions: any[]) => ipcRenderer.invoke('refresh-session-preview', sessions),
  openClaudeSession: (
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    activePid?: number,
    customTitle?: string,
    accountLabel?: string,
    stamp?: unknown,
  ) =>
    ipcRenderer.send(
      'open-claude-session',
      sessionId,
      projectPath,
      isActive,
      activePid,
      customTitle,
      accountLabel,
      stamp,
    ),
  resumeSessionInTerminal: (
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    customTitle?: string,
    accountLabel?: string,
    stamp?: unknown,
  ) =>
    ipcRenderer.send(
      'resume-session-in-terminal',
      sessionId,
      projectPath,
      isActive,
      customTitle,
      accountLabel,
      stamp,
    ),
  openSessionListMembers: (
    members: {
      sessionId: string;
      project: string;
      accountLabel?: string;
      title?: string;
      background?: boolean;
      restartLoop?: string;
    }[],
  ) => ipcRenderer.invoke('open-session-list-members', members),
  loadStoppedLoops: (
    members: { sessionId: string; project: string; accountLabel?: string }[],
  ) => ipcRenderer.invoke('load-stopped-loops', members),
  launchNewClaudeSession: (projectPath: string, accountLabel?: string, terminalApp?: string) =>
    ipcRenderer.send('launch-new-claude-session', projectPath, accountLabel, terminalApp),
  launchNewClaudeSessionInCodev: (projectPath: string) =>
    ipcRenderer.send('launch-new-claude-session-in-codev', projectPath),
  copyClaudeSessionCommand: (sessionId: string, projectPath: string) =>
    ipcRenderer.send('copy-claude-session-command', sessionId, projectPath),
  getSessionIdentity: (
    sessionId: string,
    project: string,
    accountLabel?: string,
    fallbackTitle?: string,
    noCommand?: boolean,
  ) =>
    ipcRenderer.invoke(
      'get-session-identity',
      sessionId,
      project,
      accountLabel,
      fallbackTitle,
      noCommand,
    ),
  copyText: (text: string) => ipcRenderer.invoke('copy-text', text),
  transcriptOpen: (sessionId: string, project: string, accountLabel?: string, view?: 'panel') =>
    ipcRenderer.invoke('transcript-open', sessionId, project, accountLabel, view),
  transcriptEarlier: (file: string, before: number) =>
    ipcRenderer.invoke('transcript-earlier', file, before),
  sessionTurn: (sessionId: string, file: string) => ipcRenderer.invoke('session-turn', sessionId, file),
  sessionAsk: (sessionId: string, transcript: string, shown?: string) =>
    ipcRenderer.invoke('session-ask', sessionId, transcript, shown),
  answerSessionAsk: (sessionId: string, id: string, nonce: string, choices: unknown) =>
    ipcRenderer.invoke('answer-session-ask', sessionId, id, nonce, choices),
  openAskingSession: (sessionId: string) => ipcRenderer.invoke('open-asking-session', sessionId),
  onSessionAsksChanged: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('session-asks-changed', listener);
    return () => ipcRenderer.removeListener('session-asks-changed', listener);
  },
  countUse: (name: string) => ipcRenderer.send('count-use', name),
  getFeatureUse: () => ipcRenderer.invoke('get-feature-use'),
  setFeatureUse: (on: boolean) => ipcRenderer.invoke('set-feature-use', on),
  showFeatureUse: () => ipcRenderer.invoke('show-feature-use'),
  openQuestions: (file: string) => ipcRenderer.invoke('open-questions', file),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  saveReplyImage: (bytes: Uint8Array) => ipcRenderer.invoke('save-reply-image', bytes),
  transcriptTail: (file: string, after: number, maxGap?: number) =>
    ipcRenderer.invoke('transcript-tail', file, after, maxGap),
  deliverReply: (target: unknown, text: string) =>
    ipcRenderer.invoke('deliver-reply', target, text),
  previewReply: (target: unknown, text: string) =>
    ipcRenderer.invoke('preview-reply', target, text),
  memsagaChanges: (sessionId: string) => ipcRenderer.invoke('memsaga-changes', sessionId),
  memsagaDiff: (sessionId: string, sha: string) =>
    ipcRenderer.invoke('memsaga-diff', sessionId, sha),
  // Remote access over Tailscale Serve (Settings → Remote)
  getRemoteAccessState: () => ipcRenderer.invoke('remote-access-get-state'),
  enableRemoteAccess: (opts: {
    localPort?: number;
    httpsPort?: number;
    allowedLogins?: string[];
  }) => ipcRenderer.invoke('remote-access-enable', opts),
  disableRemoteAccess: () => ipcRenderer.invoke('remote-access-disable'),
  rotateRemoteAccessToken: () => ipcRenderer.invoke('remote-access-rotate-token'),
  loadSessionEnrichment: (sessions: any[]) => ipcRenderer.invoke('load-session-enrichment', sessions),
  loadLastAssistantResponses: (sessions: any[]) => ipcRenderer.invoke('load-last-assistant-responses', sessions),
  loadProjectBranches: (paths: string[]) => ipcRenderer.invoke('load-project-branches', paths),
  detectActiveIDEProjects: () => ipcRenderer.invoke('detect-active-ide-projects'),

  /** for reading VS Code built-in sqlite */
  fetchVSCodeBasedIDESqlite: () => ipcRenderer.send('fetch-vscode-based-sqlite'),
  onVSCodeBasedSqliteRead: (callback: any) =>
    ipcRenderer.on('vscode-based-sqlite-read', callback),
  deleteVSCodeBasedIDESqliteRecord: (path: string) => ipcRenderer.send('delete-vscode-based-sqlite-record', path),
  onVSCodeBasedSqliteRecordDeleted: (callback: any) =>
    ipcRenderer.on('vscode-based-sqlite-record-deleted', callback),
  

  onFolderSelected: (callback: any) =>
    ipcRenderer.on('folder-selected', callback),

  onWorkingFolderIterated: (callback: any) =>
    ipcRenderer.on('working-folder-iterated', callback),
  openExternal: (url: string) => ipcRenderer.send('open-external', url),
  onFocusWindow: (callback: any) => ipcRenderer.on('window-focus', callback),
  onSwitcherOpened: (callback: any) => ipcRenderer.on('switcher-opened', callback),
  onWindowSeen: (callback: any) => ipcRenderer.on('window-seen', callback),
  onSwitchToTerminal: (callback: any) => ipcRenderer.on('switch-to-terminal', callback),
  onSwitchNotice: (callback: any) => ipcRenderer.on('switch-notice', callback),
  onQuickSwitcherLeaveTerminal: (callback: any) => ipcRenderer.on('quick-switcher-leave-terminal', callback),
  onCheckTerminalAndHide: (callback: any) => ipcRenderer.on('check-terminal-and-hide', callback),
  onCommandPaletteShortcut: (callback: any) => ipcRenderer.on('command-palette-shortcut', callback),
  onXWinNotFound: (callback: any) => ipcRenderer.on('xwin-not-found', callback),

  // Listen for code to explain in the ai assistant window
  onCodeToGenerateInsight: (callback: any) =>
    ipcRenderer.on('code-to-generate-insight', callback),

  // Streaming explanation events
  onAIAssistantInsightStart: (callback: any) =>
    ipcRenderer.on('ai-assistant-insight-start', callback),
  onAIAssistantInsightChunk: (callback: any) =>
    ipcRenderer.on('ai-assistant-insight-chunk', callback),
  onAIAssistantInsightComplete: (callback: any) =>
    ipcRenderer.on('ai-assistant-insight-complete', callback),
  onAIAssistantInsightError: (callback: any) =>
    ipcRenderer.on('ai-assistant-insight-error', callback),
  onDetectedLanguage: (callback: any) =>
    ipcRenderer.on('detected-language', callback),
  onSkipInsight: (callback: any) =>
    ipcRenderer.on('skip-ai-assistant-insight', callback),

  // UI mode control
  notifyAIAssistantInsightCompleted: (completed: boolean) =>
    ipcRenderer.send('ai-assistant-insight-completed', completed),
  onSetUIMode: (callback: any) => ipcRenderer.on('set-ui-mode', callback),
  notifyUIMode: (mode: string) => ipcRenderer.send('ui-mode-changed', mode),
  onLoadLatestConversation: (callback: any) => ipcRenderer.on('load-latest-conversation', callback),
  onFindConversationByCode: (callback: any) => ipcRenderer.on('find-conversation-by-code', callback),

  // Chat-related events and methods
  sendChatMessage: (message: string, messageHistory: any[], additionalContext?: any) =>
    ipcRenderer.send('send-chat-message', message, messageHistory, additionalContext),
  onChatResponse: (callback: any) => ipcRenderer.on('chat-response', callback),
  onChatResponseStart: (callback: any) =>
    ipcRenderer.on('chat-response-start', callback),
  onChatResponseChunk: (callback: any) =>
    ipcRenderer.on('chat-response-chunk', callback),
  onChatResponseComplete: (callback: any) =>
    ipcRenderer.on('chat-response-complete', callback),
  onChatResponseError: (callback: any) =>
    ipcRenderer.on('chat-response-error', callback),
  onChatConversationSaved: (callback: any) =>
    ipcRenderer.on('chat-conversation-saved', callback),
  onAIAssistantNotice: (callback: any) =>
    ipcRenderer.on('ai-assistant-notice', callback),

  // AI Assistant options (model, selection capture, open near cursor)
  getAIAssistantOptions: () => ipcRenderer.invoke('get-ai-assistant-options'),
  setAIAssistantOptions: (patch: any) =>
    ipcRenderer.invoke('set-ai-assistant-options', patch),
  requestAccessibilityAccess: () =>
    ipcRenderer.invoke('request-accessibility-access'),

  // Settings windows events
  onOpenAIAssistantSettings: (callback: any) =>
    ipcRenderer.on('open-ai-assistant-settings', callback),
  onOpenApiKeySettings: (callback: any) =>
    ipcRenderer.on('open-api-key-settings', callback),
  onOpenLeftClickSettings: (callback: any) =>
    ipcRenderer.on('open-left-click-settings', callback),
  onOpenIDESettings: (callback: any) =>
    ipcRenderer.on('open-ide-settings', callback),
    
  // Conversation history APIs
  saveConversation: (conversation: any) => 
    ipcRenderer.invoke('save-conversation', conversation),
  updateConversation: (id: string, conversation: any) => 
    ipcRenderer.invoke('update-conversation', id, conversation),
  getConversation: (id: string) => 
    ipcRenderer.invoke('get-conversation', id),
  getConversations: (params: any) => 
    ipcRenderer.invoke('get-conversations', params),
  getLatestConversation: (isFromCode?: boolean) => 
    ipcRenderer.invoke('get-latest-conversation', isFromCode),
  deleteConversation: (id: string) => 
    ipcRenderer.invoke('delete-conversation', id),
  addMessageToConversation: (id: string, message: any) => 
    ipcRenderer.invoke('add-message-to-conversation', id, message),
  searchConversations: (searchTerm: string) =>
    ipcRenderer.invoke('search-conversations', searchTerm),

  // Custom keyboard shortcuts
  getShortcuts: () => ipcRenderer.invoke('get-shortcuts'),
  setShortcut: (key: string, accelerator: string) => ipcRenderer.invoke('set-shortcut', key, accelerator),
  resetShortcuts: () => ipcRenderer.invoke('reset-shortcuts'),
  pauseShortcut: (key: string) => ipcRenderer.invoke('pause-shortcut', key),
  resumeShortcut: (key: string) => ipcRenderer.invoke('resume-shortcut', key),

  // Terminal (node-pty + xterm.js)
  terminalGetCwd: () => ipcRenderer.invoke('terminal-get-cwd'),
  terminalSpawn: (options: { cwd?: string; cols?: number; rows?: number }) => ipcRenderer.send('terminal-spawn', options),
  terminalAttach: (cols: number, rows: number) => ipcRenderer.send('terminal-attach', cols, rows),
  terminalInput: (data: string) => ipcRenderer.send('terminal-input', data),
  terminalProgramStatus: (payload: string) => ipcRenderer.send('terminal-program-status', payload),
  terminalResize: (cols: number, rows: number) => ipcRenderer.send('terminal-resize', cols, rows),
  terminalIsSpawned: () => ipcRenderer.invoke('terminal-is-spawned'),
  terminalRunCommand: (text: string) => ipcRenderer.invoke('terminal-run-command', text),
  terminalKill: () => ipcRenderer.send('terminal-kill'),
  onTerminalData: (callback: any) => ipcRenderer.on('terminal-data', callback),
  onTerminalExit: (callback: any) => ipcRenderer.on('terminal-exit', callback),

  // A pane of Rex shown live in the Term tab (src/rex-live).
  rexLivePanes: () => ipcRenderer.invoke('rex-live-panes'),
  rexLiveOpen: (view: number, target: unknown) => ipcRenderer.invoke('rex-live-open', view, target),
  rexLiveType: (view: number, front: number, input: unknown) => ipcRenderer.invoke('rex-live-type', view, front, input),
  rexLiveRedraw: (view: number) => ipcRenderer.send('rex-live-redraw', view),
  rexLiveClose: (view: number) => ipcRenderer.send('rex-live-close', view),
  onRexLive: (callback: any) => ipcRenderer.on('rex-live', callback),
});

// All of the Node.js APIs are available in the preload process.
// It has the same sandbox as a Chrome extension.
// window.addEventListener("DOMContentLoaded", () => {
//   const replaceText = (selector: string, text: string) => {
//     const element = document.getElementById(selector);
//     if (element) {
//       element.innerText = text;
//     }
//   };

//   for (const type of ["chrome", "node", "electron"]) {
//     replaceText(`${type}-version`, process.versions[type as keyof NodeJS.ProcessVersions]);
//   }
// });
