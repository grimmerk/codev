import './epipe-fix'; // Must be first — wraps stdout/stderr before any module writes
import './instance-setup'; // Second — test-instance userData before anything reads it

import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Notification,
  screen,
  systemPreferences,
} from 'electron';
import settings from 'electron-settings';
import {
  AI_MODEL_OPTIONS,
  DEFAULT_AI_MODEL,
} from './ai-assistant-models';
import {
  AI_OPTION_KEYS,
  AIAssistantOptions,
  normalizeAIOptions,
  positionNearCursor,
} from './ai-assistant-options';
import { captureSelection, CaptureOutcome } from './selection-capture';
import { createMacCaptureDeps } from './selection-capture-macos';
import { existsSync, readdirSync } from 'fs';
import { DBPathMigrationManager } from './DBPathMigrationManager';
import {
  currentInstanceName,
  currentServerUrl,
  instanceShortcuts,
  instanceTitle,
} from './instance';
import { isMAS, TrayGenerator } from './TrayGenerator';
import {
  BASE_SHORTCUTS,
  SHORTCUT_KEYS,
  ShortcutSettings,
  withShortcutDefaults,
} from './shortcut-defaults';
import { bootstrap } from './server/server';
import { AIAssistantUIMode, isDebug } from './utility';
import {
  readClaudeSessions,
  searchClaudeSessions,
  searchTranscriptSessions,
  detectActiveSessions,
  openSession,
  attachBackgroundSession,
  copyResumeCommand,
  invalidateSessionCache,
  loadSessionEnrichment,
  loadLastAssistantResponses,
  refreshSessionPreview,
  setCodevTerminalCallback,
  setLaunchInCodevTerminalCallback,
  launchNewClaudeSession,
  scanClosedVSCodeSessions,
  getSessionsByIds,
  getSessionIdentity,
  invalidateArchiveIndex,
  locateSessionTranscript,
  findAccountByLabel,
  flushEnrichmentCache,
  isSafeLaunchPath,
  openSessionListMembers,
  runBackgroundEnrichmentScan,
  sessionTitleOf,
} from './claude-session-utility';
import { NotchPill, type PillSession } from './notch-pill-window';
import { PermissionBroker } from './permission-approval';
import {
  installPermissionHook,
  permissionSocketPath,
  removePermissionHook,
} from './permission-hook';
import { PermissionServer } from './permission-server';
import {
  mutateSessionMarks,
  readSessionMarksResult,
  restoreSessionPins,
  unpinManySessionMarks,
  watchSessionMarks,
  withHidden,
  withoutGroup,
  withoutHidden,
  withoutPin,
  withPin,
  withPinGroup,
  withRenamedGroup,
} from './session-marks';
import {
  inspectSessionLists,
  mutateSessionLists,
  normalizeList,
  readSessionListsResult,
  watchSessionLists,
  withList,
  withoutList,
  withRenamedList,
} from './session-lists';
import { collectLiveSessions, readSessionRegistrations, runningCheck } from './live-sessions';
import {
  AutoBackupScheduler,
  autoBackupName,
  combineLists,
  emptyAutoLists,
  keptManualList,
  membersFromRegistrations,
  mutateAutoLists,
  normalizeAutoList,
  readAutoListsResult,
  watchAutoLists,
  withAutoBackup,
  withKeptAutoList,
  withKeptManualList,
  withoutAutoList,
  withRenamedAutoList,
  type AutoBackupReason,
  type AutoLists,
} from './session-auto-backup';
import type { SessionListMember, SessionLists } from './session-lists';
import { isInteractiveRegistration } from './cli/session-self';
import { mergeTermStatus } from './program-status';
import { pidAlive, TermProgramStatus } from './term-program-status';
import {
  execFileText,
  FRONTMOST_APP_SCRIPT,
  FRONTMOST_PID_JXA,
  Notice,
  noticeFor,
  resolveForegroundOutcome,
} from './foreground-session';
import { appAncestorPid, parseProcessTable } from './process-tree';
import { sharedProcessListing } from './cli/session-self';
import { createPendingNotice, setSwitchKilledListener } from './switch-notice';
import { stopTerminalGoneSession } from './terminal-gone';
import { detectTerminals } from './terminal-detect';
import { DefaultTab, FALLBACK_DEFAULT_TAB, normalizeDefaultTab } from './default-tab';
import {
  asUserPrompt,
  legacyModeFor,
  resolveSessionPreview,
  SETTINGS_KEY_ASSISTANT_REPLY,
  SETTINGS_KEY_LEGACY_MODE,
  SETTINGS_KEY_USER_PROMPT,
} from './session-preview';
import { noteLiveReport, startSwitchTiming } from './switch-timing-log';
import { randomBytes, randomUUID } from 'crypto';
import {
  installHooks,
  removeHooks,
  isHooksInstalled,
  readAllStatuses,
  watchStatusDir,
  scanInitialStatuses,
  settleScannedStatuses,
  cleanupStaleStatuses,
  readVSCodeIndex,
  SessionStatus,
  checkHookHealth,
  reinstallHooks,
} from './session-status-hooks';
import * as accountManager from './cli/account-manager';
import { buildTerminalSpawn } from './terminal-spawn';
import * as shareManager from './cli/share-manager';
import { getScannableAccounts, invalidateAccountsCache } from './accounts';
import { codevPtyAccess, deliverReply, setReplyDeps } from './session-reply';
import { foregroundVerdict, readTtyProcs } from './tty-foreground';
import { listSessionChanges, readSessionCommitDiff } from './cli/memsaga-changes';
import { createReplyDeps } from './session-reply-deps';
import {
  isReadableTranscriptFile,
  readTranscriptPage,
  readTranscriptTail,
} from './transcript-pages';
import { initRemoteAccess, shutdownRemoteAccess } from './remote-access/main-wiring';
import {
  initTranscriptIndex,
  searchTranscriptIndex,
  startTranscriptIndexer,
  stopTranscriptIndexer,
  transcriptIndexStatus,
} from './transcript-index-service';
import { isLaunchTerminal } from './launch-terminals';
import { planTermRun, shellSettled, TermRunResult } from './term-run';
import { SURFACE } from './ui-tokens';
import {
  runTranscriptArchiveNow,
  setTranscriptArchiveEnabled,
  startTranscriptArchiver,
  stopTranscriptArchiver,
  transcriptArchiveStatus,
} from './transcript-archive-service';
import { materializeForView, viewCacheDir } from './cli/transcript-archive';
import { isLiveTranscript } from './cli/session-identity';
import {
  deleteRecentProjectRecord,
  openVSCodeBasedIDE,
  readVSCodeBasedIDEState,
  updateIDEDataPath,
} from './vscode-based-ide-utility';

import * as os from 'os';
import * as path from 'path';

const clipboard = require('electron').clipboard;

// This allows TypeScript to pick up the magic constants that's auto-generated by Forge's Webpack
// plugin that tells the Electron app where to look for the Webpack-bundled app code (depending on
// whether you're running in development or production).
declare const SWITCHER_WINDOW_WEBPACK_ENTRY: string;
declare const SWITCHER_WINDOW_PRELOAD_WEBPACK_ENTRY: string;
// AI Assistant window entry point
declare const AI_ASSISTANT_WINDOW_WEBPACK_ENTRY: string;
// Settings window entry point
declare const SETTINGS_WINDOW_WEBPACK_ENTRY: string;
// Notch pill window entry point (issue #118)
declare const NOTCH_PILL_WINDOW_WEBPACK_ENTRY: string;

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (require('electron-squirrel-startup')) {
  // eslint-disable-line global-require
  app.quit();
}

let tray: TrayGenerator = null;
let switcherWindow: BrowserWindow = null;

// Test-instance mode (src/instance.ts): null for the normal app.
const INSTANCE_NAME = currentInstanceName();

// One process per instance (issue #150): two copies of the same instance
// would overwrite each other's marks and lists stores. Electron keys the
// lock on the userData directory, which instance-setup.ts already made
// per-instance — so the installed app and each CODEV_INSTANCE name hold
// separate locks, and a second launch of the same one shows the first.
const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) {
  console.log(
    `[instance] another CodeV${INSTANCE_NAME ? ` "${INSTANCE_NAME}"` : ''} is already running; ` +
      'showing it and quitting. To run beside it, set CODEV_INSTANCE=<name>.',
  );
  app.quit();
} else {
  app.on('second-instance', () => {
    // The tray is made last in startup, after the local server is up. The
    // window exists before that, but its first API calls would fail, so a
    // relaunch during startup shows nothing (normal mode shows the window
    // once startup is done anyway).
    if (tray) showSwitcherWindow();
  });
}
let lastUpdateStatus: Record<string, string> | null = null;
let aiAssistantWindow: BrowserWindow = null; // Track the AI Assistant window
let settingsWindow: BrowserWindow = null; // Track the settings window
let serverProcess: any;

const WIN_WIDTH = 800;
const WIN_HEIGHT = 600;

// App mode: 'normal' (dock visible, no auto-hide) or 'menubar' (hidden dock, auto-hide on blur)
let appMode: 'normal' | 'menubar' = 'normal'; // default to normal for new users

const getWindowPosition = () => {
  // Centred in the primary display's WORK AREA. Its origin is not (0, 0):
  // the menu bar offsets it, and a display arrangement can too.
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  return {
    x: x + Math.round((width - WIN_WIDTH) / 2),
    y: y + Math.round((height - WIN_HEIGHT) / 2),
  };
};

// Menu-bar mode: always the default size, centred, not resizable — the
// window may have been created (and resized, and remembered) in normal
// mode, so this is enforced at every show and at every mode switch rather
// than at creation.
const applyMenubarGeometry = (window: BrowserWindow) => {
  window.setResizable(false);
  window.setSize(WIN_WIDTH, WIN_HEIGHT, false);
  const position = getWindowPosition();
  window.setPosition(position.x, position.y, false);
};

// Normal mode remembers the window's bounds (issue #148). Restoring reads
// the settings file, so a window created and shown in the same tick would
// paint at the default size and then jump: `showSwitcherWindow` waits for
// the restore that is in flight.
const SWITCHER_BOUNDS_KEY = 'switcher-window-bounds';
let pendingBoundsRestore: Promise<void> | null = null;
let saveBoundsTimer: ReturnType<typeof setTimeout> | null = null;

const isDefaultBounds = (b: Electron.Rectangle): boolean => {
  const d = getWindowPosition();
  return (
    b.width === WIN_WIDTH &&
    b.height === WIN_HEIGHT &&
    b.x === d.x &&
    b.y === d.y
  );
};

const restoreSwitcherBounds = async (window: BrowserWindow): Promise<void> => {
  try {
    const saved = (await settings.get(SWITCHER_BOUNDS_KEY)) as
      | { x: number; y: number; width: number; height: number }
      | null
      | undefined;
    if (
      !saved ||
      typeof saved.x !== 'number' ||
      typeof saved.y !== 'number' ||
      typeof saved.width !== 'number' ||
      typeof saved.height !== 'number' ||
      window.isDestroyed() ||
      appMode !== 'normal'
    ) {
      return;
    }
    // Only if the rectangle still lands on a display that exists — a window
    // remembered on an external monitor must not open off-screen after it
    // is unplugged.
    const area = screen.getDisplayMatching(saved).workArea;
    const onScreen =
      saved.x < area.x + area.width &&
      saved.x + saved.width > area.x &&
      saved.y < area.y + area.height &&
      saved.y + saved.height > area.y;
    if (onScreen) {
      window.setBounds({
        ...saved,
        width: Math.max(saved.width, 640),
        height: Math.max(saved.height, 420),
      });
    }
  } catch {
    // Unreadable settings: keep the default size.
  }
};

// Kept until it settles, so every show that lands while the read is in
// flight waits for it; cleared only by the restore that set it, since a
// newer one may have replaced it.
const startBoundsRestore = (window: BrowserWindow) => {
  const restore = restoreSwitcherBounds(window);
  pendingBoundsRestore = restore;
  void restore.finally(() => {
    if (pendingBoundsRestore === restore) pendingBoundsRestore = null;
  });
};

const saveSwitcherBounds = (window: BrowserWindow) => {
  // Only a normal-mode event carries bounds worth remembering. Checked when
  // the event fires, not when the handler was attached: the mode can change
  // under a window that stays alive — and the menu-bar geometry applied by
  // that switch fires resize/move of its own, which must neither be saved
  // nor replace a normal-mode save still pending from a moment before.
  if (window.isDestroyed() || appMode !== 'normal') return;
  const b = window.getBounds();
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(async () => {
    saveBoundsTimer = null;
    try {
      if (isDefaultBounds(b)) {
        // At the default geometry there is nothing to remember — and the
        // reset's own resize/move land here, so the key it just removed is
        // not written back. A resize right after a reset is not at the
        // default, and is saved like any other.
        await settings.unset(SWITCHER_BOUNDS_KEY);
      } else {
        await settings.set(SWITCHER_BOUNDS_KEY, {
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
        });
      }
    } catch {
      // A failed save costs the next launch its position, nothing more.
    }
  }, 400);
};

// ref: https://blog.logrocket.com/building-a-menu-bar-application-with-electron-and-react/
// NOTE: setVisibleOnAllWorkspaces is needed ?
const showSwitcherWindow = () => {
  let window = getSwitcherWindow();

  if (!window) {
    // Recreate window if it has been destroyed
    switcherWindow = createSwitcherWindow();
    window = switcherWindow;
  }

  if (appMode === 'menubar') {
    applyMenubarGeometry(window);
  } else {
    window.setResizable(true);
  }
  const target = window;
  const reveal = () => {
    if (target.isDestroyed()) return;
    if (target.isMinimized()) {
      target.restore();
    }
    target.show();
    target.focus();
  };
  // A restore still in flight (the window was created, or entered normal
  // mode, a moment ago) finishes before the paint; otherwise show now.
  // Revealing is idempotent, so every show during the flight may wait on it.
  const pending = pendingBoundsRestore;
  if (pending) void pending.finally(reveal);
  else reveal();
};

const showAIAssistantWindow = (nearCursor = false) => {
  let position = getWindowPosition();
  if (nearCursor) {
    // Bob-style: open next to the pointer, on the display it is on.
    const cursor = screen.getCursorScreenPoint();
    const { workArea } = screen.getDisplayNearestPoint(cursor);
    const [width, height] = aiAssistantWindow.getSize();
    position = positionNearCursor(cursor, { width, height }, workArea);
  }
  aiAssistantWindow.setPosition(position.x, position.y, false);
  aiAssistantWindow.show();
  // mainWindow.setVisibleOnAllWorkspaces(true);
  aiAssistantWindow.focus();
  // mainWindow.setVisibleOnAllWorkspaces(false);
};

// Handle chat messages from the AI Assistant window
ipcMain.on(
  'send-chat-message',
  (event, message, messageHistory, additionalContext) => {
    // Get the window that sent this message
    const sender = BrowserWindow.fromWebContents(event.sender);
    if (sender && !sender.isDestroyed()) {
      // Forward the message to AnthropicService with additional context
      anthropicService.handleChatMessage(
        message,
        sender,
        messageHistory,
        additionalContext,
      );
    }
  },
);

// Handle UI mode changes to track the current mode
ipcMain.on('ui-mode-changed', (event, mode) => {
  lastUIMode = mode;
});

// Handle insight completion status
ipcMain.on('insight-completed', (event, completed) => {
  lastInsightCompleted = completed; // Keep the same variable name for backward compatibility
});

// Legacy event for backward compatibility
ipcMain.on('ai-assistant-insight-completed', (event, completed) => {
  lastInsightCompleted = completed;
});

// Conversation history IPC handlers
ipcMain.handle('save-conversation', async (_, conversation) => {
  try {
    const response = await axios.post(`${API_URL}/conversations`, conversation);
    return response.data;
  } catch (error) {
    console.error('Error saving conversation:', error);
    throw error;
  }
});

ipcMain.handle('update-conversation', async (_, id, conversation) => {
  try {
    const response = await axios.put(
      `${API_URL}/conversations/${id}`,
      conversation,
    );
    return response.data;
  } catch (error) {
    console.error('Error updating conversation:', error);
    throw error;
  }
});

ipcMain.handle('get-conversation', async (_, id) => {
  try {
    const response = await axios.get(`${API_URL}/conversations/${id}`);
    return response.data;
  } catch (error) {
    console.error('Error fetching conversation:', error);
    throw error;
  }
});

ipcMain.handle('get-conversations', async (_, params = {}) => {
  try {
    const response = await axios.get(`${API_URL}/conversations`, { params });
    return response.data;
  } catch (error) {
    console.error('Error fetching conversations:', error);
    throw error;
  }
});

ipcMain.handle('get-latest-conversation', async (_, isFromCode) => {
  try {
    const params = isFromCode !== undefined ? { isFromCode } : {};
    const response = await axios.get(`${API_URL}/conversations/latest`, {
      params,
    });
    return response.data;
  } catch (error) {
    console.error('Error fetching latest conversation:', error);
    throw error;
  }
});

ipcMain.handle('delete-conversation', async (_, id) => {
  try {
    const response = await axios.delete(`${API_URL}/conversations/${id}`);
    return response.data;
  } catch (error) {
    console.error('Error deleting conversation:', error);
    throw error;
  }
});

ipcMain.handle('add-message-to-conversation', async (_, id, message) => {
  try {
    const response = await axios.post(
      `${API_URL}/conversations/${id}/messages`,
      message,
    );
    return response.data;
  } catch (error) {
    console.error('Error adding message to conversation:', error);
    throw error;
  }
});

ipcMain.handle('search-conversations', async (_, searchTerm) => {
  try {
    const response = await axios.get(`${API_URL}/conversations/search`, {
      params: { term: searchTerm },
    });
    return response.data;
  } catch (error) {
    console.error('Error searching conversations:', error);
    throw error;
  }
});

// Check if switcherWindow exists and is not destroyed
const getSwitcherWindow = () => {
  return switcherWindow && !switcherWindow.isDestroyed() ? switcherWindow : null;
};

// Hide the switcher window if it exists and is not destroyed
const hideSwitcherWindow = () => {
  const window = getSwitcherWindow();
  if (window) {
    window.hide();
  }
};

const onBlur = (event: any) => {
  // Normal mode: don't auto-hide on blur
  if (appMode === 'normal') return;
  hideSwitcherWindow();
};

// A switch or launch script killed by its timeout (switch-notice.ts).
// Shown in the window's banner at once when the window is on screen; in
// Menu Bar mode it hid when the row was chosen, so the notice waits for the
// next time it opens (and is dropped if that is minutes away).
const pendingSwitchNotice = createPendingNotice();
setSwitchKilledListener((message, opts) => {
  const window = getSwitcherWindow();
  if (window && window.isVisible() && !window.isMinimized()) {
    window.webContents.send('switch-notice', message);
  } else {
    // Held for the next time the window opens (dropped after two minutes).
    pendingSwitchNotice.hold(message);
    // A script killed by its timeout reports 5–10 s after the row was
    // chosen, with the window long hidden: say so now, too. The held banner
    // stays as the fallback — `isSupported()` does not mean macOS lets the
    // notification through (an unsigned build, Focus, notifications off).
    if (opts?.late && Notification.isSupported()) {
      new Notification({ title: 'Terminal script timed out', body: message, silent: true }).show();
    }
  }
});

const onFocus = (event: any) => {
  // Don't invalidate session cache on every focus - cache has 5s TTL
  const window = getSwitcherWindow();
  if (window) {
    window.webContents.send('window-focus');
    // A script was killed while the window was hidden: say so now.
    const held = pendingSwitchNotice.take();
    if (held) window.webContents.send('switch-notice', held);
  }
};

/**
 * Test instance: append its name to the window title ("CodeV [test]"), which
 * shows in Mission Control, the Window menu and screenshots. The page's
 * <title> would otherwise replace the BrowserWindow title on every load.
 */
const tagInstanceTitle = (win: BrowserWindow): void => {
  if (!INSTANCE_NAME) return;
  win.on('page-title-updated', (event, title) => {
    event.preventDefault();
    win.setTitle(instanceTitle(title, INSTANCE_NAME));
  });
};

const createAIAssistantWindow = (): BrowserWindow => {
  // If window already exists, just return it - visibility is handled by the caller
  if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
    if (aiAssistantWindow.isMinimized()) {
      aiAssistantWindow.restore();
    }
    aiAssistantWindow.focus();
    return aiAssistantWindow;
  }

  // Calculate position to create a semi-transparent floating window
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;

  // Create window with 800x600 size positioned at the center of the screen
  // Performance optimizations added
  aiAssistantWindow = new BrowserWindow({
    width: 800,
    height: 600,
    x: Math.round(width / 2 - 400),
    y: Math.round(height / 2 - 300),
    webPreferences: {
      preload: SWITCHER_WINDOW_PRELOAD_WEBPACK_ENTRY,
      devTools: false, // Always enable DevTools for debugging
      nodeIntegration: false,
      contextIsolation: true,
      // Performance optimizations
      backgroundThrottling: false, // Prevents throttling when window is in background
      spellcheck: false, // Disable spellcheck for better performance
      enableBlinkFeatures: 'CompositorThreadedScrollbarScrolling', // Use threaded scrolling
    },
    show: true, // Show immediately for better perceived performance
    frame: true,
    fullscreenable: false,
    resizable: true,
    // Solid background
    // Painted before the page loads: the same colour as ai-assistant.html.
    backgroundColor: SURFACE.base,
    opacity: 1.0,
    // Always on top to ensure visibility
    alwaysOnTop: true,
    // Performance optimization
    paintWhenInitiallyHidden: true, // Paint even when initially hidden
  });

  // Load the AI Assistant renderer
  aiAssistantWindow.loadURL(AI_ASSISTANT_WINDOW_WEBPACK_ENTRY);

  // Open DevTools in detached mode to help debug
  if (isDebug) {
    aiAssistantWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // Handle window closed event
  aiAssistantWindow.on('closed', () => {
    aiAssistantWindow = null;
  });

  /** TODO: add window.on('move', () => { */

  tagInstanceTitle(aiAssistantWindow);
  return aiAssistantWindow;
};

// Legacy function for backward compatibility - will be removed after migration
const createCodeAIAssistantWindow = (): BrowserWindow => {
  return createAIAssistantWindow();
};

const createSettingsWindow = (
  settingsType: string = 'ai_assistant_setting',
): BrowserWindow => {
  // If window already exists, just return it - visibility is handled by the caller
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) {
      settingsWindow.restore();
    }
    settingsWindow.focus();

    // Send message to switch to the specified settings type
    if (settingsType === 'ai_assistant_setting') {
      settingsWindow.webContents.send('open-ai-assistant-settings');
    } else if (settingsType === 'apiKey') {
      settingsWindow.webContents.send('open-api-key-settings');
    } else if (settingsType === 'leftClick') {
      settingsWindow.webContents.send('open-left-click-settings');
    } else if (settingsType === 'idePreference') {
      settingsWindow.webContents.send('open-ide-settings');
    }

    return settingsWindow;
  }

  // Calculate position for settings window
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;

  // Create settings window - increased height to ensure save message is visible
  settingsWindow = new BrowserWindow({
    width: 800,
    height: 650, // Increased from 600 to ensure save message is fully visible
    x: Math.round(width / 2 - 400),
    y: Math.round(height / 2 - 325), // Adjusted y position to center the taller window
    webPreferences: {
      preload: SWITCHER_WINDOW_PRELOAD_WEBPACK_ENTRY,
      devTools: false,
      nodeIntegration: false,
      contextIsolation: true,
    },
    show: true,
    frame: true,
    fullscreenable: false,
    resizable: true,
    backgroundColor: '#1a1a1a',
  });

  // Load the settings renderer with the appropriate settings type as a query parameter
  settingsWindow.loadURL(
    `${SETTINGS_WINDOW_WEBPACK_ENTRY}?type=${settingsType}`,
  );

  // Open DevTools in detached mode to help debug
  if (isDebug) {
    settingsWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // Handle window closed event
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });

  tagInstanceTitle(settingsWindow);
  return settingsWindow;
};

const createSwitcherWindow = (initialMode?: string): BrowserWindow => {
  // Create the browser window.
  const window = new BrowserWindow({
    // maximizable: false,
    // minimizable: false, // ux not good
    height: 600,
    width: 800,
    webPreferences: {
      preload: SWITCHER_WINDOW_PRELOAD_WEBPACK_ENTRY,
      devTools: true, //isDebug,
    },

    // hide window by default
    show: false,
    frame: false,
    fullscreenable: false,
    // Normal app mode is a regular window on a large display: let it be
    // resized (issue #148, step 1) and remember where it was. The menu-bar
    // popup stays fixed-size — it is placed by the app, not the user.
    resizable: appMode === 'normal',
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#1e1e1e',
  });

  // and load the index.html of the app.
  // Pass initial mode via hash so renderer can use it synchronously (no async IPC)
  const hash = initialMode ? `#mode=${initialMode}` : '';
  window.loadURL(SWITCHER_WINDOW_WEBPACK_ENTRY + hash);

  if (appMode === 'normal') {
    // Restore the last bounds before the window is first shown.
    startBoundsRestore(window);
  }
  // Attached whatever the mode: the save checks the mode when it fires, so
  // a window created in menu-bar mode and switched to normal mode later is
  // remembered too — the mode changes under a window that stays alive.
  window.on('resize', () => saveSwitcherBounds(window));
  window.on('move', () => saveSwitcherBounds(window));

  // Open external links in default browser
  const { shell } = require('electron');
  window.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' as const };
  });

  // Disable Cmd+R reload (not useful for menu bar app)
  window.webContents.on('before-input-event', (_event: any, input: any) => {
    if (input.meta && input.key === 'r' && !input.control) {
      _event.preventDefault();
    }
  });

  // if (isDebug) {
  //   window.webContents.openDevTools({ mode: 'detach' });
  // }

  if (tray) {
    // TODO: change to use some Tray method & not set tray here
    tray.attachedWindow = window;
  }

  window.on('blur', onBlur);
  window.on('focus', onFocus);

  // mainWindow.on('close', function (event) {
  //   console.log("mainWindow close");
  //   // if below is setup, app.window-all-closed will not be fired
  //   // if(!application.isQuiting){
  //   // event.preventDefault();
  //   // mainWindow.hide();
  //   // // }
  //   // return false;
  // });

  window.on('move', () => {
    const bounds = switcherWindow.getBounds();
    const currentDisplay = screen.getDisplayNearestPoint({
      x: bounds.x,
      y: bounds.y,
    });

    showSwitcherWindow();
  });

  tagInstanceTitle(window);
  return window;
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('ready', () => {
  if (isDebug) {
    console.log('on ready');
  }
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (isDebug) {
    console.log('window-all-closed');
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

/**
 * Settings → General → Default Tab, read the one way every caller uses.
 * Never throws: electron-settings rejects on an unreadable or malformed file,
 * and a shortcut that awaits this must still open the window. Nothing stored,
 * or anything that is not a known tab, is Sessions (`default-tab.ts`).
 */
const readDefaultTab = async (): Promise<DefaultTab> => {
  try {
    return normalizeDefaultTab(await settings.get('default-switcher-mode'));
  } catch (err) {
    console.error('[default-tab] could not read the setting:', err);
  }
  return FALLBACK_DEFAULT_TAB;
};

/** not triggered yet */
app.on('activate', async () => {
  if (isDebug) {
    console.log('activate');
  }
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  // Read BEFORE the count check, so the check and the create run in one tick:
  // with the await between them, two quick Dock clicks could both see zero
  // windows and each create one, orphaning the first.
  const defaultTab = await readDefaultTab();
  if (BrowserWindow.getAllWindows().length === 0) {
    switcherWindow = createSwitcherWindow(defaultTab);
  }
  // Normal mode: clicking Dock icon shows hidden window
  const window = getSwitcherWindow();
  if (window && !window.isVisible()) {
    showSwitcherWindow();
  }
});

/** https://www.electronjs.org/docs/latest/tutorial/ipc */
ipcMain.on('invoke-vscode', (event, path: string, option: string) => {
  // if (isDebug) {
  //   console.log('invoke', { /*event,*/ path });
  //   tray.tray.setTitle(`CodeV(${path ? path[path.length - 1] : 'n'})`);
  // }

  if (!existsSync(path)) {
    if (isDebug) {
      console.log('Path does not exist:', path);
    }
    // send message to Electron, not really use now, just in case
    const window = getSwitcherWindow();
    if (window) {
      window.webContents.send('xwin-not-found');
      
      dialog.showMessageBox(window, {
      message: `Path does not exist: ${path}`,
      buttons: ['OK'],
      defaultId: 0, // bound to buttons array
      cancelId: 1, // bound to buttons array
      });
    }

    return;
  }

  const ifForceReuseWin = option ? true : false;

  openVSCodeBasedIDE(path, ifForceReuseWin);

  hideSwitcherWindow();
});

ipcMain.on('pop-alert', (event, alert: string) => {
  const window = getSwitcherWindow();
  if (window) {
    dialog.showMessageBox(window, {
    message: alert,
    buttons: ['OK'],
    defaultId: 0, // bound to buttons array
    cancelId: 1, // bound to buttons array
    });
  }
});

ipcMain.on('search-working-folder', (event, path: string) => {
  if (!path) {
    return;
  }

  // console.time('readdir');

  // 0.2ms ~ 100 item
  // 0.27ms ~ 2item
  // 0.4ms for git folder, ~200
  /** TODO: use async way to improve performance */
  const directoriesInDIrectory = readdirSync(path, {
    withFileTypes: true,
  });

  /** readdir-all subfolder: 96.554ms */
  const returnPathlist = [];
  // const subListCount = 0; // 3785
  for (const item of directoriesInDIrectory) {
    if (item.name.startsWith('.')) {
      continue;
    }

    const itemPath = path + '/' + item.name;
    if (!item.isDirectory()) {
      if (item.name.endsWith('.code-workspace')) {
        returnPathlist.push(itemPath);
      }
      continue;
    }
    returnPathlist.push(itemPath);

    // TODO: this is macOs path style. use Node.js path.join()
    const targetSpacePath = itemPath + '/' + item.name + '.code-workspace';
    if (existsSync(targetSpacePath)) {
      returnPathlist.push(targetSpacePath);
      // if (targetSpacePath.endsWith('.code-workspace')) {
      //   console.log('targetSpacePath,', targetSpacePath);
      // }
    }
  }

  // console.timeEnd('readdir');
  // console.log({ returnPathlist: returnPathlist.length });

  const window = getSwitcherWindow();
  if (window) {
    window.webContents.send('working-folder-iterated', returnPathlist);
  }
});

ipcMain.handle('get-home-dir', () => {
  return require('os').homedir();
});

// --- codev multi-account management (Settings → Accounts, Batch 2b) ---

/**
 * A test instance reads the real account registry but never changes it:
 * account changes rewrite accounts.sh, ~/.zshrc and other accounts' Claude
 * Code config, all of which the installed app and the real shell use.
 */
const refuseInTestInstance = (what: string) => ({
  ok: false as const,
  error: `${what} are disabled in the test instance "${INSTANCE_NAME}" (CODEV_INSTANCE) — use the installed app`,
});
// Thin IPC wrappers over the shared manager (src/cli/account-manager.ts),
// the same module the `codev account` CLI uses — one generator, no drift.

/**
 * Record this app install's real location in the registry (for the codev()
 * launcher) and refresh accounts.sh. No-op without a registry (single-account
 * users) or in dev. Called at launch AND after account mutations — the latter
 * covers the fresh-install case where the registry is first created by an
 * "Add account" while the app is already running.
 */
/**
 * What the launch-time self-check found (#163): accounts.sh as this app
 * found it, before rewriting it. `differs` means another CodeV build (or a
 * hand edit) had written it, so shells opened before this launch still run
 * that version's functions. Null until a packaged launch has checked.
 */
let accountsShAtLaunch: accountManager.AccountsShCheck | null = null;

const syncAccountsAppPath = () => {
  if (INSTANCE_NAME) {
    // accounts.sh is the real shell's `codev` launcher: a test instance must
    // not point it at the test build.
    console.log('[instance] test instance: not rewriting ~/.config/codev/accounts.sh');
    return;
  }
  try {
    if (
      !app.isPackaged ||
      !require('fs').existsSync(accountManager.REGISTRY_PATH)
    ) {
      return;
    }
    // MAS builds are sandboxed and ELECTRON_RUN_AS_NODE is unsupported there,
    // so the codev() launcher can never run. Clear any appPath left over from
    // a previous direct-download install so it stops being advertised.
    if (isMAS()) {
      // Unconditional regenerate (like the non-MAS branch): even when the
      // registry is already clean, accounts.sh itself may still be stale
      // (e.g. a prior clear succeeded but its regenerate failed).
      accountManager.clearAppPath();
      accountManager.regenerate();
      return;
    }
    // Before writing: did the file say what the registry says? Checked
    // against the registry as it stands, so a moved app (which changes the
    // recorded path below) does not count as another build's file.
    const before = accountManager.readAccountsShCheck();
    // process.execPath = …/CodeV.app/Contents/MacOS/CodeV → bundle root.
    // Record the exec path too — it survives .app renames.
    const bundle = path.resolve(process.execPath, '..', '..', '..');
    accountManager.setAppPath(bundle, process.execPath);
    accountManager.regenerate();
    // Read back what was just written; a mismatch now is a write problem,
    // and the Accounts tab shows the live check either way.
    const after = accountManager.readAccountsShCheck();
    if (accountsShAtLaunch === null) accountsShAtLaunch = before;
    if (before.state !== 'ok') {
      console.log(`[accounts] accounts.sh was ${before.state} before this launch rewrote it`);
    }
    if (after.state !== 'ok') {
      console.error(`[accounts] accounts.sh is ${after.state} right after rewriting it`);
    }
  } catch (e) {
    console.error('[accounts] accounts.sh app-path sync failed:', e);
  }
};
/** The live self-check, or null when there is nothing to check or it fails. */
const accountsShCheckNow = (): accountManager.AccountsShCheck | null => {
  try {
    if (!require('fs').existsSync(accountManager.REGISTRY_PATH)) return null;
    return accountManager.readAccountsShCheck();
  } catch {
    return null;
  }
};

ipcMain.handle('accounts-get', () => {
  try {
    return {
      ok: true,
      accounts: accountManager.listAccounts(),
      shellInstalled: accountManager.isShellHookInstalled(),
      // Every change below is refused in a test instance: say so up front.
      readOnlyInstance: INSTANCE_NAME || undefined,
      // #163: what the shell gets vs what the registry (and so this tab)
      // says, read fresh on every load — another build can rewrite the
      // file while this one runs.
      shellFile: accountsShCheckNow(),
      shellFileAtLaunch: accountsShAtLaunch,
      // Whether this app rewrites the file at launch (packaged, not a test
      // instance), which decides what the warning tells the user to do.
      shellFileManaged: app.isPackaged && !INSTANCE_NAME,
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

ipcMain.handle('accounts-add', (_event, label: string, anchorName?: string) => {
  if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
  try {
    const added = accountManager.addAccount(label, { anchorName });
    invalidateAccountsCache();
    // Return the enriched (listed) shape so it matches CodevAccountInfo
    // (isCurrentDefault etc.), not the raw registry entry. The fallback
    // derives isCurrentDefault too, keeping the IPC contract intact.
    const account = accountManager
      .listAccounts()
      .find((a) => a.label === added.label) || {
      ...added,
      isCurrentDefault:
        accountManager.resolveDefaultLabel(accountManager.readRegistry()) ===
        added.label,
    };
    // First add creates the registry mid-run — record appPath now so the
    // freshly generated accounts.sh already contains the codev() launcher.
    syncAccountsAppPath();
    return { ok: true, account };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

// #163: rewrite accounts.sh from this build on request — the same write
// every account change already makes, for when another build wrote it.
ipcMain.handle('accounts-regenerate', () => {
  if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
  try {
    accountManager.regenerate();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

// --- Codex accounts (docs/codex-accounts-design.md) ---
ipcMain.handle('codex-accounts-get', () => {
  try {
    const reg = accountManager.readRegistry();
    const defaults: Record<string, string> = {};
    for (const a of reg.accounts) if (a.defaultCodex) defaults[a.label] = a.defaultCodex;
    return {
      ok: true,
      codexAccounts: accountManager.listCodexAccounts(),
      defaults,
      orgs: reg.codexOrgs || {},
      enforcedOrgs: reg.codexEnforcedOrgs || [],
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

const codexAccountOp = (op: () => void) => {
  if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
  try {
    op();
    syncAccountsAppPath();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
};

ipcMain.handle('codex-accounts-add', (_event, label: string, home?: string) =>
  codexAccountOp(() => accountManager.addCodexAccount(label, { home })),
);
ipcMain.handle('codex-accounts-remove', (_event, label: string) =>
  codexAccountOp(() => accountManager.removeCodexAccount(label)),
);
ipcMain.handle(
  'codex-accounts-set-default',
  (_event, claudeLabel: string, codexLabel: string | null) =>
    codexAccountOp(() =>
      accountManager.setDefaultCodex(claudeLabel, codexLabel || undefined),
    ),
);
ipcMain.handle(
  'codex-accounts-set-org',
  (_event, org: string, codexLabel: string | null, enforce?: boolean) =>
    codexAccountOp(() =>
      accountManager.setCodexOrg(org, codexLabel || undefined, enforce === true),
    ),
);

ipcMain.handle('accounts-remove', (_event, label: string) => {
  if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
  try {
    accountManager.removeAccount(label);
    invalidateAccountsCache();
    syncAccountsAppPath();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

ipcMain.handle(
  'accounts-rename',
  (_event, oldLabel: string, newLabel: string) => {
    if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
    try {
      accountManager.renameAccount(oldLabel, newLabel);
      invalidateAccountsCache();
      syncAccountsAppPath();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
);

ipcMain.handle('accounts-set-default', (_event, label: string) => {
  if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
  try {
    accountManager.setDefault(label);
    invalidateAccountsCache();
    syncAccountsAppPath();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

ipcMain.handle(
  'accounts-share-memory',
  (_event, label: string, on: boolean) => {
    if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
    try {
      accountManager.setShareMemory(label, on);
      invalidateAccountsCache();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
);

// --- cross-account sharing (Batch 3) — thin wrappers over share-manager ---
ipcMain.handle('accounts-share-status', (_event, label: string) => {
  try {
    return {
      ok: true,
      status: shareManager.shareStatusFor(label),
      // Single source of truth for the UI's sync buttons — keeps the
      // renderer from drifting when the allowlist changes.
      syncableKeys: [...shareManager.SYNCABLE_SETTINGS_KEYS],
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

ipcMain.handle(
  'accounts-share',
  (_event, label: string, item: string, mode: 'link' | 'copy') => {
    if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
    try {
      // A malformed payload must fail, not silently fork a copy.
      if (mode !== 'link' && mode !== 'copy') {
        return { ok: false, error: `Unknown share mode "${String(mode)}"` };
      }
      const r = shareManager.shareFor(
        label,
        item as shareManager.ShareItemKey,
        mode,
      );
      return { ok: true, backedUpTo: r.backedUpTo };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
);

ipcMain.handle(
  'accounts-unshare',
  (
    _event,
    label: string,
    item: string,
    opts: { restoreBackup?: boolean; keepCopy?: boolean },
  ) => {
    if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
    try {
      const r = shareManager.unshareFor(
        label,
        item as shareManager.ShareItemKey,
        opts || {},
      );
      return { ok: true, restoredFrom: r.restoredFrom };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
);

ipcMain.handle(
  'accounts-sync-settings',
  (_event, label: string, keys: string[]) => {
    if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
    try {
      if (!Array.isArray(keys)) {
        return { ok: false, error: 'keys must be an array' };
      }
      const r = shareManager.syncSettingsFor(label, keys);
      return { ok: true, copied: r.copied, missingInSource: r.missingInSource };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
);

ipcMain.handle(
  'accounts-shell-hook',
  (_event, action: 'install' | 'uninstall') => {
    if (INSTANCE_NAME) return refuseInTestInstance('Account changes');
    try {
      // Validate: a malformed payload must fail, not silently uninstall.
      if (action !== 'install' && action !== 'uninstall') {
        return {
          ok: false,
          error: `Unknown shell-hook action "${String(action)}"`,
        };
      }
      if (action === 'install') syncAccountsAppPath();
      const result =
        action === 'install'
          ? accountManager.installShellHook()
          : accountManager.uninstallShellHook();
      return { ok: true, changed: result.changed, path: result.path };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
);

ipcMain.on('hide-app', (event) => {
  hideSwitcherWindow();
});

ipcMain.on('open-external', (_event, url: string) => {
  const { shell } = require('electron');
  shell.openExternal(url);
});

ipcMain.on('close-app-click', async (event) => {
  // Hide windows before quit to prevent white flash from xterm container
  switcherWindow?.hide();
  aiAssistantWindow?.hide();
  app.quit();
});

// Settings window handlers
ipcMain.on('open-settings', (event, settingsType = 'ai_assistant_setting') => {
  createSettingsWindow(settingsType);
});

// Create Settings windows from tray menu
ipcMain.on('open-ai-assistant-settings', () => {
  createSettingsWindow('ai_assistant_setting');
});

ipcMain.on('open-api-key-settings', () => {
  createSettingsWindow('apiKey');
});

ipcMain.on('open-left-click-settings', () => {
  createSettingsWindow('leftClick');
});

ipcMain.on('open-ide-settings', () => {
  createSettingsWindow('idePreference');
});

// Import our Anthropic service
import axios from 'axios';
import anthropicService from './AnthropicService';

// API URL for the local NestJS server
const API_URL = currentServerUrl();
// The preload asks once, synchronously, for window.electronAPI.serverUrl.
ipcMain.on('get-server-url', (event) => {
  event.returnValue = API_URL;
});

// Import the function to update IDE mode and IDE enum
import { IDEMode } from './ide-enum';
import { detectActiveIDEProjects, updateCurrentIDEMode } from './vscode-based-ide-utility';

// Track user settings
let userSettings = {
  leftClickBehavior: 'switcher_window', // Default behavior
  preferredIDE: IDEMode.VSCode, // Default to VSCode
};

// Track the last analyzed code to detect changes
let lastAnalyzedCodeToGetInsight = '';
// Track the last used UI mode to restore it when reopening
let lastUIMode = AIAssistantUIMode.SMART_CHAT;
// Track whether an insight was completed for the current code
let lastInsightCompleted = false;

ipcMain.on('open-folder-selector', async (event) => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    securityScopedBookmarks: true,
    // properties: ['openFile', 'multiSelections'],
  });
  /** https://gist.github.com/ngehlert/74d5a26990811eed59c635e49134d669 */
  const { canceled, filePaths, bookmarks } = result;
  if (canceled || filePaths.length === 0) {
    return;
  }
  if (bookmarks && bookmarks.length) {
    // store the bookmark key
    if (isMAS()) {
      await settings.set('security-scoped-bookmark', bookmarks[0]);
    }
  }

  const folderPath = filePaths[0];

  const window = getSwitcherWindow();
  if (window) {
    window.webContents.send('folder-selected', folderPath);
  }

  // Update terminal CWD if PTY is running (#88)
  if (ptyProcess) {
    const home = require('os').homedir();
    const rest = folderPath.startsWith(home) ? folderPath.slice(home.length) : null;
    // POSIX-safe: single-quote the path, escape embedded single quotes
    const escaped = (rest !== null ? rest : folderPath).replace(/'/g, "'\\''");
    const cdPath = rest !== null ? `~'${escaped}'` : `'${escaped}'`;
    ptyProcess.write(`cd ${cdPath} && clear\n`);
  }
});

ipcMain.on('ide-preference-changed', async (_event, preferredIDE: string) => {
  userSettings.preferredIDE = preferredIDE as IDEMode;
  updateCurrentIDEMode(preferredIDE);
  console.log('IDE preference updated to:', preferredIDE);
  try {
    await fetch(`${API_URL}/ai-assistant-settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferredIDE }),
    });
  } catch (error) {
    if (isDebug) {
      console.error('Failed to save IDE preference:', error);
    }
  }
});

ipcMain.handle('get-ide-preference', () => {
  return userSettings.preferredIDE;
});

ipcMain.handle('get-is-mas', () => {
  return isMAS();
});

// AI Assistant options kept in electron-settings (model, selection capture,
// open near cursor). See ai-assistant-options.ts.
const loadAIOptions = async (): Promise<AIAssistantOptions> => {
  try {
    return normalizeAIOptions({
      model: await settings.get(AI_OPTION_KEYS.model),
      captureSelection: await settings.get(AI_OPTION_KEYS.captureSelection),
      openNearCursor: await settings.get(AI_OPTION_KEYS.openNearCursor),
    });
  } catch {
    return normalizeAIOptions({});
  }
};

const isAccessibilityTrusted = () =>
  process.platform === 'darwin' &&
  systemPreferences.isTrustedAccessibilityClient(false);

ipcMain.handle('get-ai-assistant-options', async () => {
  return {
    options: await loadAIOptions(),
    // The raw stored model: '' means "default", so the form can tell a
    // free-text override from the default.
    storedModel: ((await settings.get(AI_OPTION_KEYS.model)) as string) || '',
    defaultModel: DEFAULT_AI_MODEL,
    modelOptions: AI_MODEL_OPTIONS.map(({ id, label }) => ({ id, label })),
    accessibilityTrusted: isAccessibilityTrusted(),
    isMac: process.platform === 'darwin',
  };
});

ipcMain.handle(
  'set-ai-assistant-options',
  async (
    _event,
    patch: { model?: string; captureSelection?: boolean; openNearCursor?: boolean },
  ) => {
    if (typeof patch?.model === 'string') {
      await settings.set(AI_OPTION_KEYS.model, patch.model.trim());
    }
    if (typeof patch?.captureSelection === 'boolean') {
      await settings.set(AI_OPTION_KEYS.captureSelection, patch.captureSelection);
    }
    if (typeof patch?.openNearCursor === 'boolean') {
      await settings.set(AI_OPTION_KEYS.openNearCursor, patch.openNearCursor);
    }
    return loadAIOptions();
  },
);

// Ask macOS for Accessibility access: shows the system prompt the first
// time, and opens the Accessibility pane so the user can tick CodeV.
ipcMain.handle('request-accessibility-access', () => {
  if (process.platform !== 'darwin') return false;
  const trusted = systemPreferences.isTrustedAccessibilityClient(true);
  if (!trusted) {
    const { shell } = require('electron');
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    );
  }
  return trusted;
});

ipcMain.handle('get-left-click-behavior', () => {
  return userSettings.leftClickBehavior;
});

ipcMain.on('set-left-click-behavior', async (_event, behavior: string) => {
  userSettings.leftClickBehavior = behavior;
  try {
    await fetch(`${API_URL}/ai-assistant-settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leftClickBehavior: behavior }),
    });
  } catch (error) {
    if (isDebug) {
      console.error('Failed to save left-click behavior:', error);
    }
  }
});

ipcMain.handle('check-ide-data-access', async (_event, ideMode: string) => {
  const bookmarkKey = ideMode === 'Cursor'
    ? 'security-scoped-bookmark-ide-data-cursor'
    : 'security-scoped-bookmark-ide-data-vscode';
  const pathKey = ideMode === 'Cursor'
    ? 'ide-data-path-cursor'
    : 'ide-data-path-vscode';
  const bookmark = await settings.get(bookmarkKey);
  const storedPath = await settings.get(pathKey);
  return !!(bookmark || storedPath);
});

ipcMain.on('open-ide-data-selector', async (event, ideMode: string) => {
  const homePath = os.homedir();
  const idePath = ideMode === 'Cursor'
    ? path.join(homePath, 'Library/Application Support/Cursor/User/globalStorage')
    : path.join(homePath, 'Library/Application Support/Code/User/globalStorage');
  const bookmarkKey = ideMode === 'Cursor'
    ? 'security-scoped-bookmark-ide-data-cursor'
    : 'security-scoped-bookmark-ide-data-vscode';
  const pathKey = ideMode === 'Cursor'
    ? 'ide-data-path-cursor'
    : 'ide-data-path-vscode';
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    securityScopedBookmarks: true,
    defaultPath: idePath,
    message: 'Select the globalStorage folder to grant access to IDE recent projects data',
  });
  const { canceled, filePaths, bookmarks } = result;
  if (canceled || filePaths.length === 0) {
    return;
  }
  console.log('IDE data selector result:', { filePaths, hasBookmarks: !!bookmarks?.length, ideMode });
  // Store the bookmark and the actual selected path
  await settings.set(bookmarkKey, bookmarks?.[0] || 'granted');
  await settings.set(pathKey, filePaths[0]);
  // Update the override path for reading SQLite
  updateIDEDataPath(ideMode, filePaths[0]);
  if (isMAS() && bookmarks && bookmarks.length) {
    app.startAccessingSecurityScopedResource(bookmarks[0]);
  }
  // Notify the settings window that access was granted
  event.sender.send('ide-data-folder-selected', filePaths[0]);
});

ipcMain.on('fetch-vscode-based-sqlite', async (event) => {
  const resp = readVSCodeBasedIDEState();
  // console.log('readVSCodeBasedIDEState done: sent it to ui: ', resp);
  const window = getSwitcherWindow();
  if (window) {
    window.webContents.send('vscode-based-sqlite-read', resp);
  }
});
ipcMain.on('delete-vscode-based-sqlite-record', async (event, path: string) => {
  deleteRecentProjectRecord(path);
  const window = getSwitcherWindow();
  if (window) {
    window.webContents.send('vscode-based-sqlite-record-deleted');
  }
});

// Load settings from database with retry mechanism
const loadUserSettings = async () => {
  // Number of retries and delay between retries
  const maxRetries = 3;
  const retryDelay = 1000; // ms

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      // Add timeout to the fetch request to avoid long waits
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);

      const response = await fetch(
        `${API_URL}/ai-assistant-settings`,
        {
          signal: controller.signal,
        },
      );

      clearTimeout(timeoutId);

      if (response.ok) {
        const settings = await response.json();
        if (settings) {
          userSettings.leftClickBehavior =
            settings.leftClickBehavior || 'switcher_window';
          userSettings.preferredIDE = settings.preferredIDE || IDEMode.VSCode;

          // Apply the IDE mode setting
          updateCurrentIDEMode(userSettings.preferredIDE);
        }
        return; // Success, exit the function
      }
    } catch (error) {
      // Only log on final attempt
      if (attempt === maxRetries - 1) {
        if (isDebug) {
          console.error('Failed to load user settings after retries:', error);
        }
      } else {
        // Wait before next retry
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  }

  // If we reached here, all attempts failed
  if (isDebug) {
    console.log('Using default settings after failed load attempts');
  }
};

// Handle Tray icon left-click based on user settings
const trayToggleEvtHandler = async () => {
  if (isDebug) {
    console.log('tray toggle callback');
  }

  // Make sure settings are loaded
  await loadUserSettings();

  // Handle different click behaviors
  if (userSettings.leftClickBehavior === 'ai_assistant') {
    // Open AI Assistant with clipboard content
    const selectedCode = clipboard.readText().trim();

    if (selectedCode && selectedCode.length > 0) {
      // Create or focus AI Assistant window
      const aiAssistantWin = createAIAssistantWindow();

      // Make sure the window is visible
      showAIAssistantWindow();

      // Handle loading state properly
      const processCode = () => {
        // Set UI mode to INSIGHT_CHAT
        aiAssistantWin.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.INSIGHT_CHAT,
          {
            code: selectedCode,
          },
        );

        // Send the code and start analysis
        aiAssistantWin.webContents.send(
          'code-to-generate-insight',
          selectedCode,
        );
        anthropicService.analyzeCodeToGetInsight(selectedCode, aiAssistantWin);
      };

      // If window is still loading, wait for it to load
      if (aiAssistantWin.webContents.isLoadingMainFrame()) {
        aiAssistantWin.webContents.once('did-finish-load', processCode);
      } else {
        // Window already loaded, process immediately
        processCode();
      }
    } else {
      // No code in clipboard, open Smart Chat instead (better UX than opening main window)
      // Create or focus AI Assistant window
      const aiAssistantWin = createAIAssistantWindow();

      // Show window first for better perceived performance
      showAIAssistantWindow();

      // Set UI mode to SMART_CHAT
      if (aiAssistantWin.webContents.isLoadingMainFrame()) {
        aiAssistantWin.webContents.once('did-finish-load', () => {
          aiAssistantWin.webContents.send(
            'set-ui-mode',
            AIAssistantUIMode.SMART_CHAT,
          );
        });
      } else {
        aiAssistantWin.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.SMART_CHAT,
        );
      }
    }
  } else if (userSettings.leftClickBehavior === 'pure_chat') {
    // Open Smart Chat interface

    // Check if AI Assistant window already exists
    if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
      // If window is visible, toggle visibility (hide it)
      if (aiAssistantWindow.isVisible()) {
        aiAssistantWindow.hide();
        return;
      }

      // Show the existing window
      aiAssistantWindow.show();

      // Set UI mode to SMART_CHAT
      if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
        aiAssistantWindow.webContents.once('did-finish-load', () => {
          aiAssistantWindow.webContents.send(
            'set-ui-mode',
            AIAssistantUIMode.SMART_CHAT,
          );
        });
      } else {
        aiAssistantWindow.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.SMART_CHAT,
        );
      }
    } else {
      // Create a new window
      aiAssistantWindow = createAIAssistantWindow();

      // Set UI mode to SMART_CHAT
      if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
        aiAssistantWindow.webContents.once('did-finish-load', () => {
          aiAssistantWindow.webContents.send(
            'set-ui-mode',
            AIAssistantUIMode.SMART_CHAT,
          );
        });
      } else {
        aiAssistantWindow.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.SMART_CHAT,
        );
      }
    }
  } else {
    // Default behavior - toggle main window
    if (BrowserWindow.getAllWindows().length === 0) {
      if (isDebug) {
        console.log('no window, create one');
      }
      switcherWindow = createSwitcherWindow();
      showSwitcherWindow();
    } else {
      const window = getSwitcherWindow();

      if (window && window.isVisible() && !window.isMinimized()) {
        if (window.isFocused()) {
          if (isDebug) {
            console.log('is visible and focused, to hide');
          }
          hideSwitcherWindow();
        } else {
          // Visible but covered by another app — bring to front instead of hiding
          if (isDebug) {
            console.log('is visible but unfocused, bringing to front');
          }
          if (appMode === 'normal') {
            app.focus({ steal: true });
          }
          window.show();
          window.focus();
        }
      } else if (window) {
        if (isDebug) {
          console.log('is not visible, to show');
        }
        showSwitcherWindow();
      } else {
        if (isDebug) {
          console.log('window was destroyed, creating new one');
        }
        switcherWindow = createSwitcherWindow();
        showSwitcherWindow();
      }
    }
  }
};

/**
 * what is the difference between whenReady & .on('ready)???
 */
(async () => {
  if (!gotInstanceLock) return;
  await app.whenReady();

  // Load app mode setting early (before window creation)
  appMode = ((await settings.get('app-mode')) as 'normal' | 'menubar') || 'normal';
  if (appMode === 'normal') {
    app.setActivationPolicy('regular');
  }
  // LSUIElement=true in Info.plist starts as accessory (no dock icon).
  // 'regular' adds dock icon + running dot + App Switcher.

  // Auto-update: check for updates via update.electronjs.org (non-MAS only).
  // Not in a test instance: it would replace the test build with the release.
  if (INSTANCE_NAME) {
    console.log('[instance] test instance: auto-update is off');
  } else if (!isMAS()) {
    try {
      const { updateElectronApp, UpdateSourceType } = require('update-electron-app');
      updateElectronApp({
        updateSource: {
          type: UpdateSourceType.ElectronPublicUpdateService,
          repo: 'grimmerk/codev',
        },
        updateInterval: '1 hour',
        notifyUser: false,
      });

      const sendUpdateStatus = (data: Record<string, string>) => {
        lastUpdateStatus = data;
        switcherWindow?.webContents.send('update-status', data);
      };

      // Forward autoUpdater events to renderer for custom UI
      autoUpdater.on('checking-for-update', () => {
        sendUpdateStatus({ status: 'checking' });
      });
      autoUpdater.on('update-available', () => {
        sendUpdateStatus({ status: 'downloading' });
      });
      autoUpdater.on('update-not-available', () => {
        sendUpdateStatus({ status: 'up-to-date' });
      });
      autoUpdater.on('update-downloaded', (_event: any, releaseNotes: string, releaseName: string) => {
        sendUpdateStatus({ status: 'ready', releaseName });
      });
      autoUpdater.on('error', (err: Error) => {
        if (isDebug) {
          console.error('Auto-update error:', err);
        }
        sendUpdateStatus({ status: 'error', error: err.message });
      });
    } catch (e) {
      if (isDebug) {
        console.error('Auto-update init failed:', e);
      }
    }
  }

  const defaultSwitcherMode = await readDefaultTab();
  switcherWindow = createSwitcherWindow(defaultSwitcherMode);
  if (isDebug) {
    console.log('when ready');
  }

  // One background pass over every session (issue #140), well after the
  // window's own first scan so it never competes with the first paint. With
  // the persisted cache (issue #134) a second launch's pass is stat-only.
  setTimeout(() => {
    runBackgroundEnrichmentScan().catch((err) => {
      console.error('[enrichment] background scan failed:', err);
    });
  }, 20000);

  // Full-text transcript index (native/codev-index): kept fresh in the
  // background at low priority; disabled, with one log line, when the binary
  // is not there (a dev checkout without `cargo build`).
  initTranscriptIndex({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  });
  startTranscriptIndexer(() =>
    getScannableAccounts().map((a) => ({ label: a.label, dir: a.dir })),
  );

  // Transcript archive (Settings → Sessions, off by default): compressed
  // copies of transcripts, so a session outlives Claude Code's cleanup.
  startTranscriptArchiver({
    enabled: (await settings.get('transcript-archive')) === true,
    accounts: () => getScannableAccounts().map((a) => ({ label: a.label, dir: a.dir })),
    // New copies: the next lookup must see them.
    finished: invalidateArchiveIndex,
  });

  // Set callback for CodeV embedded terminal sessions
  setCodevTerminalCallback((_sessionId: string) => {
    showSwitcherWindow();
    // Send after show to ensure window exists and is ready
    setTimeout(() => {
      switcherWindow?.webContents.send('switch-to-terminal');
    }, 50);
  });

  // Set callback for launching new claude session in CodeV terminal
  setLaunchInCodevTerminalCallback((projectPath: string) => {
    showSwitcherWindow();
    setTimeout(() => {
      switcherWindow?.webContents.send('switch-to-terminal');
      setTimeout(async () => {
        const cmd = `cd '${projectPath.replace(/'/g, "'\\''")}' && clear && claude\n`;
        if (!ptyProcess) {
          // PTY not spawned yet — spawn it first, then send command after ready
          await spawnTerminal();
          setTimeout(() => ptyProcess?.write(cmd), 300);
          return;
        }
        // Check if claude is running as child of PTY shell — Ctrl+C to exit first
        const { execSync } = require('child_process');
        try {
          const childPid = execSync(`pgrep -P ${ptyProcess.pid} -x claude 2>/dev/null`, { encoding: 'utf-8' }).trim();
          if (childPid) {
            ptyProcess.write('\x03'); // Ctrl+C once
            setTimeout(() => {
              ptyProcess?.write('\x03'); // Ctrl+C again to ensure exit
              setTimeout(() => ptyProcess?.write(cmd), 800);
            }, 300);
            return;
          }
        } catch {}
        ptyProcess.write(cmd);
      }, 100);
    }, 50);
  });

  // Pre-initialize aiAssistantWindow for faster first open
  // This is done after mainWindow is created, but before showing it
  // so that initial startup isn't slowed down
  setTimeout(() => {
    // Create AI Assistant window but keep it hidden
    aiAssistantWindow = createCodeAIAssistantWindow();
    aiAssistantWindow.hide(); // Ensure it's hidden

    // Preload PURE_CHAT mode for faster response
    if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
      aiAssistantWindow.webContents.once('did-finish-load', () => {
        aiAssistantWindow.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.SMART_CHAT,
        );
      });
    } else {
      aiAssistantWindow.webContents.send(
        'set-ui-mode',
        AIAssistantUIMode.SMART_CHAT,
      );
    }
  }, 1000); // Delay by 1 second to not interfere with main window initialization

  // Initialize session status hooks (install if enabled, start watching)
  initSessionStatusHooks();

  // The notch pill, when turned on in Settings → Sessions (issue #118)
  initNotchPill();

  // Answering permission prompts from the pill (off by default). Off also
  // removes a registration a crashed run left.
  void applyPillPermission();

  // Remote access over Tailscale Serve (off by default; Settings → Remote)
  initRemoteAccess();

  // Auto backups of the running sessions (on by default; Settings → Sessions)
  initSessionAutoBackup();

  // codev multi-account: keep accounts.sh in sync with this app install
  // (real .app location + latest generator template). Self-heals app
  // moves/renames; no-op for single-account users.
  syncAccountsAppPath();

  // Pre-spawn terminal for faster first Terminal tab switch
  setTimeout(() => {
    if (!ptyProcess) {
      spawnTerminal();
    }
  }, 2000);

  // Add window closed event handler to AI Assistant window to recreate it when closed
  // This ensures the next opening will still be fast
  const setupaiAssistantWindowRebuild = () => {
    if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
      // Remove any previous listeners to avoid duplicates
      aiAssistantWindow.removeAllListeners('closed');

      // Add new closed listener
      aiAssistantWindow.on('closed', () => {
        // Store state before closing to decide what to do on reopen
        const previousAnalyzedCode = lastAnalyzedCodeToGetInsight;
        const previousUIMode = lastUIMode;

        // IMPORTANT: Don't reset tracking variables when window is closed
        // This allows us to remember the state when reopening with the same code content
        // We comment out these lines to preserve state across window close/open
        // lastAnalyzedCodeToGetInsight = '';
        // lastInsightCompleted = false;

        // Schedule recreation after a short delay
        setTimeout(() => {
          if (!aiAssistantWindow || aiAssistantWindow.isDestroyed()) {
            aiAssistantWindow = createCodeAIAssistantWindow();
            aiAssistantWindow.hide();
            setupaiAssistantWindowRebuild(); // Setup the listener again for the new window

            // Set PURE_CHAT mode as default for the recreated window
            if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
              aiAssistantWindow.webContents.once('did-finish-load', () => {
                aiAssistantWindow.webContents.send(
                  'set-ui-mode',
                  AIAssistantUIMode.SMART_CHAT,
                );

                // Log window recreation for debugging
                if (isDebug) {
                  console.log(
                    'AI Assistant window recreated after close. Reset to SMART_CHAT mode.',
                  );
                  console.log(
                    `Previous mode: ${previousUIMode}, Previous code hash: ${previousAnalyzedCode.length > 0 ? 'has content' : 'empty'}`,
                  );
                }
              });
            } else {
              aiAssistantWindow.webContents.send(
                'set-ui-mode',
                AIAssistantUIMode.SMART_CHAT,
              );

              // Log window recreation for debugging
              if (isDebug) {
                console.log(
                  'AI Assistant window recreated after close. Reset to SMART_CHAT mode.',
                );
                console.log(
                  `Previous mode: ${previousUIMode}, Previous code hash: ${previousAnalyzedCode.length > 0 ? 'has content' : 'empty'}`,
                );
              }
            }
          }
        }, 500);
      });
    }
  };

  // Call this after the initial window is created
  setTimeout(setupaiAssistantWindowRebuild, 2000);

  DBPathMigrationManager.initPath();
  // console.log({
  //   node: process?.env?.NODE_ENV,
  //   DEBUG_PROD: process.env.DEBUG_PROD,
  //   isUnPackaged: isUnPackaged,
  // });
  const needVer = await DBPathMigrationManager.checkNeedMigration();
  if (needVer) {
    await DBPathMigrationManager.doMigrationToVersion(needVer);
  }
  if (isDebug) {
    console.log(
      'check db done. USE DBPATH:',
      DBPathMigrationManager.databaseFilePath,
    );
  }

  if (isMAS()) {
    const securityBookmark = (await settings.get(
      'security-scoped-bookmark',
    )) as string;
    if (securityBookmark) {
      app.startAccessingSecurityScopedResource(securityBookmark);
    }
    const ideConfigs = [
      { bookmarkKey: 'security-scoped-bookmark-ide-data-vscode', pathKey: 'ide-data-path-vscode', ideMode: 'VSCode' },
      { bookmarkKey: 'security-scoped-bookmark-ide-data-cursor', pathKey: 'ide-data-path-cursor', ideMode: 'Cursor' },
    ];
    for (const { bookmarkKey, pathKey, ideMode } of ideConfigs) {
      const ideBookmark = (await settings.get(bookmarkKey)) as string;
      const idePath = (await settings.get(pathKey)) as string;
      console.log(`IDE [${ideMode}] bookmark:`, ideBookmark ? 'found' : 'not found', 'path:', idePath || 'not set');
      if (ideBookmark && ideBookmark !== 'granted') {
        app.startAccessingSecurityScopedResource(ideBookmark);
      }
      if (idePath) {
        updateIDEDataPath(ideMode, idePath);
      }
    }
  }
  process.env.DATABASE_URL = `file:${DBPathMigrationManager.databaseFilePath}`;
  process.env.PRISMA_QUERY_ENGINE_LIBRARY = DBPathMigrationManager.queryExePath;
  await bootstrap();

  // Load user settings
  await loadUserSettings();

  // Normal mode: show window after bootstrap + settings loaded (server ready for API calls)
  if (appMode === 'normal') {
    showSwitcherWindow();
  }

  let title = '';
  if (!isDebug) {
    title = ``;
  } else {
    // title = `CodeV(cmd+ctrl+r/e)`;
    title = `CodeV`;
    if (DBPathMigrationManager.needUpdate) {
      title = `${title}${'u.'}`;
    }
  }
  // Two tray icons side by side: the test instance's carries its name.
  if (INSTANCE_NAME) title = instanceTitle(title, INSTANCE_NAME).trim();

  tray = new TrayGenerator(switcherWindow, title, trayToggleEvtHandler);
  tray.getAppMode = () => appMode;
  tray.onToggleAppMode = () => {
    const newMode = appMode === 'normal' ? 'menubar' : 'normal';
    // Reuse the same logic as the IPC handler
    require('electron').ipcMain.emit('set-app-mode', {}, newMode);
  };

  // https://www.electronjs.org/docs/latest/tutorial/keyboard-shortcuts#global-shortcuts

  // Default shortcut accelerators. A test instance adds ⌥ to each
  // (⌃⌥⌘R …) so the installed app keeps ⌃⌘R and both sets work.
  // The list itself lives in shortcut-defaults.ts (also read by Settings).
  const DEFAULT_SHORTCUTS: Record<string, string> = instanceShortcuts(
    { ...BASE_SHORTCUTS },
    INSTANCE_NAME,
  );

  // Shortcut callback: Quick Switcher
  const quickSwitcherCallback = async () => {
    if (isDebug) {
      console.log('Command+Control+R triggered - always shows Switcher window');
    }

    // "Default Tab" used to apply only when the window was CREATED, and nothing
    // re-applied it afterwards — so a switcher left on the Term tab came back to
    // Term. Term is not what this shortcut is for; it has its own (Ctrl+Cmd+T).
    // Showing the switcher therefore leaves the Term tab for the default, while
    // Projects and Sessions keep their place, which is the part worth keeping.
    // Sent BEFORE the window is shown or focused in every branch: main-to-renderer
    // messages arrive in send order, so the tab switches before the focus event
    // that follows — which then refreshes Sessions once, so the listener does not.
    const defaultTab = await readDefaultTab();
    const leaveTerminalTab = (w: BrowserWindow | null) =>
      w?.webContents.send('quick-switcher-leave-terminal', defaultTab);

    if (BrowserWindow.getAllWindows().length === 0) {
      if (isDebug) {
        console.log('No window, creating main window');
      }
      switcherWindow = createSwitcherWindow(defaultTab);
      showSwitcherWindow();
    } else {
      const window = getSwitcherWindow();
      
      if (window && window.isVisible() && !window.isMinimized()) {
        if (window.isFocused()) {
          if (isDebug) {
            console.log('Switcher window visible and focused, hiding it');
          }
          hideSwitcherWindow();
        } else {
          // Visible but covered by another app — bring to top instead of hiding
          if (isDebug) {
            console.log('Switcher window visible but unfocused, bringing to front');
          }
          if (appMode === 'normal') {
            app.focus({ steal: true });
          }
          leaveTerminalTab(window);
          window.show();
          window.focus();
        }
      } else if (window) {
        if (isDebug) {
          console.log('Switcher window exists but hidden, showing it');
        }
        leaveTerminalTab(window);
        showSwitcherWindow();
      } else {
        if (isDebug) {
          console.log('Switcher window was destroyed, creating a new one');
        }
        switcherWindow = createSwitcherWindow(defaultTab);
        showSwitcherWindow();
      }
    }
  };

  // Shortcut callback: Smart Chat (Ctrl+Cmd+C)
  const aiChatCallback = () => {
    // Check if AI Assistant window already exists
    if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
      // If window is visible, check its current mode
      if (aiAssistantWindow.isVisible()) {
        // For now, just hide the window if it's visible (simplified toggle behavior)
        aiAssistantWindow.hide();
        return;
      } else {
        // Performance optimization: Show window immediately before setting mode
        // This improves perceived performance as the window appears faster
        aiAssistantWindow.show();

        // Use setTimeout with 0ms to ensure show() completes first
        setTimeout(() => {
          // We need to first load the latest conversation and THEN set UI mode
          // This ensures we have the conversation data before switching modes
          // Otherwise, setting mode will reinitialize messages and lose conversation data

          // First load the conversation
          console.log(
            'Sending load-latest-conversation event to restore previous chat',
          );
          aiAssistantWindow.webContents.send('load-latest-conversation');

          // Add a small delay before setting UI mode to ensure conversation loads first
          setTimeout(() => {
            console.log('Setting UI mode to SMART_CHAT');
            aiAssistantWindow.webContents.send(
              'set-ui-mode',
              AIAssistantUIMode.SMART_CHAT,
              { keepExistingMessages: true }, // Add flag to keep existing messages
            );
          }, 100); // Small delay to ensure conversation loads first
        }, 0);
        return;
      }
    }

    // If we reach here, we need to create a new window
    // Set show:true in createCodeaiAssistantWindow to show window immediately
    aiAssistantWindow = createCodeAIAssistantWindow();

    // Set position immediately to ensure window appears in the right place
    const position = getWindowPosition();
    aiAssistantWindow.setPosition(position.x, position.y, false);

    // Set UI mode after a minimal delay to ensure window is visible first
    if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
      aiAssistantWindow.webContents.once('did-finish-load', () => {
        // First load the conversation
        console.log('New window ready - loading latest conversation first');
        aiAssistantWindow.webContents.send('load-latest-conversation');

        // Add a small delay before setting UI mode
        setTimeout(() => {
          console.log('Setting UI mode to SMART_CHAT in new window');
          aiAssistantWindow.webContents.send(
            'set-ui-mode',
            AIAssistantUIMode.SMART_CHAT,
            { keepExistingMessages: true }, // Flag to keep existing messages
          );
        }, 100);
      });
    } else {
      // First load the conversation
      console.log(
        'New window already loaded - loading latest conversation first',
      );
      aiAssistantWindow.webContents.send('load-latest-conversation');

      // Add a small delay before setting UI mode
      setTimeout(() => {
        console.log('Setting UI mode to SMART_CHAT in new window');
        aiAssistantWindow.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.SMART_CHAT,
          { keepExistingMessages: true }, // Flag to keep existing messages
        );
      }, 100);
    }

    // Focus window to bring it to front
    aiAssistantWindow.focus();
  };

  // Capture the selection for ⌃⌘E (Accessibility, then a simulated ⌘C, then
  // the clipboard as it is). Skipped when a CodeV window has focus: the
  // selection would be our own, and pressing ⌃⌘E there means "toggle".
  let captureInFlight = false;
  const captureForInsight = async (
    options: AIAssistantOptions,
  ): Promise<CaptureOutcome> => {
    const ownWindowFocused = BrowserWindow.getFocusedWindow() !== null;
    try {
      return await captureSelection(createMacCaptureDeps(), {
        enabled:
          options.captureSelection &&
          process.platform === 'darwin' &&
          !ownWindowFocused,
      });
    } catch (error) {
      if (isDebug) console.error('Selection capture failed:', error);
      return {
        text: clipboard.readText().trim(),
        source: 'clipboard',
        permissionMissing: false,
      };
    }
  };

  // One-time hint when capture is on but Accessibility is not granted.
  const maybeSendAccessibilityHint = async (outcome: CaptureOutcome) => {
    if (!outcome.permissionMissing) return;
    if (await settings.get(AI_OPTION_KEYS.captureHintShown)) return;
    await settings.set(AI_OPTION_KEYS.captureHintShown, true);
    const send = () =>
      aiAssistantWindow?.webContents.send('ai-assistant-notice', {
        kind: 'accessibility-hint',
        text:
          'Tip: CodeV can read the text you have selected, so you do not need to press ⌘C first. ' +
          'Allow CodeV under System Settings → Privacy & Security → Accessibility, then press ⌃⌘E again. ' +
          'Until then, ⌃⌘E uses what is on the clipboard.',
      });
    if (aiAssistantWindow?.webContents.isLoadingMainFrame()) {
      aiAssistantWindow.webContents.once('did-finish-load', send);
    } else {
      send();
    }
  };

  // Shortcut callback: AI Insight (Ctrl+Cmd+E)
  const aiInsightCallback = async () => {
    // A second press while a capture is running would snapshot the clipboard
    // mid-copy and restore the wrong contents; ignore it.
    if (captureInFlight) return;
    captureInFlight = true;
    let aiOptions: AIAssistantOptions;
    let captured: CaptureOutcome;
    try {
      aiOptions = await loadAIOptions();
      captured = await captureForInsight(aiOptions);
    } finally {
      captureInFlight = false;
    }
    if (isDebug) {
      console.log(`AI Insight text source: ${captured.source}`);
    }
    // The captured selection (named for its original source, the clipboard)
    const clipboardContent = captured.text;

    // Check if clipboard has content
    if (clipboardContent.length > 0) {
      // Check if code changed from last time
      const codeChanged = clipboardContent !== lastAnalyzedCodeToGetInsight;

      // If window exists and is visible and code hasn't changed, hide it
      if (
        aiAssistantWindow &&
        !aiAssistantWindow.isDestroyed() &&
        aiAssistantWindow.isVisible() &&
        !codeChanged
      ) {
        aiAssistantWindow.hide();
        return;
      }

      // Store the current clipboard content for tracking changes
      lastAnalyzedCodeToGetInsight = clipboardContent;

      // Create window if needed, otherwise use existing one
      if (!aiAssistantWindow || aiAssistantWindow.isDestroyed()) {
        aiAssistantWindow = createCodeAIAssistantWindow();
      }

      const processCode = () => {
        // Show the window if not visible
        if (!aiAssistantWindow.isVisible()) {
          showAIAssistantWindow(aiOptions.openNearCursor);
        }

        // First, try to load existing conversation with matching code content
        // We'll need to add a new IPC event to handle this in the renderer
        if (isDebug) {
          console.log(
            `Trying to find existing conversation for code: ${clipboardContent.substring(0, 50)}...`,
          );
        }

        // Send code to analyze
        aiAssistantWindow.webContents.send(
          'code-to-generate-insight',
          clipboardContent,
        );

        // Set UI mode based on clipboard content and last insight state
        // If we had an insight for this code previously and are reopening, try to restore it
        if (
          clipboardContent === lastAnalyzedCodeToGetInsight &&
          lastInsightCompleted &&
          lastUIMode === AIAssistantUIMode.INSIGHT_CHAT
        ) {
          // Small delay to ensure window is fully loaded
          setTimeout(() => {
            // Important: First try to find matching conversation BEFORE setting UI mode
            // This allows the conversation to be loaded before UI logic runs
            console.log('Trying to find existing conversation for code');

            // Add event listener for one-time response from renderer process
            const findConversationResponseHandler = (event, success) => {
              console.log(
                `Find conversation response: ${success ? 'found' : 'not found'}`,
              );

              // If conversation was not found, proceed with normal insight generation
              if (!success) {
                console.log(
                  'Setting UI mode to INSIGHT_CHAT with restore flag',
                );

                // Set UI mode after we know if conversation exists
                aiAssistantWindow.webContents.send(
                  'set-ui-mode',
                  AIAssistantUIMode.INSIGHT_CHAT,
                  {
                    code: clipboardContent,
                    restoreInsight: true,
                  },
                );

                // Still request insight in case we need to regenerate it
                // The renderer will handle showing the cached insight if available
                anthropicService.analyzeCodeToGetInsight(
                  clipboardContent,
                  aiAssistantWindow,
                  { isRestored: true }, // Flag that this is a restored conversation
                );
              }

              // Remove one-time handler
              ipcMain.removeListener(
                'find-conversation-result',
                findConversationResponseHandler,
              );
            };

            // Register one-time event handler
            ipcMain.once(
              'find-conversation-result',
              findConversationResponseHandler,
            );

            // Send the find request
            aiAssistantWindow.webContents.send(
              'find-conversation-by-code',
              clipboardContent,
            );
          }, 100);
        } else {
          // Otherwise, use INSIGHT_CHAT mode and request a new insight
          setTimeout(() => {
            aiAssistantWindow.webContents.send(
              'set-ui-mode',
              AIAssistantUIMode.INSIGHT_CHAT,
              { code: clipboardContent },
            );

            // First try to load any existing matching conversation
            aiAssistantWindow.webContents.send(
              'find-conversation-by-code',
              clipboardContent,
            );

            // Request explanation (this is a new conversation)
            anthropicService.analyzeCodeToGetInsight(
              clipboardContent,
              aiAssistantWindow,
              { isRestored: false }, // Flag that this is a new conversation (explicit)
            );

            // Reset explanation completed flag
            lastInsightCompleted = false;
          }, 100);
        }
      };

      // Handle window loading state
      if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
        aiAssistantWindow.webContents.once('did-finish-load', processCode);
      } else {
        processCode();
      }
    } else {
      // No content in clipboard - open pure chat interface

      // If window exists and is visible in PURE_CHAT mode, hide it
      // Since we can't directly know if it's in PURE_CHAT mode, we'll just hide it if empty clipboard
      if (
        aiAssistantWindow &&
        !aiAssistantWindow.isDestroyed() &&
        aiAssistantWindow.isVisible()
      ) {
        aiAssistantWindow.hide();
        return;
      }

      // Create or show aiAssistant window
      if (!aiAssistantWindow || aiAssistantWindow.isDestroyed()) {
        aiAssistantWindow = createCodeAIAssistantWindow();
      }

      // Set UI mode to PURE_CHAT
      if (aiAssistantWindow.webContents.isLoadingMainFrame()) {
        aiAssistantWindow.webContents.once('did-finish-load', () => {
          aiAssistantWindow.webContents.send(
            'set-ui-mode',
            AIAssistantUIMode.SMART_CHAT,
          );
        });
      } else {
        aiAssistantWindow.webContents.send(
          'set-ui-mode',
          AIAssistantUIMode.SMART_CHAT,
        );
      }

      // Show the window
      showAIAssistantWindow(aiOptions.openNearCursor);
    }

    void maybeSendAccessibilityHint(captured);

    // End of the new implementation
  };

  // Shortcut callback: Terminal (Ctrl+Cmd+T) — toggle behavior like Quick Switcher
  const terminalCallback = () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      switcherWindow = createSwitcherWindow();
    }
    const window = getSwitcherWindow();
    if (window && window.isVisible() && !window.isMinimized()) {
      if (window.isFocused()) {
        // If already showing Terminal tab, hide; otherwise switch to Terminal
        window.webContents.send('check-terminal-and-hide');
      } else {
        // Visible but covered — bring to front and switch to Terminal tab
        if (appMode === 'normal') {
          app.focus({ steal: true });
        }
        window.show();
        window.focus();
        window.webContents.send('switch-to-terminal');
      }
    } else if (window) {
      window.webContents.send('switch-to-terminal');
      showSwitcherWindow();
    }
  };

  // Shortcut callback: copy the foreground terminal tab's session reference
  // (Ctrl+Cmd+I). Shows no window and takes no focus: the answer is on the
  // clipboard and in a notification. Design: src/foreground-session.ts.
  let copySessionRunning = false;
  const copySessionCallback = async () => {
    if (copySessionRunning) return;
    copySessionRunning = true;
    let notice: Notice;
    try {
      const outcome = await resolveForegroundOutcome({
        codevFocused: () => BrowserWindow.getFocusedWindow() !== null,
        codevOnTermTab: () =>
          !!switcherWindow &&
          BrowserWindow.getFocusedWindow() === switcherWindow &&
          switcherVisibleMode === 'terminal',
        codevShellPid: () => ptyProcess?.pid ?? null,
        ttyOfPid: (pid) => execFileText('ps', ['-o', 'tty=', '-p', String(pid)], 2000),
        frontmostBundleId: async () =>
          (await execFileText('osascript', ['-e', FRONTMOST_APP_SCRIPT], 3000)).trim() || null,
        runScript: (source) => execFileText('osascript', ['-e', source], 5000),
        liveSessions: async () => (await collectLiveSessions()).live,
        titleOf: async (s) => (await getSessionIdentity(s.sessionId, s.cwd || '', s.accountLabel)).title,
        referenceOf: async (s) =>
          (await getSessionIdentity(s.sessionId, s.cwd || '', s.accountLabel)).reference,
        frontmostPid: async () =>
          Number((await execFileText('osascript', ['-l', 'JavaScript', '-e', FRONTMOST_PID_JXA], 3000)).trim()) ||
          null,
        appPidOf: async (pid) => {
          const ran = await sharedProcessListing(5000);
          return ran.error ? null : appAncestorPid(parseProcessTable(ran.stdout), pid);
        },
      });
      if (outcome.kind === 'copied') clipboard.writeText(outcome.reference);
      notice = noticeFor(outcome);
    } catch (error) {
      console.error('[copy-session]', error);
      notice = { title: 'No session copied', body: String((error as Error)?.message || error) };
    } finally {
      copySessionRunning = false;
    }
    if (Notification.isSupported()) {
      new Notification({ title: notice.title, body: notice.body, silent: true }).show();
    }
  };

  // Shortcut callback: the switcher with its command palette open (⌃⌘K).
  // Same show / bring-to-front / hide branches as the Quick Switcher; the
  // renderer opens the palette (and leaves the Term tab for the default tab,
  // since the palette lives in the search box). Pressed again while the
  // window is in front, the renderer hides it if the palette is open, and
  // opens the palette otherwise — so ⌃⌘K ⌃⌘K is a toggle, like ⌃⌘R.
  const commandPaletteCallback = async () => {
    const defaultTab = await readDefaultTab();
    const openPalette = (w: BrowserWindow | null, toggle: boolean) =>
      w?.webContents.send('command-palette-shortcut', { defaultTab, toggle });
    let window = BrowserWindow.getAllWindows().length === 0 ? null : getSwitcherWindow();
    if (!window) {
      switcherWindow = createSwitcherWindow(defaultTab);
      window = switcherWindow;
      // A new page has no listener yet: send once it has loaded.
      window.webContents.once('did-finish-load', () => openPalette(window, false));
      showSwitcherWindow();
      return;
    }
    if (window.isVisible() && !window.isMinimized()) {
      if (window.isFocused()) {
        openPalette(window, true);
        return;
      }
      if (appMode === 'normal') {
        app.focus({ steal: true });
      }
      openPalette(window, false);
      window.show();
      window.focus();
      return;
    }
    openPalette(window, false);
    showSwitcherWindow();
  };

  // Map shortcut keys to their callbacks
  const shortcutCallbacks: Record<string, () => void> = {
    quickSwitcher: quickSwitcherCallback,
    aiInsight: aiInsightCallback,
    aiChat: aiChatCallback,
    terminal: terminalCallback,
    copySession: copySessionCallback,
    commandPalette: commandPaletteCallback,
  };

  // Register all shortcuts from settings (or defaults)
  const registerAllShortcuts = async () => {
    globalShortcut.unregisterAll();
    for (const key of Object.keys(DEFAULT_SHORTCUTS)) {
      const accelerator = ((await settings.get(`shortcut-${key}`)) as string) || DEFAULT_SHORTCUTS[key];
      const callback = shortcutCallbacks[key];
      if (callback) {
        const registered = globalShortcut.register(accelerator, callback);
        if (!registered && isDebug) {
          console.log(`Failed to register shortcut ${accelerator} for ${key}`);
        }
      }
    }
  };

  const getCurrentShortcuts = async (): Promise<ShortcutSettings> => {
    const stored: Record<string, unknown> = {};
    for (const key of SHORTCUT_KEYS) stored[key] = await settings.get(`shortcut-${key}`);
    return withShortcutDefaults(stored, DEFAULT_SHORTCUTS as ShortcutSettings);
  };

  const syncTrayShortcuts = async () => {
    if (tray) tray.updateShortcuts(await getCurrentShortcuts());
  };

  await registerAllShortcuts();
  await syncTrayShortcuts();

  // IPC handler: get all shortcut accelerators
  ipcMain.handle('get-shortcuts', async () => {
    return await getCurrentShortcuts();
  });

  // IPC handler: temporarily unregister a shortcut (while editing)
  ipcMain.handle('pause-shortcut', async (_event, key: string) => {
    if (!DEFAULT_SHORTCUTS[key]) return;
    const acc = ((await settings.get(`shortcut-${key}`)) as string) || DEFAULT_SHORTCUTS[key];
    globalShortcut.unregister(acc);
  });

  // IPC handler: re-register a shortcut (if editing was cancelled)
  ipcMain.handle('resume-shortcut', async (_event, key: string) => {
    if (!DEFAULT_SHORTCUTS[key]) return;
    const acc = ((await settings.get(`shortcut-${key}`)) as string) || DEFAULT_SHORTCUTS[key];
    const callback = shortcutCallbacks[key];
    if (callback) globalShortcut.register(acc, callback);
  });

  // IPC handler: set a single shortcut
  ipcMain.handle('set-shortcut', async (_event, key: string, accelerator: string) => {
    if (!DEFAULT_SHORTCUTS[key]) {
      return { success: false, error: 'Invalid shortcut key' };
    }

    const callback = shortcutCallbacks[key];
    if (!callback) {
      return { success: false, error: 'Invalid shortcut key' };
    }

    // Unregister the old shortcut for this key
    const oldAccelerator = ((await settings.get(`shortcut-${key}`)) as string) || DEFAULT_SHORTCUTS[key];
    globalShortcut.unregister(oldAccelerator);

    // Try to register the new shortcut
    const registered = globalShortcut.register(accelerator, callback);
    if (registered) {
      await settings.set(`shortcut-${key}`, accelerator);
      await syncTrayShortcuts();
      // Notify switcher window to update shortcut display
      switcherWindow?.webContents.send('shortcuts-updated', await getCurrentShortcuts());
      return { success: true };
    } else {
      // Re-register the old shortcut since the new one failed
      globalShortcut.register(oldAccelerator, callback);
      return { success: false, error: 'Shortcut already in use by another application' };
    }
  });

  // IPC handler: reset all shortcuts to defaults
  ipcMain.handle('reset-shortcuts', async () => {
    for (const key of Object.keys(DEFAULT_SHORTCUTS)) {
      await settings.unset(`shortcut-${key}`);
    }
    await registerAllShortcuts();
    await syncTrayShortcuts();
    // Notify switcher window to update shortcut display
    switcherWindow?.webContents.send('shortcuts-updated', DEFAULT_SHORTCUTS);
    return DEFAULT_SHORTCUTS;
  });
})();

// use lsof -i:55688 to check server process (a test instance logs its port)
// ref:
// 1. https://stackoverflow.com/questions/36031465/electron-kill-child-process-exec
// 2. https://stackoverflow.com/questions/42141191/electron-and-node-on-windows-kill-a-spawned-process
// Workaround to close all processes / sub-processes after closing the app
// app.once('window-all-closed', app.quit); ? seems not important
// mainWindow.removeAllListeners('close'); ? seems not important
app.once('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
  }
  // The enrichment cache is written a few seconds after a scan; do not lose
  // the last scan of the run to a quit that lands inside that window.
  flushEnrichmentCache();
  // An interrupted index update loses only its uncommitted batch.
  stopTranscriptIndexer();
  // An archive run stops between files; a half-written copy is a temp file
  // that is never renamed into place.
  stopTranscriptArchiver();
  // Nothing on the tailnet may reach the loopback port once CodeV is not the
  // one listening on it (docs/remote-access-design.md § Threat model).
  shutdownRemoteAccess();
  // The running set as the last poll saw it, before the sessions' terminals
  // may go down with the machine (synchronous: no `ps` here).
  sessionAutoBackup.beforeQuit();
  sessionAutoBackup.stop();
  // Pending permission requests go back to their terminals; the socket file
  // goes, so the hook exits at once while CodeV is not running.
  void permissionServer.stop();
});

ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

// Auto-update IPC handlers
ipcMain.on('check-for-update', () => {
  // A test instance never set up the updater (see the auto-update block).
  if (!isMAS() && !INSTANCE_NAME) {
    try {
      autoUpdater.checkForUpdates();
    } catch (e) {
      if (isDebug) {
        console.error('Manual update check failed:', e);
      }
      switcherWindow?.webContents.send('update-status', {
        status: 'error',
        error: e instanceof Error ? e.message : 'Update check failed',
      });
    }
  }
});

ipcMain.on('install-update', () => {
  autoUpdater.quitAndInstall();
});

ipcMain.handle('get-update-status', () => {
  return lastUpdateStatus;
});

// Which tab the switcher shows ('projects' | 'sessions' | 'terminal'), as the
// renderer reports it: the copy-session shortcut reads the Term tab's own
// shell only when that tab is the one in front.
let switcherVisibleMode: string | null = null;
ipcMain.on('switcher-mode', (_event, mode: unknown) => {
  if (typeof mode === 'string') switcherVisibleMode = mode;
});

// Terminal (node-pty) IPC handlers
let ptyProcess: any = null;
let ptyBuffer: string[] = []; // Buffer output until renderer connects
let ptyRendererReady = false;
// When the pty last printed (0 = not yet since this spawn). "Run in Term
// tab" waits for a printed-then-quiet shell: bytes written while a login
// shell is still starting are lost (measured: the first run after the Term
// tab's first show typed nothing).
let ptyLastOutputAt = 0;

const spawnTerminal = async (options: { cwd?: string; cols?: number; rows?: number } = {}) => {
  if (ptyProcess) {
    ptyProcess.kill();
    ptyProcess = null;
  }
  ptyBuffer = [];
  if (termProgramStatus.reset()) pushTermStatusChange().catch(() => undefined);
  try {
    const pty = require('node-pty');
    let accountShell: string | null = null;
    try {
      accountShell = os.userInfo().shell;
    } catch {}
    // A login shell, as Terminal.app and iTerm2 start: under launchd the app's
    // PATH lacks /usr/local/bin and Homebrew, which only the login files add.
    const spawnPlan = buildTerminalSpawn({ processEnv: process.env, accountShell });
    const homePath = os.homedir();
    let cwd = options.cwd || homePath;
    // Try to read working folder from NestJS server
    if (!options.cwd) {
      try {
        const resp = await fetch(`${API_URL}/user`);
        const json = await resp.json();
        if (json?.workingFolder) cwd = json.workingFolder;
      } catch {}
    }
    ptyProcess = pty.spawn(spawnPlan.file, spawnPlan.args, {
      name: 'xterm-256color',
      cols: options.cols || 80,
      rows: options.rows || 24,
      cwd,
      env: spawnPlan.env,
    });
    ptyLastOutputAt = 0;
    ptyProcess.onData((data: string) => {
      ptyLastOutputAt = Date.now();
      if (ptyRendererReady) {
        switcherWindow?.webContents.send('terminal-data', data);
      } else {
        ptyBuffer.push(data);
      }
    });
    const spawned = ptyProcess;
    ptyProcess.onExit(() => {
      // A kill-and-respawn fires this after the new pty exists: the handle,
      // the exit notice and the program status are the new pty's, so leave
      // them alone. After a plain kill (`terminal-kill` nulls the handle
      // first) this is still the current pty's exit.
      if (ptyProcess !== null && ptyProcess !== spawned) return;
      switcherWindow?.webContents.send('terminal-exit');
      ptyProcess = null;
      if (termProgramStatus.reset()) pushTermStatusChange().catch(() => undefined);
    });
  } catch (e) {
    if (isDebug) {
      console.error('Failed to spawn terminal:', e);
    }
  }
};

ipcMain.on('terminal-spawn', (_event, options: { cwd?: string; cols?: number; rows?: number }) => {
  ptyRendererReady = true;
  spawnTerminal(options);
});

ipcMain.on('terminal-attach', (_event, cols: number, rows: number) => {
  // Renderer is ready — resize to actual dimensions, then flush buffered output
  ptyRendererReady = true;
  if (ptyProcess) {
    ptyProcess.resize(cols, rows);
    // Small delay to let resize take effect, then clear and redraw prompt
    setTimeout(() => {
      // Send buffered data (discard — it was rendered at wrong size)
      ptyBuffer = [];
      // Send Ctrl+L to clear and redraw at correct size
      ptyProcess?.write('\x0c');
    }, 50);
  }
});

ipcMain.on('terminal-input', (_event, data: string) => {
  ptyProcess?.write(data);
});

ipcMain.handle('terminal-get-cwd', async () => {
  if (!ptyProcess) return null;
  try {
    const pid = ptyProcess.pid;
    const { execSync } = require('child_process');
    const cwd = execSync(`lsof -a -p ${pid} -d cwd -Fn 2>/dev/null | grep '^n' | head -1 | cut -c2-`, { encoding: 'utf-8' }).trim();
    return cwd || null;
  } catch {
    return null;
  }
});

ipcMain.on('terminal-resize', (_event, cols: number, rows: number) => {
  ptyProcess?.resize(cols, rows);
});

ipcMain.handle('terminal-is-spawned', () => {
  return ptyProcess !== null;
});

// The command palette's "Run in Term tab": one line, typed at the shell
// prompt only (see term-run.ts for why a running program refuses it).
ipcMain.handle('terminal-run-command', (_event, text: unknown): TermRunResult => {
  let program: unknown = null;
  try {
    program = ptyProcess?.process;
  } catch {
    program = null;
  }
  const plan = planTermRun(text, {
    spawned: ptyProcess !== null,
    program,
    ready: shellSettled(ptyLastOutputAt, Date.now()),
  });
  if (plan.write !== null) ptyProcess?.write(plan.write);
  return plan.result;
});

ipcMain.on('terminal-kill', () => {
  if (ptyProcess) {
    ptyProcess.kill();
    ptyProcess = null;
  }
});

// Login item settings are now controlled by the user via Settings UI toggle
ipcMain.handle('get-login-item-settings', () => {
  return app.getLoginItemSettings();
});

ipcMain.on('set-login-item-settings', (_event, openAtLogin: boolean) => {
  app.setLoginItemSettings({ openAtLogin });
});

// Session status hooks
let statusWatcherCleanup: (() => void) | null = null;

// OSC 7501 (Program Status) from the Term tab: the program's own state for
// the session running there, laid over the hook statuses. Precedence and
// lifetime: src/program-status.ts (mergeTermStatus) and
// src/term-program-status.ts; design: docs/session-status-hooks-design.md.
const termProgramStatus = new TermProgramStatus({
  shellPid: () => ptyProcess?.pid ?? null,
  ttyOfPid: (pid) => execFileText('ps', ['-o', 'tty=', '-p', String(pid)], 2000),
  liveSessions: async () => (await collectLiveSessions()).live,
  readRegistrations: readSessionRegistrations,
  isAlive: pidAlive,
  now: () => Date.now(),
});

const withTermStatus = (hookStatuses: Record<string, any>): Record<string, any> =>
  mergeTermStatus(hookStatuses, termProgramStatus.current());

// Notch pill (issue #118, Settings → Sessions, off by default): a small pill
// at the top of the screen while a running session needs the user. It reads
// the same statuses as the dots; src/notch-pill-window.ts.
const notchPillLiveSessions = async (): Promise<Map<string, PillSession>> => {
  const out = new Map<string, PillSession>();
  const { activeMap, vscodeSessions } = await detectActiveSessions();
  if (activeMap.size === 0) return out;
  const rows = new Map<string, any>();
  for (const s of [...getSessionsByIds(Array.from(activeMap.keys())), ...vscodeSessions]) {
    if (!rows.has(s.sessionId)) rows.set(s.sessionId, s);
  }
  for (const [sessionId, pid] of activeMap) {
    const row = rows.get(sessionId);
    const project: string = row?.project ?? '';
    out.set(sessionId, {
      sessionId,
      project,
      pid,
      accountLabel: row?.accountLabel,
      titleCandidates: () => [
        sessionTitleOf(sessionId, project, row?.accountLabel),
        row?.firstUserMessage,
        row?.projectName,
      ],
    });
  }
  return out;
};

const notchPill = new NotchPill({
  url: NOTCH_PILL_WINDOW_WEBPACK_ENTRY,
  preload: SWITCHER_WINDOW_PRELOAD_WEBPACK_ENTRY,
  title: instanceTitle('CodeV Notch Pill', INSTANCE_NAME),
  liveSessions: notchPillLiveSessions,
  // The Sessions tab's own switch path, for a running session.
  open: (s, title) =>
    void handleOpenClaudeSession(s.sessionId, s.project, true, s.pid, title, s.accountLabel),
  decide: (id, sessionId, nonce, behavior) => {
    const result = permissionBroker.decide(id, sessionId, nonce, behavior);
    console.log(`[permission] ${behavior} from the pill: ${result}`);
  },
});

// Answer permission prompts from the pill (T2; Settings → Sessions, off by
// default, needs the pill). A PermissionRequest hook hands each prompt to
// this socket and waits; the pill shows it with Allow / Deny. No answer
// within 110 s, an answer in the terminal, or the feature off: the hook
// prints nothing and the terminal prompt decides. Nothing is ever approved
// without a click. docs/pill-permission-approval-design.md.
const permissionBroker = new PermissionBroker({
  now: () => Date.now(),
  randomHex: () => randomBytes(16).toString('hex'),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  onChange: (pending) => void notchPill.setRequests(pending),
  onEnd: (r, reason) =>
    console.log(
      `[permission] ${r.request.sessionId.slice(0, 8)} ${r.request.toolName}: back to the terminal (${reason})`,
    ),
});

const permissionServer = new PermissionServer({
  socketPath: permissionSocketPath(INSTANCE_NAME),
  broker: permissionBroker,
  log: (m) => console.error(m),
});

const pillPermissionWanted = async (): Promise<boolean> =>
  (await settings.get('pill-permission')) === true && (await settings.get('notch-pill')) === true;

/**
 * Bring the socket and the hook registration in line with the settings: both
 * on only while "Answer permission prompts" and the pill are on. A test
 * instance listens on its own socket and never writes settings.json.
 */
let pillPermissionQueue: Promise<unknown> = Promise.resolve();
const applyPillPermission = (): Promise<{ ok: boolean; error?: string }> => {
  // One apply at a time (start-up, the two toggles); each reads the settings
  // when its turn comes, so the last one leaves the state the settings say.
  const run = pillPermissionQueue.then(applyPillPermissionNow, applyPillPermissionNow);
  pillPermissionQueue = run.catch(() => {});
  return run;
};

/** Why the last apply failed ('' when it worked): shown under the toggle. */
let pillPermissionError = '';

const applyPillPermissionNow = async (): Promise<{ ok: boolean; error?: string }> => {
  const r = await applyPillPermissionOnce();
  pillPermissionError = r.ok ? '' : r.error || 'failed';
  return r;
};

const applyPillPermissionOnce = async (): Promise<{ ok: boolean; error?: string }> => {
  const want = await pillPermissionWanted();
  try {
    if (want) {
      await permissionServer.start();
      if (INSTANCE_NAME) {
        console.log(
          `[instance] test instance: not registering the permission hook; socket ${permissionSocketPath(INSTANCE_NAME)}`,
        );
      } else {
        installPermissionHook();
      }
    } else {
      await permissionServer.stop();
      if (!INSTANCE_NAME) removePermissionHook();
    }
    return { ok: true };
  } catch (err) {
    console.error('[permission] could not apply the setting:', err);
    if (want) {
      // Half on is off: no socket means the hook exits at once.
      await permissionServer.stop().catch(() => {});
    }
    return { ok: false, error: (err as Error)?.message || String(err) };
  }
};

ipcMain.handle('get-pill-permission-enabled', async () => (await settings.get('pill-permission')) === true);
// The last apply's error, so Settings opened later still says the feature is
// not working (a settings.json that could not be written at start-up).
ipcMain.handle('get-pill-permission-error', () => pillPermissionError);

ipcMain.handle('set-pill-permission-enabled', async (_event, enabled: unknown) => {
  await settings.set('pill-permission', enabled === true);
  return applyPillPermission();
});

ipcMain.on('notch-pill-decide', (_event, msg: any) =>
  notchPill.decide(msg?.id, msg?.sessionId, msg?.nonce, msg?.behavior),
);
ipcMain.on('notch-pill-open-request', (_event, sessionId: unknown) =>
  void notchPill.openRequest(sessionId),
);

/** The statuses the dots are drawn from: to the Sessions tab and the pill. */
const publishStatuses = (statuses: Record<string, any>) => {
  switcherWindow?.webContents.send('session-statuses-updated', statuses);
  notchPill.update(statuses);
  // A session that moved past its prompt was answered in the terminal.
  permissionBroker.onStatuses(statuses);
};

const readStatusesObject = (): Record<string, any> => {
  const obj: Record<string, any> = {};
  readAllStatuses().forEach((v, k) => { obj[k] = v; });
  return obj;
};

const initNotchPill = async () => {
  try {
    if ((await settings.get('notch-pill')) !== true) return; // default: off
    notchPill.setEnabled(true);
    if ((await settings.get('session-status-hooks')) !== false) {
      notchPill.update(withTermStatus(readStatusesObject()));
    }
  } catch (err) {
    console.error('[notch-pill] init failed:', err);
  }
};

ipcMain.handle('get-notch-pill-enabled', async () => (await settings.get('notch-pill')) === true);

ipcMain.on('set-notch-pill-enabled', async (_event, enabled: unknown) => {
  const on = enabled === true;
  await settings.set('notch-pill', on);
  notchPill.setEnabled(on);
  if (on && (await settings.get('session-status-hooks')) !== false) {
    notchPill.update(withTermStatus(readStatusesObject()));
  }
  // Answering from the pill needs the pill.
  await applyPillPermission();
});

ipcMain.on('notch-pill-open', (_event, sessionId: unknown) => notchPill.open(sessionId));
ipcMain.on('notch-pill-interactive', (_event, on: unknown) => notchPill.setInteractive(on));

/**
 * Push the statuses after a Term-tab report. With Session Status off there
 * are no dots at all, the program-reported one included.
 */
const pushTermStatusChange = async () => {
  if ((await settings.get('session-status-hooks')) === false) return;
  publishStatuses(withTermStatus(readStatusesObject()));
};

ipcMain.on('terminal-program-status', (_event, payload: unknown) => {
  if (typeof payload !== 'string') return;
  termProgramStatus
    .report(payload)
    .then((changed) => (changed ? pushTermStatusChange() : undefined))
    .catch((err) => console.error('[program-status]', err));
});

/**
 * The hook script and its registration in every account's settings.json are
 * shared with the installed app; a test instance only reads the status files
 * they produce. Never throws: an account that could not be written must not
 * stop the callers from starting the status watcher for the others.
 */
const installStatusHooks = () => {
  if (INSTANCE_NAME) {
    console.log(
      '[instance] test instance: not writing ~/.claude/codev-status-hook*.sh or their settings.json registration',
    );
    return;
  }
  try {
    installHooks();
  } catch (err) {
    console.error('[session-status] installing the hook failed:', err);
  }
};

const initSessionStatusHooks = async () => {
  try {
    const enabled = (await settings.get('session-status-hooks')) !== false; // default: true
    if (enabled) {
      installStatusHooks();
      // Start watching for status changes
      if (!statusWatcherCleanup) {
        statusWatcherCleanup = watchStatusDir((statuses) => {
          const obj: Record<string, any> = {};
          statuses.forEach((v, k) => { obj[k] = v; });
          publishStatuses(withTermStatus(obj));
        });
      }
    }
  } catch (e) {
    if (isDebug) console.error('Failed to init session status hooks:', e);
  }
};

// Transcript archive (Settings → Sessions). Off by default.
ipcMain.handle('get-transcript-archive-status', () => transcriptArchiveStatus());

// "Archive transcripts now" (command palette): start a run in the background
// (a no-op while one is going or the setting is off) and answer at once.
ipcMain.handle('run-transcript-archive-now', () => {
  void runTranscriptArchiveNow();
  return transcriptArchiveStatus();
});

ipcMain.handle('set-transcript-archive-enabled', async (_event, on: unknown) => {
  const enabled = on === true;
  await settings.set('transcript-archive', enabled);
  setTranscriptArchiveEnabled(enabled);
  return transcriptArchiveStatus();
});

// Settings → Sessions: is the status hook in place (#93)? Read-only; the
// Reinstall button goes through the start-up installer and nothing else, and
// a test instance refuses it (the hook is the installed app's).
const statusHooksEnabled = async () => (await settings.get('session-status-hooks')) !== false;
ipcMain.handle('get-status-hook-health', async () => ({
  health: checkHookHealth(),
  enabled: await statusHooksEnabled(),
  testInstance: !!INSTANCE_NAME,
}));

ipcMain.handle('reinstall-status-hooks', async () => {
  const result = await reinstallHooks({
    testInstance: !!INSTANCE_NAME,
    enabled: statusHooksEnabled,
    install: installHooks,
  });
  if (result.ok) console.log('[status-hooks] reinstalled from Settings');
  return { ...result, enabled: await statusHooksEnabled(), testInstance: !!INSTANCE_NAME };
});

ipcMain.handle('get-session-status-hooks-enabled', async () => {
  return (await settings.get('session-status-hooks')) !== false;
});

ipcMain.on('set-session-status-hooks-enabled', async (_event, enabled: boolean) => {
  await settings.set('session-status-hooks', enabled);
  if (enabled) {
    installStatusHooks();
    if (!statusWatcherCleanup) {
      statusWatcherCleanup = watchStatusDir((statuses) => {
        const obj: Record<string, any> = {};
        statuses.forEach((v, k) => { obj[k] = v; });
        publishStatuses(withTermStatus(obj));
      });
    }
    // The watcher speaks only on the next change; the pill needs the current
    // state now (the Sessions tab asks for it itself).
    notchPill.update(withTermStatus(readStatusesObject()));
  } else {
    if (INSTANCE_NAME) {
      console.log('[instance] test instance: not removing the Claude Code status hook');
    } else {
      removeHooks();
    }
    if (statusWatcherCleanup) {
      statusWatcherCleanup();
      statusWatcherCleanup = null;
    }
    // Clear renderer dots immediately
    switcherWindow?.webContents.send('session-statuses-updated', {});
    notchPill.clear();
  }
});

ipcMain.handle('get-session-statuses', async () => {
  // Return empty when hooks disabled — all dots revert to purple
  const enabled = (await settings.get('session-status-hooks')) !== false;
  if (!enabled) return {};

  const fileStatuses = readAllStatuses();
  const obj: Record<string, any> = {};
  fileStatuses.forEach((v, k) => { obj[k] = v; });

  // Scan active sessions that don't have status files yet + cleanup stale ones
  try {
    const { activeMap, vscodeSessions } = await detectActiveSessions();
    if (isDebug) {
      console.log('[session-status] activeMap keys:', Array.from(activeMap.keys()));
      console.log('[session-status] status files:', Object.keys(obj));
    }
    // The status dir belongs to the installed app's hook; a test instance
    // neither deletes from it nor writes to it (scanned statuses stay in memory).
    if (!INSTANCE_NAME) cleanupStaleStatuses(new Set(activeMap.keys()));
    const allSessions = readClaudeSessions(500); // hoisted out of loop
    // Merge VS Code sessions for status scanning
    const allKnown = [...allSessions, ...vscodeSessions];
    const sessionsWithoutStatus = Array.from(activeMap.entries())
      .filter(([sessionId]) => !obj[sessionId])
      .map(([sessionId]) => {
        const session = allKnown.find((s: any) => s.sessionId === sessionId);
        if (!session && isDebug) {
          console.log(`[session-status] active session ${sessionId} not found in allKnown (${allKnown.length} sessions)`);
        }
        return session
          ? {
              sessionId,
              project: session.project,
              accountDir: session.accountDir,
            }
          : null;
      })
      .filter(Boolean) as {
      sessionId: string;
      project: string;
      accountDir?: string;
    }[];

    if (sessionsWithoutStatus.length > 0) {
      if (isDebug) {
        console.log('[session-status] scanning', sessionsWithoutStatus.length, 'sessions without status:', sessionsWithoutStatus.map(s => s.sessionId));
      }
      const scanned = await scanInitialStatuses(sessionsWithoutStatus);
      if (isDebug) {
        console.log('[session-status] scan results:', Array.from(scanned.entries()));
      }
      // Persist scanned statuses to files so fs.watch treats all statuses
      // uniformly; one a hook wrote during the scan wins, on disk and here.
      settleScannedStatuses(scanned, !INSTANCE_NAME).forEach((v, k) => { obj[k] = v; });
    }
  } catch (err) {
    console.error('[session-status] Error during status scan:', err);
  }

  const merged = withTermStatus(obj);
  // The pill sees what the dots see, the JSONL scan's statuses included.
  notchPill.update(merged);
  // Not fed to permissionBroker: a scanned status is stamped with the scan
  // time, not with when the session moved, so it could end a live request.
  return merged;
});

ipcMain.handle('get-app-mode', async () => {
  return appMode;
});

ipcMain.handle('get-banner-seen', async () => {
  return await settings.get('normal-mode-banner-seen');
});

ipcMain.on('set-banner-seen', async () => {
  await settings.set('normal-mode-banner-seen', true);
});

ipcMain.on('set-app-mode', async (_event, mode: string) => {
  const newMode = mode === 'menubar' ? 'menubar' : 'normal';
  await settings.set('app-mode', newMode);
  appMode = newMode;
  if (newMode === 'menubar') {
    app.setActivationPolicy('accessory');
    // accessory mode hides all windows — re-show after a short delay, through
    // the one path that enforces the menu-bar geometry (default size,
    // centred, not resizable) on a window that may have been resized.
    if (getSwitcherWindow()) {
      setTimeout(() => showSwitcherWindow(), 100);
    }
  } else {
    app.setActivationPolicy('regular');
    // Entering normal mode with a live window: resizable, and the remembered
    // bounds restored once, as creation in this mode would have done.
    const win = getSwitcherWindow();
    if (win) {
      win.setResizable(true);
      startBoundsRestore(win);
    }
  }
  // Notify renderer to update drag region
  const window = getSwitcherWindow();
  if (window) {
    window.webContents.send('app-mode-changed', newMode);
  }
});

// Normal app mode: the default size, centred, and the remembered bounds
// forgotten — macOS has no "reset" convention (zoom restores the previous
// user size), so the header offers one (#148).
ipcMain.handle('reset-switcher-window-bounds', async () => {
  const window = getSwitcherWindow();
  if (!window) return;
  // A save still pending from before the reset holds the pre-reset
  // rectangle and would write it after the unset below: drop it. The
  // setBounds that follows fires resize/move of its own, whose save sees
  // the default geometry and unsets rather than saves (saveSwitcherBounds).
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  const position = getWindowPosition();
  window.setBounds(
    { x: position.x, y: position.y, width: WIN_WIDTH, height: WIN_HEIGHT },
    false,
  );
  try {
    await settings.unset(SWITCHER_BOUNDS_KEY);
  } catch {
    // Nothing to forget, or unwritable settings: the window is reset either way.
  }
});

ipcMain.handle('get-session-terminal-app', async () => {
  return (await settings.get('session-terminal-app')) || 'iterm2';
});

ipcMain.on('set-session-terminal-app', async (_event, app: string) => {
  await settings.set('session-terminal-app', app);
});

ipcMain.handle('get-session-terminal-mode', async () => {
  return (await settings.get('session-terminal-mode')) || 'tab';
});

ipcMain.on('set-session-terminal-mode', async (_event, mode: string) => {
  await settings.set('session-terminal-mode', mode);
});

// Session Preview: two settings (user prompt, last assistant reply). The old
// single key is read as a fallback and never deleted — see session-preview.ts.
ipcMain.handle('get-session-preview', async () => {
  return resolveSessionPreview({
    userPrompt: await settings.get(SETTINGS_KEY_USER_PROMPT),
    assistantReply: await settings.get(SETTINGS_KEY_ASSISTANT_REPLY),
    legacyMode: await settings.get(SETTINGS_KEY_LEGACY_MODE),
  });
});

ipcMain.on('set-session-preview-user-prompt', async (_event, value: unknown) => {
  const userPrompt = asUserPrompt(value);
  if (!userPrompt) return;
  await settings.set(SETTINGS_KEY_USER_PROMPT, userPrompt);
  // Mirror what the old key can express, for a downgraded build.
  const legacy = legacyModeFor(userPrompt);
  if (legacy) await settings.set(SETTINGS_KEY_LEGACY_MODE, legacy);
});

ipcMain.on('set-session-preview-assistant-reply', async (_event, value: unknown) => {
  if (typeof value !== 'boolean') return;
  await settings.set(SETTINGS_KEY_ASSISTANT_REPLY, value);
});

ipcMain.handle('get-default-switcher-mode', async () => {
  return readDefaultTab();
});

ipcMain.on('set-default-switcher-mode', async (_event, mode: string) => {
  await settings.set('default-switcher-mode', mode);
});

// Claude Code session handlers
ipcMain.handle('get-claude-sessions', (_event, limit?: number) => {
  return readClaudeSessions(limit);
});

ipcMain.handle('search-claude-sessions', (_event, query: string) => {
  return searchClaudeSessions(query);
});

// `text:` queries: the full-text index proposes and orders the sessions, the
// rest of the query filters them (claude-session-utility.ts).
ipcMain.handle('search-transcripts', (_event, query: string) => {
  if (typeof query !== 'string') {
    return { ok: false, reason: 'error', message: 'bad query' };
  }
  return searchTranscriptSessions(query, searchTranscriptIndex);
});

ipcMain.handle('get-transcript-index-status', () => transcriptIndexStatus());

ipcMain.handle('get-sessions-by-ids', (_event, ids: string[]) => {
  if (!Array.isArray(ids)) return [];
  return getSessionsByIds(
    ids.filter((x: unknown): x is string => typeof x === 'string'),
  );
});

// A user-level store watched on disk and pushed to the renderer. One factory
// for the marks store and the saved-lists store: the recreate-with-backoff
// logic must behave identically for both, and two hand-written copies of it
// would not stay identical.
const makeStoreWatcher = <T>(
  tag: string,
  channel: string,
  watch: (onChange: (value: T) => void, onError: (err: Error) => void) => () => void,
): (() => void) => {
  let cleanup: (() => void) | null = null;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const ensure = () => {
    if (cleanup) return;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    cleanup = watch(
      (value) => {
        retries = 0;
        if (switcherWindow && !switcherWindow.isDestroyed()) {
          switcherWindow.webContents.send(channel, value);
        }
      },
      (err) => {
        // Watcher died (dir removed, OS watcher limits) — recreate with a
        // bounded backoff instead of silently staying deaf until restart.
        cleanup = null;
        if (retries < 5) {
          retries += 1;
          console.error(
            `[${tag}] watcher died (${err?.message || err}); retry ${retries}/5 in 2s`,
          );
          retryTimer = setTimeout(ensure, 2000);
        } else {
          console.error(
            `[${tag}] watcher died and retries exhausted — pushes disabled until restart`,
          );
        }
      },
    );
  };
  return ensure;
};

// Session pin/hide marks (session-finding Batch 1 PR-2)
const ensureMarksWatcher = makeStoreWatcher(
  'session-marks',
  'session-marks-updated',
  watchSessionMarks,
);
// Saved session lists (issue #145), with the auto backups merged in: the
// renderer holds one array, so every push carries both stores. Auto backups
// are best-effort — an unreadable auto store shows none of them, and never
// blocks the person's own lists.
const autoListsForUi = (): AutoLists => {
  const read = readAutoListsResult();
  return read.known ? read.value : emptyAutoLists();
};
const listsForUi = (manual: SessionLists): SessionLists => combineLists(manual, autoListsForUi());
const ensureListsWatcher = makeStoreWatcher(
  'session-lists',
  'session-lists-updated',
  (onChange: (value: SessionLists) => void, onError: (err: Error) => void) =>
    watchSessionLists((manual) => onChange(listsForUi(manual)), onError),
);
// The auto store's own watcher pushes on the same channel — only when the
// manual store reads as authoritative, since a push replaces everything the
// renderer shows.
const ensureAutoListsWatcher = makeStoreWatcher(
  'session-auto-lists',
  'session-lists-updated',
  (onChange: (value: SessionLists) => void, onError: (err: Error) => void) =>
    watchAutoLists((auto) => {
      const manual = readSessionListsResult();
      if (manual.known) onChange(combineLists(manual.value, auto));
    }, onError),
);

ipcMain.handle('get-session-marks', () => {
  ensureMarksWatcher();
  // `known` travels with the marks: an unreadable store yields empty marks
  // that must not be mistaken for "this user has no pins" (see MarksRead).
  const read = readSessionMarksResult();
  return { ...read.marks, known: read.known };
});

ipcMain.handle('pin-session', (_event, sessionId: string, info: { cwd?: string; accountLabel?: string; group?: string }) => {
  if (!sessionId || typeof sessionId !== 'string') {
    return { ok: false, error: 'invalid sessionId' };
  }
  const res = mutateSessionMarks((prev) => {
    const pinned = withPin(prev, sessionId, {
      pinnedAt: new Date().toISOString(),
      cwd: typeof info?.cwd === 'string' ? info.cwd : '',
      accountLabel:
        typeof info?.accountLabel === 'string'
          ? info.accountLabel
          : undefined,
    });
    // Pin straight into a group (⌘G on an unpinned row): one write, so a
    // refusal cannot leave the session pinned but ungrouped.
    return info?.group === undefined
      ? pinned
      : withPinGroup(pinned, [sessionId], info.group);
  });
  if (!res.known) {
    // The store exists but could not be read. Writing now would overwrite it
    // with an empty set plus this one change, erasing every other mark.
    console.warn('[session-marks] pin refused: store unreadable', sessionId);
    return { ok: false, error: 'marks store unreadable' };
  }
  const marks = res.marks;
  // Audit trail for the lost-pin reports (visible in Console.app / stdout)
  console.log('[session-marks] pin', sessionId, 'pins:', Object.keys(marks.pins).length);
  return { ok: true, marks };
});

ipcMain.handle('unpin-session', (_event, sessionId: string) => {
  if (!sessionId || typeof sessionId !== 'string') {
    return { ok: false, error: 'invalid sessionId' };
  }
  const res = mutateSessionMarks((prev) => withoutPin(prev, sessionId));
  if (!res.known) {
    // The store exists but could not be read. Writing now would overwrite it
    // with an empty set plus this one change, erasing every other mark.
    console.warn('[session-marks] unpin refused: store unreadable', sessionId);
    return { ok: false, error: 'marks store unreadable' };
  }
  const marks = res.marks;
  console.log('[session-marks] unpin', sessionId, 'pins:', Object.keys(marks.pins).length);
  return { ok: true, marks };
});

// "Unpin all": the renderer sends the ids it showed when the user confirmed,
// and gets back the removed records, which it holds for the undo.
ipcMain.handle('unpin-sessions', (_event, sessionIds: unknown) => {
  if (
    !Array.isArray(sessionIds) ||
    !sessionIds.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    return { ok: false, error: 'invalid sessionIds' };
  }
  const res = unpinManySessionMarks(sessionIds as string[]);
  if (!res.known) {
    console.warn('[session-marks] unpin-all refused: store unreadable', sessionIds.length);
    return { ok: false, error: 'marks store unreadable' };
  }
  console.log(
    '[session-marks] unpin-all',
    Object.keys(res.removed).length,
    'of',
    sessionIds.length,
    'pins left:',
    Object.keys(res.marks.pins).length,
  );
  return { ok: true, marks: res.marks, removed: res.removed };
});

ipcMain.handle('restore-pins', (_event, removed: unknown) => {
  const res = restoreSessionPins(removed);
  if (!res.known) {
    console.warn('[session-marks] restore-pins refused: store unreadable');
    return { ok: false, error: 'marks store unreadable' };
  }
  console.log('[session-marks] restore-pins', 'pins:', Object.keys(res.marks.pins).length);
  return { ok: true, marks: res.marks };
});

// Pin groups (item 18). A group is the name each pin carries; these three
// rewrite that name and never add or remove a pin.
const groupResult = (what: string, res: { marks: { pins: Record<string, unknown> }; known: boolean }) => {
  if (!res.known) {
    console.warn(`[session-marks] ${what} refused: store unreadable`);
    return { ok: false, error: 'marks store unreadable' };
  }
  console.log('[session-marks]', what, 'pins:', Object.keys(res.marks.pins).length);
  return { ok: true, marks: res.marks };
};

ipcMain.handle('set-pin-group', (_event, sessionIds: unknown, group: unknown) => {
  if (
    !Array.isArray(sessionIds) ||
    !sessionIds.every((id) => typeof id === 'string' && id.length > 0) ||
    (group !== null && typeof group !== 'string')
  ) {
    return { ok: false, error: 'invalid arguments' };
  }
  return groupResult(
    'set-pin-group',
    mutateSessionMarks((prev) => withPinGroup(prev, sessionIds as string[], group)),
  );
});

ipcMain.handle('rename-pin-group', (_event, from: unknown, to: unknown) => {
  if (typeof from !== 'string' || typeof to !== 'string') {
    return { ok: false, error: 'invalid arguments' };
  }
  return groupResult(
    'rename-pin-group',
    mutateSessionMarks((prev) => withRenamedGroup(prev, from, to)),
  );
});

ipcMain.handle('delete-pin-group', (_event, group: unknown) => {
  if (typeof group !== 'string') return { ok: false, error: 'invalid arguments' };
  return groupResult(
    'delete-pin-group',
    mutateSessionMarks((prev) => withoutGroup(prev, group)),
  );
});

ipcMain.handle('hide-session', (_event, sessionId: string) => {
  if (!sessionId || typeof sessionId !== 'string') {
    return { ok: false, error: 'invalid sessionId' };
  }
  const res = mutateSessionMarks((prev) => withHidden(prev, sessionId));
  if (!res.known) {
    // The store exists but could not be read. Writing now would overwrite it
    // with an empty set plus this one change, erasing every other mark.
    console.warn('[session-marks] hide refused: store unreadable', sessionId);
    return { ok: false, error: 'marks store unreadable' };
  }
  const marks = res.marks;
  console.log('[session-marks] hide', sessionId, 'pins:', Object.keys(marks.pins).length, 'hidden:', marks.hidden.length);
  return { ok: true, marks };
});

ipcMain.handle('unhide-session', (_event, sessionId: string) => {
  if (!sessionId || typeof sessionId !== 'string') {
    return { ok: false, error: 'invalid sessionId' };
  }
  const res = mutateSessionMarks((prev) => withoutHidden(prev, sessionId));
  if (!res.known) {
    // The store exists but could not be read. Writing now would overwrite it
    // with an empty set plus this one change, erasing every other mark.
    console.warn('[session-marks] unhide refused: store unreadable', sessionId);
    return { ok: false, error: 'marks store unreadable' };
  }
  const marks = res.marks;
  console.log('[session-marks] unhide', sessionId, 'hidden:', marks.hidden.length);
  return { ok: true, marks };
});

// --- Saved session lists (issue #145) ---

ipcMain.handle('get-session-lists', () => {
  ensureListsWatcher();
  ensureAutoListsWatcher();
  const read = readSessionListsResult();
  // An unknown read travels with what the file holds, so the UI can say why
  // the list is empty — and that the data is still there — instead of
  // showing nothing.
  return {
    ...(read.known ? listsForUi(read.value) : read.value),
    known: read.known,
    inspection: read.known ? undefined : inspectSessionLists(),
  };
});

ipcMain.handle('save-session-list', (_event, name: unknown, members: unknown) => {
  // One coercion definition: build the record, then run it through the
  // store's own normalizer, so what gets written is exactly what a later
  // read will accept as authoritative.
  const list = normalizeList({
    id: randomUUID(),
    name,
    createdAt: new Date().toISOString(),
    members: Array.isArray(members) ? members : [],
  });
  if (!list || list.members.length === 0) {
    return { ok: false, error: 'nothing to save' };
  }
  const res = mutateSessionLists((prev) => withList(prev, list));
  if (!res.known) {
    // Same guard as the marks store: writing over an unreadable file would
    // replace every other saved list with this one.
    console.warn('[session-lists] save refused: store unreadable', list.name);
    return { ok: false, error: 'lists store unreadable' };
  }
  console.log('[session-lists] save', list.id, JSON.stringify(list.name), 'members:', list.members.length);
  return { ok: true, lists: listsForUi(res.value), list };
});

/** Is this id an auto backup (in the auto store, not a kept manual list)? */
const isAutoListId = (id: string): boolean => {
  const manual = readSessionListsResult();
  if (manual.known && manual.value.lists.some((l) => l.id === id)) return false;
  return autoListsForUi().lists.some((l) => l.id === id);
};

/** Delete or rename an auto backup in its own store; the reply carries both. */
const mutateAutoListFor = (mutate: (auto: AutoLists) => AutoLists, what: string, id: string) => {
  const manual = readSessionListsResult();
  if (!manual.known) return { ok: false, error: 'lists store unreadable' };
  const res = mutateAutoLists(mutate);
  if (!res.known) {
    console.warn(`[auto-backup] ${what} refused: auto store unreadable`, id);
    return { ok: false, error: 'auto backups store unreadable' };
  }
  return { ok: true, lists: combineLists(manual.value, res.value) };
};

ipcMain.handle('delete-session-list', (_event, id: string) => {
  if (!id || typeof id !== 'string') return { ok: false, error: 'invalid id' };
  if (isAutoListId(id)) return mutateAutoListFor((a) => withoutAutoList(a, id), 'delete', id);
  const res = mutateSessionLists((prev) => withoutList(prev, id));
  if (!res.known) {
    console.warn('[session-lists] delete refused: store unreadable', id);
    return { ok: false, error: 'lists store unreadable' };
  }
  console.log('[session-lists] delete', id, 'lists:', res.value.lists.length);
  return { ok: true, lists: listsForUi(res.value) };
});

ipcMain.handle('rename-session-list', (_event, id: string, name: string) => {
  if (!id || typeof id !== 'string') return { ok: false, error: 'invalid id' };
  if (typeof name !== 'string' || !name.trim()) return { ok: false, error: 'invalid name' };
  if (isAutoListId(id)) {
    return mutateAutoListFor((a) => withRenamedAutoList(a, id, name), 'rename', id);
  }
  const res = mutateSessionLists((prev) => withRenamedList(prev, id, name));
  if (!res.known) {
    console.warn('[session-lists] rename refused: store unreadable', id);
    return { ok: false, error: 'lists store unreadable' };
  }
  return { ok: true, lists: listsForUi(res.value) };
});

// --- Auto backups of the running sessions (session-auto-backup.ts) ---

// Read once at startup and on every toggle, so the scheduler's checks stay
// synchronous (the quit write cannot await the settings store).
let autoBackupEnabled = false;

/**
 * The running set: registrations whose process is alive by the shared rule
 * (one `ps` for their pids), both accounts, background sessions included.
 * Null when `ps` could not answer — never "nothing is running".
 */
const captureRunningMembers = async (): Promise<SessionListMember[] | null> => {
  const regs = readSessionRegistrations().filter(isInteractiveRegistration);
  if (regs.length === 0) return [];
  const check = await runningCheck(regs.map((r) => r.pid));
  if (!check) return null;
  return membersFromRegistrations(regs.filter(check), Date.now());
};

const saveAutoBackup = (members: SessionListMember[], reason: AutoBackupReason): void => {
  const now = new Date();
  const list = normalizeAutoList({
    id: randomUUID(),
    name: autoBackupName(now, members.length),
    createdAt: now.toISOString(),
    members,
  });
  if (!list || list.members.length === 0) return;
  // An unchanged set writes nothing at all — not even an identical file,
  // which would wake every window's store watcher every 15 minutes.
  const current = readAutoListsResult();
  if (current.known && !withAutoBackup(current.value, list).saved) return;
  let saved = false;
  const res = mutateAutoLists((prev) => {
    const r = withAutoBackup(prev, list);
    saved = r.saved;
    return r.lists;
  });
  if (!res.known) {
    console.warn('[auto-backup] not saved: auto backups store unreadable');
    return;
  }
  if (saved) console.log('[auto-backup] saved', reason, 'members:', list.members.length);
};

const sessionAutoBackup = new AutoBackupScheduler({
  capture: captureRunningMembers,
  save: saveAutoBackup,
  enabled: () => autoBackupEnabled,
});

const initSessionAutoBackup = async () => {
  try {
    autoBackupEnabled = (await settings.get('session-auto-backup')) !== false; // default: on
    if (autoBackupEnabled) sessionAutoBackup.start();
  } catch (err) {
    console.error('[auto-backup] init failed:', err);
  }
};

ipcMain.handle(
  'get-session-auto-backup-enabled',
  async () => (await settings.get('session-auto-backup')) !== false,
);

ipcMain.handle('set-session-auto-backup-enabled', async (_event, enabled: unknown) => {
  const on = enabled === true;
  await settings.set('session-auto-backup', on);
  autoBackupEnabled = on;
  if (on) sessionAutoBackup.start();
  else sessionAutoBackup.stop();
  return on;
});

// "Keep": an auto list moves into session-lists.json as an ordinary list,
// with only the fields older builds know, out of rotation's reach. The manual
// store is written first: if the second write fails, the list shows once (as
// the manual one, see combineLists) and nothing is lost.
ipcMain.handle('keep-session-list', (_event, id: unknown) => {
  if (!id || typeof id !== 'string') return { ok: false, error: 'invalid id' };
  const autoRead = readAutoListsResult();
  if (!autoRead.known) return { ok: false, error: 'auto backups store unreadable' };
  const auto = autoRead.value.lists.find((l) => l.id === id);
  const kept = auto ? keptManualList(auto) : null;
  if (!kept) return { ok: false, error: 'not an auto backup' };
  const manual = mutateSessionLists((prev) => withKeptManualList(prev, kept));
  if (!manual.known) {
    console.warn('[session-lists] keep refused: store unreadable', id);
    return { ok: false, error: 'lists store unreadable' };
  }
  const after = mutateAutoLists((prev) => withKeptAutoList(prev, id));
  if (!after.known) console.warn('[auto-backup] keep: auto store unreadable, left in place', id);
  console.log('[session-lists] keep', id, 'members:', kept.members.length);
  return { ok: true, lists: combineLists(manual.value, after.known ? after.value : autoRead.value) };
});

// --- Live claude processes (issue #94) ---

ipcMain.handle('get-live-sessions', async () => {
  try {
    const report = await collectLiveSessions();
    noteLiveReport(report); // the process count and ttys the switch timing log reuses
    // A background session's row names the terminal its `claude attach`
    // viewer runs in (its own process is under the daemon: `unknown`). The
    // badge path reuses the shared process listing, so no extra `ps`.
    const viewed = report.live.filter((s) => s.viewer);
    if (viewed.length > 0) {
      const terminals = await detectTerminals(
        viewed.map((s) => s.viewer!.pid),
        'badge',
      );
      for (const s of viewed) s.viewer!.terminal = terminals.get(s.viewer!.pid);
    }
    return report;
  } catch (err) {
    // null, not an empty report: "we could not look" must never render as
    // "nothing is running" — the renderer keeps its last good report.
    console.error('[live-sessions] collect failed:', err);
    return null;
  }
});

// A background session (`claude --bg`): attach it in a new tab of the launch
// terminal. Main re-reads its registration; the renderer's word is not enough.
ipcMain.handle('attach-background-session', async (_event, sessionId: unknown, pid: unknown) => {
  if (typeof sessionId !== 'string' || !Number.isInteger(pid) || (pid as number) <= 0) {
    return { ok: false, reason: 'not-background', message: 'No such background session.' };
  }
  const terminalApp = ((await settings.get('session-terminal-app')) || 'iterm2') as string;
  const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
  return attachBackgroundSession(sessionId, pid as number, terminalApp, terminalMode);
});

// A session whose terminal is gone (#94): stop its process, only after an
// explicit "Stop" in a dialog, and only if a fresh report still says so
// before and after the question (src/terminal-gone.ts).
ipcMain.handle('stop-terminal-gone-session', async (_event, pid: unknown, sessionId: unknown, title: unknown) =>
  stopTerminalGoneSession(pid, sessionId, {
    collect: () => collectLiveSessions(),
    confirm: async (target) => {
      const label = typeof title === 'string' && title.trim() ? `"${title.trim().slice(0, 80)}"` : `in ${target.cwd || 'an unknown folder'}`;
      const options = {
        type: 'warning' as const,
        buttons: ['Cancel', 'Stop process'],
        defaultId: 0,
        cancelId: 0,
        message: `Stop the Claude Code process ${target.pid}?`,
        detail:
          `The session ${label} is running, but the terminal it was started in is closed, so nothing can type into it. ` +
          'Stopping it sends SIGTERM, as closing a terminal does. The transcript is kept: you can resume the session afterwards.',
      };
      const window = getSwitcherWindow();
      const { response } = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return response === 1;
    },
    kill: (pid) => {
      process.kill(pid, 'SIGTERM');
    },
  }),
);

ipcMain.handle('detect-active-sessions', async () => {
  const { activeMap, vscodeSessions, entrypoints } = await detectActiveSessions();
  return {
    activeMap: Object.fromEntries(activeMap),
    vscodeSessions,
    entrypoints: Object.fromEntries(entrypoints),
  };
});

ipcMain.handle('detect-terminal-apps', async (_event, pidMap: Record<string, number>, entrypointMap: Record<string, string>) => {
  const results: Record<string, string> = {};
  const toWalk: [string, number][] = [];
  for (const [sessionId, pid] of Object.entries(pidMap || {})) {
    // VS Code sessions: return 'vscode' directly without process tree walk
    if (entrypointMap && entrypointMap[sessionId] === 'claude-vscode') {
      results[sessionId] = 'vscode';
      continue;
    }
    // Claude Desktop's Code tab: its process tree holds no terminal
    if (entrypointMap && entrypointMap[sessionId] === 'claude-desktop') {
      results[sessionId] = 'desktop';
      continue;
    }
    toWalk.push([sessionId, pid]);
  }
  // One process listing for every badge; each answer found is remembered
  // for the switch to that session (terminal-detect.ts).
  const terminals = await detectTerminals(toWalk.map(([, pid]) => pid), 'badge');
  for (const [sessionId, pid] of toWalk) {
    results[sessionId] = terminals.get(pid) ?? 'unknown';
  }
  return results;
});

ipcMain.handle('scan-closed-vscode-sessions', async (_event, activeSessionIds: string[]) => {
  const vsCodeIndex = readVSCodeIndex();
  return scanClosedVSCodeSessions(new Set(activeSessionIds), vsCodeIndex);
});

/**
 * Switch to a session (a running one) or resume it: the Sessions tab's
 * click, and the notch pill's.
 */
const handleOpenClaudeSession = async (
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    activePid?: number,
    customTitle?: string,
    accountLabel?: string,
    stamp?: unknown,
    // ⌘↩ on a Claude Desktop row (issue #167): resume in the terminal.
    inTerminal = false,
  ) => {
    // The path is embedded in shell and AppleScript strings by every
    // launcher; refuse one that could end either literal (see isSafeLaunchPath).
    if (!isSafeLaunchPath(projectPath)) {
      console.warn('[open-claude-session] refusing unsafe project path:', projectPath);
      return;
    }
    // Timing only (switch-timing.ts): undefined if it cannot start, and no
    // call on it can throw, so the switch below runs the same either way.
    const timing = startSwitchTiming(
      {
        sessionId,
        active: !!isActive,
        title: customTitle,
        projectPath,
        pid: isActive ? activePid : null,
      },
      stamp,
    );
    // Switching to a running session never needs the path (iTerm2 matches by
    // tty); a resume does — `cd ""` would start the session in the wrong place.
    if (!isActive && !projectPath) {
      console.warn('[open-claude-session] refusing to resume without a project path:', sessionId);
      return;
    }
    const terminalApp = ((await settings.get('session-terminal-app')) || 'iterm2') as string;
    const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
    timing?.mark('settings');
    timing?.set({ configured: terminalApp });
    // A label no account carries is dropped, not trusted: history decides the
    // account for any session it knows, and the anchor is the documented
    // fallback for one it does not.
    const label =
      typeof accountLabel === 'string' && findAccountByLabel(accountLabel)
        ? accountLabel
        : undefined;
    // The log starts from the label the launch is given, not the renderer's
    // raw one. The terminal paths that build a resume command (iTerm2,
    // Ghostty, Terminal.app, cmux) replace it with the account that command
    // runs under; every other path keeps this value.
    timing?.set({ account: label ?? null });
    openSession(
      sessionId,
      projectPath,
      isActive,
      activePid,
      terminalApp,
      terminalMode,
      customTitle,
      label,
      timing,
      inTerminal,
    )
      .then(() => timing?.settle(true))
      .catch((err) => {
        timing?.settle(false);
        console.error('[open-claude-session] launch failed:', err);
      });
  };

ipcMain.on(
  'open-claude-session',
  (
    _event,
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    activePid?: number,
    customTitle?: string,
    accountLabel?: string,
    stamp?: unknown,
  ) =>
    void handleOpenClaudeSession(
      sessionId,
      projectPath,
      isActive,
      activePid,
      customTitle,
      accountLabel,
      stamp,
    ),
);

// ⌘↩ / ⌘-click on a Claude Desktop row, and the palette's "Resume in a
// terminal" (issue #167): `claude --resume` in the configured terminal
// instead of Desktop's deep link. `isActive` is passed so openSession can
// refuse a session Desktop is running (two writers of one transcript).
ipcMain.on(
  'resume-session-in-terminal',
  (
    _event,
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    customTitle?: string,
    accountLabel?: string,
    stamp?: unknown,
  ) =>
    void handleOpenClaudeSession(
      sessionId,
      projectPath,
      !!isActive,
      undefined,
      customTitle,
      accountLabel,
      stamp,
      true,
    ),
);

// Resume every member of a saved list that is not running (issue #145).
ipcMain.handle(
  'open-session-list-members',
  async (
    _event,
    members: {
      sessionId: string;
      project: string;
      accountLabel?: string;
      title?: string;
      background?: boolean;
    }[],
  ) => {
    const terminalApp = ((await settings.get('session-terminal-app')) || 'iterm2') as string;
    const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
    // Background members need no terminal at all (`claude --bg --resume`).
    const needsTerminal =
      Array.isArray(members) && members.some((m) => m && m.background !== true);
    if (terminalApp === 'codev' && needsTerminal) {
      // The embedded terminal holds one session; "open twelve" has no meaning there.
      return {
        opened: [],
        skipped: [],
        error: 'The embedded terminal holds one session — pick a terminal app in Settings first',
      };
    }
    const safe = Array.isArray(members)
      ? members.filter(
          (m) => m && typeof m.sessionId === 'string' && typeof m.project === 'string',
        )
      : [];
    return openSessionListMembers(safe, terminalApp, terminalMode);
  },
);

ipcMain.on('launch-new-claude-session', async (_event, projectPath: string, accountLabel?: string, terminalOverride?: unknown) => {
  if (!existsSync(projectPath)) {
    console.log('[launch-new-claude-session] path does not exist:', projectPath);
    return;
  }
  // The command palette may name a terminal for this one launch; anything
  // not on the list falls back to the setting.
  const terminalApp = isLaunchTerminal(terminalOverride)
    ? terminalOverride
    : (((await settings.get('session-terminal-app')) || 'iterm2') as string);
  const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
  launchNewClaudeSession(projectPath, terminalApp, terminalMode, accountLabel);
});

ipcMain.on('launch-new-claude-session-in-codev', (_event, projectPath: string) => {
  if (!existsSync(projectPath)) {
    console.log('[launch-new-claude-session-in-codev] path does not exist:', projectPath);
    return;
  }
  launchNewClaudeSession(projectPath, 'codev', 'tab');
});

ipcMain.on('copy-claude-session-command', (_event, sessionId: string, projectPath: string) => {
  copyResumeCommand(sessionId, projectPath);
});

// Session identity (title, id, account, paths, resume command) for the
// Sessions tab's copy menu and detail view — same resolver as `codev session`.
ipcMain.handle(
  'get-session-identity',
  async (
    _event,
    sessionId: unknown,
    project: unknown,
    accountLabel?: unknown,
    fallbackTitle?: unknown,
  ) => {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    try {
      return await getSessionIdentity(
        sessionId,
        typeof project === 'string' ? project : '',
        typeof accountLabel === 'string' ? accountLabel : undefined,
        typeof fallbackTitle === 'string' ? fallbackTitle : undefined,
      );
    } catch (error) {
      console.error('[get-session-identity]', error);
      return null;
    }
  },
);

// Clipboard writes go through main: the renderer's own clipboard API needs
// the document focused, which a menu-bar window cannot promise.
ipcMain.handle('copy-text', (_event, text: unknown) => {
  if (typeof text !== 'string' || !text) return false;
  clipboard.writeText(text);
  return true;
});

// ── Conversation view (⌘O): transcript pages and replies ──────────────────
// The renderer gets the transcript path from the first page and passes it
// back for "load earlier" and the tail poll; every read re-checks that the
// path is a transcript (isReadableTranscriptFile, symlinks resolved), so these are not
// read-any-file calls.
const transcriptAccountDirs = (): string[] => getScannableAccounts().map((a) => a.dir);

ipcMain.handle(
  'transcript-open',
  async (_event, sessionId: unknown, project: unknown, accountLabel?: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    try {
      const identity = await getSessionIdentity(
        sessionId,
        typeof project === 'string' ? project : '',
        typeof accountLabel === 'string' ? accountLabel : undefined,
      );
      let file = identity?.transcriptPath ?? null;
      let archived = false;
      if (!file) {
        // Gone, but maybe archived: read a decompressed copy in the
        // archive's view cache — nothing is restored for a read.
        const loc = locateSessionTranscript(
          sessionId,
          typeof project === 'string' ? project : '',
          typeof accountLabel === 'string' ? accountLabel : undefined,
        );
        if (loc && !isLiveTranscript(loc)) {
          file = materializeForView(loc);
          archived = true;
        }
      }
      if (!file || !isReadableTranscriptFile(file, transcriptAccountDirs(), [viewCacheDir()])) {
        return { path: null, page: null };
      }
      return { path: file, page: readTranscriptPage(file), archived };
    } catch (error) {
      console.error('[transcript-open]', error);
      return null;
    }
  },
);

ipcMain.handle('transcript-earlier', (_event, file: unknown, before: unknown) => {
  if (!isReadableTranscriptFile(file, transcriptAccountDirs(), [viewCacheDir()])) return null;
  if (typeof before !== 'number' || !Number.isFinite(before) || before < 0) return null;
  try {
    return readTranscriptPage(file, { before });
  } catch (error) {
    console.error('[transcript-earlier]', error);
    return null;
  }
});

ipcMain.handle('transcript-tail', (_event, file: unknown, after: unknown) => {
  if (!isReadableTranscriptFile(file, transcriptAccountDirs(), [viewCacheDir()])) return null;
  if (typeof after !== 'number' || !Number.isFinite(after) || after < 0) return null;
  try {
    return readTranscriptTail(file, after);
  } catch (error) {
    console.error('[transcript-tail]', error);
    return null;
  }
});

// ── Conversation view: memory changes (memsaga) ──────────────────────────
// The commits memsaga made for one session, and one commit's diff. Both are
// scoped to the session id (validated as a UUID in memsaga-changes.ts), and
// a diff is only of a commit of that session. Null hides the tab. Nothing
// here is logged: these are the user's private memory files.
ipcMain.handle('memsaga-changes', async (_event, sessionId: unknown) => {
  if (typeof sessionId !== 'string') return null;
  try {
    return await listSessionChanges(sessionId);
  } catch {
    return null;
  }
});

ipcMain.handle('memsaga-diff', async (_event, sessionId: unknown, sha: unknown) => {
  if (typeof sessionId !== 'string' || typeof sha !== 'string') return null;
  try {
    return await readSessionCommitDiff(sessionId, sha);
  } catch {
    return null;
  }
});

// The pty half of reply delivery: CodeV's own Term tab lives in this file.
setReplyDeps(
  createReplyDeps({
    ...codevPtyAccess(() => ptyProcess),
    runInCodevPty: async (command: string) => {
      // Never interrupt a claude already running in the Term tab (the
      // new-session launcher Ctrl-C's it; a reply must not).
      const looked = ptyProcess;
      const name = looked?.ptsName;
      if (typeof name === 'string' && name) {
        try {
          const { execFileSync } = require('child_process');
          const found = execFileSync('pgrep', ['-t', name.replace(/^\/dev\//, ''), '-x', 'claude'], {
            encoding: 'utf-8',
          }).trim();
          if (found) return false;
        } catch {
          // pgrep exits 1 when nothing matches
        }
        // And type only at the shell's own prompt: the command line goes to
        // the tab's foreground process, which may be an editor, a REPL, ssh
        // or a claude pgrep does not know by name (tty-foreground.ts).
        try {
          const shellPid = looked.pid;
          if (!shellPid || !foregroundVerdict(await readTtyProcs(name), shellPid).ok) return false;
        } catch {
          return false;
        }
        // Respawned during the check: what was checked is not what is there.
        if (ptyProcess && ptyProcess !== looked) return false;
      }
      showSwitcherWindow();
      switcherWindow?.webContents.send('switch-to-terminal');
      if (!ptyProcess) {
        await spawnTerminal();
        await new Promise((r) => setTimeout(r, 300));
      }
      if (!ptyProcess) return false;
      ptyProcess.write(`${command}\n`);
      return true;
    },
    terminalSettings: async () => ({
      app: ((await settings.get('session-terminal-app')) || 'iterm2') as string,
      mode: ((await settings.get('session-terminal-mode')) || 'tab') as string,
    }),
    hooksEnabled: async () => (await settings.get('session-status-hooks')) !== false,
  }),
);

ipcMain.handle('deliver-reply', async (_event, target: unknown, text: unknown) => {
  if (!target || typeof target !== 'object') {
    return { ok: false, via: 'error', message: 'No session.' };
  }
  const t = target as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const project = str(t.project);
  return deliverReply(
    {
      sessionId: str(t.sessionId) ?? '',
      // The resume path embeds it in launch commands (see isSafeLaunchPath).
      project: project && isSafeLaunchPath(project) ? project : undefined,
      accountLabel: str(t.accountLabel),
      // The state the person confirmed (a confirmKey), never a bare `true`.
      confirmBusy: str(t.confirmBusy),
      resumeIfNotRunning: t.resumeIfNotRunning === true,
    },
    typeof text === 'string' ? text : '',
  );
});

ipcMain.handle('load-session-enrichment', async (_event, sessions: any[]) => {
  const { titles, branches, prLinks, recaps, expired, archived } = await loadSessionEnrichment(sessions);
  return {
    titles: Object.fromEntries(titles),
    branches: Object.fromEntries(branches),
    prLinks: Object.fromEntries(prLinks),
    recaps: Object.fromEntries(recaps),
    expired: Object.fromEntries(expired),
    archived: Object.fromEntries(archived),
  };
});

ipcMain.handle('load-last-assistant-responses', async (_event, sessions: any[]) => {
  const responseMap = await loadLastAssistantResponses(sessions);
  return Object.fromEntries(responseMap);
});

ipcMain.handle('refresh-session-preview', async (_event, sessions: any[]) => {
  const previewMap = await refreshSessionPreview(sessions);
  const result: Record<string, any> = {};
  previewMap.forEach((v, k) => { result[k] = v; });
  return result;
});

ipcMain.handle('load-project-branches', async (_event, paths: string[]) => {
  const { exec } = require('child_process');
  const execPromise = (cmd: string): Promise<string> =>
    new Promise((resolve) => {
      exec(cmd, { encoding: 'utf-8', timeout: 2000 }, (_e: any, out: string) => resolve(out || ''));
    });

  const results: Record<string, string> = {};
  await Promise.all(
    paths.map(async (p: string) => {
      try {
        const branch = (await execPromise(`git -C "${p}" branch --show-current 2>/dev/null`)).trim();
        if (branch && branch !== 'HEAD') {
          results[p] = branch;
        }
      } catch {}
    }),
  );
  return results;
});

ipcMain.handle('detect-active-ide-projects', async () => {
  const folderNames = await detectActiveIDEProjects();
  return Array.from(folderNames);
});

// Dock visibility managed via app.setActivationPolicy() (see set-app-mode handler)
