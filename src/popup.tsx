/** Enhanced popup menu for working folder selection and app settings */
import Button from '@atlaskit/button';
import Popup from '@atlaskit/popup';
import { Fragment, useEffect, useRef, useState } from 'react';
import { closeAppClick, openFolderSelector } from './switcher/electron-actions';
import {
  DEFAULT_SESSION_PREVIEW,
  SessionPreviewSettings,
  UserPromptPreview,
} from './session-preview';
import RemoteAccessSettings from './RemoteAccessSettings';
import CodexAccountsSettings from './CodexAccountsSettings';
import { formatAccelerator } from './key-labels';
import {
  BASE_SHORTCUTS,
  SHORTCUT_KEYS,
  SHORTCUT_LABELS,
  ShortcutSettings,
  withShortcutDefaults,
} from './shortcut-defaults';
import { hookHealthView } from './status-hook-health-view';
import { readRowDensity, ROW_DENSITY_EVENT, ROW_DENSITY_KEY, RowDensity } from './row-density';
import { readShowProjectsTab, SHOW_PROJECTS_TAB_EVENT, SHOW_PROJECTS_TAB_KEY } from './tab-order';
import { ACCENT, buttonStyle, chipStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from './ui-tokens';
import { FALLBACK_DEFAULT_TAB, normalizeDefaultTab } from './default-tab';
import {
  memoryNotAppliedLabels,
  shellFileNotice,
  ShellFileCheck,
} from './accounts-sh-notice';

// Brand color theme matching app.tsx
const THEME = {
  primary: ACCENT.base,
  text: {
    primary: TEXT.primary,
    secondary: TEXT.secondary,
    folder: STATE.fresh.text,
  },
  button: {
    primary: ACCENT.base,
    warning: STATE.danger.text,
  },
};

// Settings → Shortcuts: the in-app keys (not editable), one section per
// place they work. Keep in step with the handlers: switcher-ui.tsx (tabs,
// Enter, r, ⌘D, ⌘G, ⌘K), session-identity-ui.tsx (⌘I ⌘O ⌘→ ⇧⌘C),
// session-conversation-ui.tsx (the conversation view) and
// command-palette-ui.tsx (the palette).
const KEY_SECTIONS: { title: string; where?: string; rows: { keys: string; label: string }[] }[] = [
  {
    title: 'Tab Switching',
    rows: [
      { keys: 'Tab', label: 'Projects ↔ Sessions' },
      { keys: '⌃Tab', label: 'Cycle All Tabs' },
      { keys: '⌘[ / ⌘]', label: 'Prev / Next Tab' },
      { keys: '⌘1 / 2 / 3', label: 'Jump to Tab' },
    ],
  },
  {
    title: 'Selected Session',
    where: 'in Sessions',
    rows: [
      { keys: '↩', label: 'Switch to it (or resume)' },
      { keys: '⌘↩ / ⌘Click', label: 'Claude Desktop Session: Resume in a Terminal' },
      { keys: '⌘O', label: 'Conversation + Reply' },
      { keys: 'r', label: 'Reply Under the Row (empty search, row picked with ↑↓)' },
      { keys: '⌥R', label: 'Reply Under the Row, also while searching or filtering' },
      { keys: '⌘I', label: 'Details Overlay (Space Marks Lines, ↩ Copies Them or the Focused Line, ⌘A Copies All)' },
      { keys: '⌘→ / ⌘←', label: 'Details Under Row / Close' },
      { keys: '⌘D', label: 'Pin / Unpin' },
      { keys: '⌘G', label: 'Pin to Group (or Move to Another)' },
      { keys: '⇧⌘D', label: 'Hide / Unhide' },
      { keys: '⇧⌘C', label: 'Copy Reference (title + id)' },
      { keys: 'Right-click', label: 'Copy Menu' },
      { keys: '← / →', label: 'Fold / Unfold Its Project (by project, empty search)' },
    ],
  },
  {
    title: 'Conversation',
    where: '⌘O',
    rows: [
      { keys: '⌘F', label: 'Find' },
      { keys: '↩ / ⇧↩', label: 'Next / Previous Match (in Find)' },
      { keys: '↩', label: 'Send the Reply' },
      { keys: '⇧↩', label: 'New Line in the Reply' },
      { keys: 'Esc', label: 'Close' },
    ],
  },
  {
    title: 'Command Palette',
    where: 'in Projects and Sessions',
    rows: [
      { keys: '> (first)', label: 'Command Mode in the Search Box' },
      { keys: '⌘K', label: 'Open / Close the Palette' },
      { keys: 'Tab', label: 'Complete (or Next Argument)' },
      { keys: '↩', label: 'Run' },
      { keys: 'Esc', label: 'Back, Then Back to Search' },
      { keys: '>$ cmd', label: 'Run a Shell Command in the Term Tab' },
      { keys: '\\>', label: 'Search for a Literal >' },
    ],
  },
  {
    title: 'Claude Session Launch',
    where: 'in Projects',
    rows: [
      { keys: '⌘↩', label: 'New Claude Session' },
      { keys: '⌥⌘↩', label: 'New Claude Session, Pick the Account' },
      { keys: '⇧↩', label: 'New Claude (CodeV Term)' },
      { keys: '⌘Click', label: 'New Claude Session' },
    ],
  },
];

const selectStyle: React.CSSProperties = {
  backgroundColor: SURFACE.control,
  color: THEME.text.primary,
  border: `1px solid ${LINE.strong}`,
  borderRadius: RADIUS.control,
  padding: '4px 8px',
  fontSize: FONT.heading,
  cursor: 'pointer',
  outline: 'none',
};

const rowStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '4px 16px',
};

const labelStyle: React.CSSProperties = {
  fontSize: FONT.lg,
  color: THEME.text.primary,
};

const smallButtonStyle: React.CSSProperties = {
  backgroundColor: SURFACE.control,
  color: THEME.text.primary,
  border: `1px solid ${LINE.strong}`,
  borderRadius: RADIUS.control,
  padding: '3px 10px',
  fontSize: FONT.md,
  cursor: 'pointer',
  outline: 'none',
};

/** The update actions beside the version: one text button, a colour per state. */
const UPDATE_ACTION_STYLE = { ...buttonStyle('quiet'), fontSize: FONT.xs, padding: '0 4px' };

const PopupDefaultExample = ({
  workingFolderPath,
  saveCallback,
  openCallback,
  switcherMode,
  openToTab,
  onOpenToTabConsumed,
  onClosed,
  onOpenChange,
}: {
  workingFolderPath?: string;
  saveCallback?: (key: string, value: string | boolean) => void;
  openCallback?: any;
  switcherMode?: string;
  openToTab?: 'general' | 'sessions' | 'accounts' | 'shortcuts' | 'remote' | null;
  onOpenToTabConsumed?: () => void;
  onClosed?: () => void;
  /** Open or closed: the switcher counts an open Settings as a layer that owns the keys. */
  onOpenChange?: (open: boolean) => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen]);
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [sessionTerminalApp, setSessionTerminalApp] = useState('iterm2');
  const [sessionTerminalMode, setSessionTerminalMode] = useState('tab');
  const [sessionPreview, setSessionPreview] = useState<SessionPreviewSettings>(DEFAULT_SESSION_PREVIEW);
  const [defaultSwitcherMode, setDefaultSwitcherMode] = useState<string>(FALLBACK_DEFAULT_TAB);
  const [showProjectsTab, setShowProjectsTabSetting] = useState(() => readShowProjectsTab(window.localStorage));
  const [rowDensity, setRowDensitySetting] = useState<RowDensity>(() => readRowDensity(window.localStorage));
  const [idePreference, setIdePreference] = useState('VSCode');
  const [leftClickBehavior, setLeftClickBehavior] =
    useState('switcher_window');
  const [isMASBuild, setIsMASBuild] = useState(false);
  const [sessionStatusHooks, setSessionStatusHooks] = useState(true);
  // Is the status hook in place (#93)? null until the first check answers.
  const [hookHealth, setHookHealth] = useState<Awaited<
    ReturnType<Window['electronAPI']['getStatusHookHealth']>
  > | null>(null);
  const [hookHealthBusy, setHookHealthBusy] = useState(false);
  const [hookHealthNote, setHookHealthNote] = useState<string | null>(null);
  const refreshHookHealth = () =>
    window.electronAPI.getStatusHookHealth().then(setHookHealth).catch(() => undefined);
  const reinstallHook = async () => {
    setHookHealthBusy(true);
    setHookHealthNote(null);
    try {
      const r = await window.electronAPI.reinstallStatusHooks();
      setHookHealth(r);
      setHookHealthNote(
        r.ok
          ? r.health.healthy
            ? 'Reinstalled.'
            : 'Reinstalled what could be written; see above.'
          : r.reason === 'failed'
            ? `Not reinstalled: ${r.error || 'a write failed'}`
            : null,
      );
    } catch {
      setHookHealthNote('Not reinstalled: the request failed');
    } finally {
      setHookHealthBusy(false);
    }
  };
  const [notchPill, setNotchPill] = useState(false);
  // Answer permission prompts from the pill (T2): the setting, and why it
  // could not be applied (a settings.json CodeV cannot write)
  const [pillPermission, setPillPermission] = useState(false);
  const [pillPermissionError, setPillPermissionError] = useState('');
  const [autoBackup, setAutoBackup] = useState(true);
  const [transcriptArchive, setTranscriptArchive] = useState<
    import('./transcript-archive-service').TranscriptArchiveStatus | null
  >(null);
  const [appModeState, setAppModeState] = useState('normal');
  const [settingsTab, setSettingsTab] = useState<'general' | 'sessions' | 'accounts' | 'shortcuts' | 'remote'>('general');
  // The pill-permission error is read again each time the Sessions tab is
  // shown or the window regains focus: the start-up apply may finish after
  // Settings first asked.
  useEffect(() => {
    if (settingsTab !== 'sessions') return undefined;
    const refresh = () => {
      window.electronAPI.getPillPermissionError().then(setPillPermissionError).catch(() => undefined);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [settingsTab]);
  const [ideDataAccessGranted, setIdeDataAccessGranted] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>({ ...BASE_SHORTCUTS });
  const [editingShortcut, setEditingShortcut] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState('');
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'downloading' | 'ready' | 'up-to-date' | 'error'>('idle');
  const [updateReleaseName, setUpdateReleaseName] = useState('');
  const [updateTimer, setUpdateTimer] = useState<ReturnType<typeof setTimeout> | null>(null);

  // --- Accounts tab (codev multi-account, Batch 2b) ---
  type AccountRow = {
    label: string;
    dir: string;
    isAnchor: boolean;
    isCurrentDefault: boolean;
    shareMemoryWithAnchor?: boolean;
    email?: string;
    loggedIn?: boolean;
  };
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountsShellInstalled, setAccountsShellInstalled] = useState(false);
  // #163: accounts.sh on disk vs the registry this tab shows.
  const [shellFile, setShellFile] = useState<{
    now: ShellFileCheck | null;
    atLaunch: ShellFileCheck | null;
    managed: boolean;
  }>({ now: null, atLaunch: null, managed: false });
  const [accountsError, setAccountsError] = useState('');
  const [accountsNotice, setAccountsNotice] = useState('');
  const [newAccountLabel, setNewAccountLabel] = useState('');
  // First-ever add also registers the existing ~/.claude login — the USER
  // picks its name. Empty means "let the manager decide" ('main', or
  // 'primary' when the new account itself is named main) so the backend
  // fallback stays the single source of truth.
  const [anchorNameInput, setAnchorNameInput] = useState('');
  const [renamingLabel, setRenamingLabel] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  // Cross-account sharing panel (Batch 3): which account's panel is open +
  // its per-item status from the share engine.
  type ShareEntry = {
    state: {
      kind: 'none' | 'own' | 'linked' | 'broken-link' | 'mixed';
      to?: string;
      linked?: string[];
      own?: string[];
    };
    backups: string[];
    source: string;
    target: string;
  };
  type ShareStatusMap = Record<'claude-md' | 'skills' | 'commands', ShareEntry>;
  const [sharingLabel, setSharingLabel] = useState<string | null>(null);
  const [shareStatus, setShareStatus] = useState<ShareStatusMap | null>(null);
  // Delivered by the share-status IPC (single source of truth in the
  // engine's allowlist) — the fallback only covers the pre-response render.
  const [syncableKeys, setSyncableKeys] = useState<string[]>([
    'statusLine',
    'model',
    'effortLevel',
    'theme',
  ]);
  const [accountsBusy, setAccountsBusy] = useState(false);
  // A test instance (CODEV_INSTANCE) reads the real account registry and
  // refuses every change (main.ts): its controls are shown disabled, saying
  // why, rather than enabled and failing on click.
  const [accountsReadOnly, setAccountsReadOnly] = useState<string | null>(null);
  const accountsLocked = accountsBusy || !!accountsReadOnly;
  const accountsLockTip = accountsReadOnly
    ? `Account changes are off in the test instance "${accountsReadOnly}" — make them in the installed app`
    : undefined;
  // Footer example uses a REAL account name (prefer a non-default one) so
  // nobody reads it as a fixed keyword; the example clause is hidden entirely
  // when no account is registered (the commands wouldn't exist yet).
  const exampleAccountLabel =
    accounts.find((a) => !a.isCurrentDefault)?.label || accounts[0]?.label;

  const refreshAccounts = async () => {
    try {
      const r = await window.electronAPI.getAccounts();
      if (r.ok) {
        setAccounts((r.accounts as AccountRow[]) || []);
        setAccountsLoaded(true);
        setAccountsShellInstalled(!!r.shellInstalled);
        setAccountsReadOnly(r.readOnlyInstance || null);
        setShellFile({
          now: r.shellFile || null,
          atLaunch: r.shellFileAtLaunch || null,
          managed: !!r.shellFileManaged,
        });
        setAccountsError('');
        // Tell the surrounding switcher UI (same window) accounts changed,
        // e.g. so the ⌥⌘+Enter hint updates without an app restart.
        window.dispatchEvent(new CustomEvent('codev-accounts-changed'));
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to load accounts');
      }
    } catch (e) {
      setAccountsNotice('');
      setAccountsError((e as Error).message || 'Failed to load accounts');
    }
  };

  useEffect(() => {
    if (isOpen && settingsTab === 'accounts') {
      // Fresh view: drop any stale notice/error from a previous visit.
      setAccountsError('');
      setAccountsNotice('');
      refreshAccounts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, settingsTab]);

  /** Serialize account mutations: busy-guard + shared error handling. */
  const runAccountOp = async (op: () => Promise<void>) => {
    if (accountsBusy) return;
    setAccountsBusy(true);
    setAccountsError('');
    try {
      await op();
    } catch (e) {
      setAccountsNotice('');
      setAccountsError((e as Error).message || 'Account operation failed');
    } finally {
      setAccountsBusy(false);
    }
  };

  const handleAddAccount = () => {
    const label = newAccountLabel.trim();
    if (!label) return;
    const isFirstAdd = accountsLoaded && accounts.length === 0;
    // Pass undefined when untouched so the manager's fallback applies
    // ('main', or 'primary' when the new account itself is named main).
    const anchorName = isFirstAdd
      ? anchorNameInput.trim() || undefined
      : undefined;
    const effectiveAnchor = isFirstAdd
      ? anchorName || (label === 'main' ? 'primary' : 'main')
      : undefined;
    runAccountOp(async () => {
      const r = await window.electronAPI.addAccount(label, anchorName);
      if (r.ok) {
        setNewAccountLabel('');
        const dir = r.account?.dir || `~/.claude-${label}`;
        const anchorNote = effectiveAnchor
          ? ` Your existing login is registered as "${effectiveAnchor}".`
          : '';
        setAccountsNotice(
          accountsShellInstalled
            ? `Added "${label}" → ${dir}.${anchorNote} Log in with: claude ${label} — then open a new shell (or source ~/.zshrc).`
            : `Added "${label}" → ${dir}.${anchorNote} Install Shell integration below, open a new shell, then log in with: claude ${label}.`,
        );
        await refreshAccounts();
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to add account');
      }
    });
  };

  const handleRemoveAccount = (label: string) => {
    runAccountOp(async () => {
      // Capture the folder before it leaves the list — after a rename the
      // label no longer matches the folder suffix, so "add the same name
      // back" would point at the WRONG (empty) folder.
      const removedDir = accounts.find((a) => a.label === label)?.dir;
      const r = await window.electronAPI.removeAccount(label);
      if (r.ok) {
        setAccountsNotice(
          `Removed "${label}" — folder kept${removedDir ? ` (${removedDir})` : ''}, login and sessions intact. Re-attach later by adding a name that matches the folder suffix, or: codev account add <name> --dir <folder>.`,
        );
        await refreshAccounts();
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to remove account');
      }
    });
  };

  const handleRenameAccount = (oldLabel: string, newLabel: string) => {
    if (!newLabel || newLabel === oldLabel) {
      setRenamingLabel(null);
      return;
    }
    runAccountOp(async () => {
      const r = await window.electronAPI.renameAccount(oldLabel, newLabel);
      if (r.ok) {
        setRenamingLabel(null);
        setAccountsNotice(
          `Renamed "${oldLabel}" → "${newLabel}" — folder unchanged; open a new shell for claude ${newLabel}.`,
        );
        await refreshAccounts();
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to rename');
      }
    });
  };

  const setShareMemory = (label: string, on: boolean) => {
    runAccountOp(async () => {
      const r = await window.electronAPI.setAccountShareMemory(label, on);
      if (r.ok) {
        setAccountsNotice(
          on
            ? `"${label}" will use the anchor's memory for each project — applies to sessions started from now on.`
            : `"${label}" is back to its own memory. Anything already written to the anchor's stays there.`,
        );
        await refreshAccounts();
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to change memory sharing');
      }
    });
  };

  // Guards rapid toggling between accounts: a stale response for a
  // previously-requested label must not render under the current panel.
  const shareReqRef = useRef<string | null>(null);

  const loadShareStatus = async (label: string) => {
    shareReqRef.current = label;
    try {
      const r = await window.electronAPI.getAccountShareStatus(label);
      if (shareReqRef.current !== label) return; // stale response
      if (r.ok) {
        setShareStatus(r.status || null);
        if (r.syncableKeys?.length) setSyncableKeys(r.syncableKeys);
      } else {
        setShareStatus(null);
        setAccountsError(r.error || 'Failed to load sharing status');
      }
    } catch (e) {
      if (shareReqRef.current !== label) return;
      setShareStatus(null);
      setAccountsError((e as Error).message);
    }
  };

  const toggleSharing = (label: string) => {
    if (sharingLabel === label) {
      setSharingLabel(null);
      setShareStatus(null);
      return;
    }
    setSharingLabel(label);
    setShareStatus(null);
    // loading is owned by the effects below (open + focus refresh)
  };

  // Own the panel's freshness: load on open, and RE-load when the window
  // regains focus — the user may have changed the underlying files from a
  // terminal (e.g. echo > CLAUDE.md) while the panel sat open. (User-reported:
  // the panel showed a stale state until an app restart.)
  useEffect(() => {
    if (isOpen && settingsTab === 'accounts' && sharingLabel) {
      loadShareStatus(sharingLabel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, settingsTab, sharingLabel]);

  useEffect(() => {
    const onFocus = () => {
      // Only while the panel is actually visible — hidden focus events must
      // not fire IPC or surface errors outside the Accounts tab.
      if (isOpen && settingsTab === 'accounts' && sharingLabel) {
        loadShareStatus(sharingLabel);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, settingsTab, sharingLabel]);

  const handleShare = (label: string, item: string, mode: 'link' | 'copy') => {
    runAccountOp(async () => {
      const r = await window.electronAPI.shareAccountItem(label, item, mode);
      if (r.ok) {
        setAccountsNotice(
          `${mode === 'link' ? 'Linked' : 'Copied'} ${item}${
            r.backedUpTo ? ' (previous content backed up)' : ''
          } — new sessions of "${label}" pick it up.`,
        );
        await loadShareStatus(label);
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Share failed');
      }
    });
  };

  const handleUnshare = (
    label: string,
    item: string,
    opts: { restoreBackup?: boolean },
  ) => {
    runAccountOp(async () => {
      const r = await window.electronAPI.unshareAccountItem(label, item, opts);
      if (r.ok) {
        setAccountsNotice(
          opts.restoreBackup
            ? `Unlinked ${item} and restored the previous content.`
            : `Unlinked ${item} — the source is untouched; Link again anytime.`,
        );
        await loadShareStatus(label);
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Unshare failed');
      }
    });
  };

  const handleSyncSetting = (label: string, key: string) => {
    runAccountOp(async () => {
      const r = await window.electronAPI.syncAccountSettings(label, [key]);
      if (r.ok) {
        setAccountsNotice(
          r.copied && r.copied.length
            ? `Copied ${key} from the anchor — applies to NEW sessions of "${label}".`
            : `${key} is not set on the anchor — nothing to copy.`,
        );
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Sync failed');
      }
    });
  };

  const handleSetDefaultAccount = (label: string) => {
    runAccountOp(async () => {
      const r = await window.electronAPI.setDefaultAccount(label);
      if (r.ok) {
        // Without the ~/.zshrc shell integration, the saved default isn't
        // live in shells yet — say so instead of overpromising.
        setAccountsNotice(
          accountsShellInstalled
            ? `Bare claude now resolves to "${label}" — open a new shell (or source ~/.zshrc).`
            : `Default saved as "${label}" — install Shell integration below so bare claude uses it.`,
        );
        await refreshAccounts();
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to set default');
      }
    });
  };

  const handleAccountsShellToggle = () => {
    runAccountOp(async () => {
      const r = await window.electronAPI.setAccountsShellHook(
        accountsShellInstalled ? 'uninstall' : 'install',
      );
      if (r.ok) {
        setAccountsNotice(
          accountsShellInstalled
            ? 'Removed the CodeV block from ~/.zshrc (registry and account folders kept).'
            : 'Added the source block to ~/.zshrc — open a new shell to use claude <label>.',
        );
        await refreshAccounts();
      } else {
        setAccountsNotice('');
        setAccountsError(r.error || 'Failed to update ~/.zshrc');
      }
    });
  };

  useEffect(() => {
    window.electronAPI.getAppVersion().then((version: string) => {
      setAppVersion(version);
    });
    window.electronAPI.getAppMode().then((mode: string) => {
      setAppModeState(mode || 'normal');
    });
    window.electronAPI.getSessionTerminalApp().then((app: string) => {
      setSessionTerminalApp(app || 'iterm2');
    });
    window.electronAPI.getSessionTerminalMode().then((mode: string) => {
      setSessionTerminalMode(mode || 'tab');
    });
    window.electronAPI.getSessionPreview().then((preview) => {
      if (preview) setSessionPreview(preview);
    });
    window.electronAPI.getDefaultSwitcherMode().then((mode: string) => {
      setDefaultSwitcherMode(normalizeDefaultTab(mode));
    });
    window.electronAPI.getIDEPreference().then((ide: string) => {
      setIdePreference(ide || 'VSCode');
    });
    window.electronAPI
      .getLeftClickBehavior()
      .then((behavior: string) => {
        setLeftClickBehavior(behavior || 'switcher_window');
      });
    window.electronAPI.getIsMAS().then((mas: boolean) => {
      setIsMASBuild(mas);
      if (mas) {
        window.electronAPI.checkIDEDataAccess(idePreference || 'VSCode').then((granted: boolean) => {
          setIdeDataAccessGranted(granted);
        });
      }
    });
    window.electronAPI.getShortcuts().then((s: typeof shortcuts) => {
      if (s) setShortcuts(withShortcutDefaults(s));
    });
    window.electronAPI.getSessionStatusHooksEnabled().then((enabled: boolean) => {
      setSessionStatusHooks(enabled);
    });
    refreshHookHealth();
    window.electronAPI.getNotchPillEnabled().then((enabled: boolean) => {
      setNotchPill(enabled);
    });
    window.electronAPI.getPillPermissionEnabled().then(setPillPermission).catch(() => undefined);
    window.electronAPI.getPillPermissionError().then(setPillPermissionError).catch(() => undefined);
    window.electronAPI.getTranscriptArchiveStatus().then(setTranscriptArchive).catch(() => undefined);
    window.electronAPI.getSessionAutoBackupEnabled().then(setAutoBackup).catch(() => undefined);
    window.electronAPI.getUpdateStatus().then((data: any) => {
      if (data) {
        setUpdateStatus(data.status);
        if (data.releaseName) setUpdateReleaseName(data.releaseName);
      }
    });
    window.electronAPI.onUpdateStatus((_event: any, data: any) => {
      setUpdateStatus(data.status);
      if (data.releaseName) setUpdateReleaseName(data.releaseName);
      // Clear timeout when we get a real response
      setUpdateTimer((prev) => { if (prev) clearTimeout(prev); return null; });
    });
  }, []);

  useEffect(() => {
    if (isOpen) {
      window.electronAPI.getLoginItemSettings().then((settings: any) => {
        setLaunchAtLogin(settings.openAtLogin);
      });
    }
  }, [isOpen]);

  // Allow parent to open Settings on a specific tab
  useEffect(() => {
    if (openToTab) {
      setSettingsTab(openToTab);
      setIsOpen(true);
      onOpenToTabConsumed?.();
    }
  }, [openToTab]);

  // Hand focus back to the parent when the panel closes. While open, the
  // Popup's focus trap holds focus inside the panel; the Settings button that
  // closes it keeps focus afterwards, and the switcher's click-to-refocus
  // skips it (it is part of the panel), so typing went nowhere until the user
  // clicked elsewhere. The timeout runs after any focus the trap returns on
  // deactivate, which it also defers with a 0ms timeout.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;
    // Opened: the keyboard starts on the current tab's button, so Tab and
    // arrows move through Settings rather than from the panel itself.
    if (!wasOpen && isOpen) {
      const t = setTimeout(() => {
        document
          .querySelector<HTMLElement>(`[data-settings-panel] [data-settings-tab="${settingsTab}"]`)
          ?.focus({ preventScroll: true });
      }, 50);
      return () => clearTimeout(t);
    }
    if (!wasOpen || isOpen || !onClosed) return;
    const timer = setTimeout(onClosed, 0);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const handleLaunchAtLoginChange = (checked: boolean) => {
    setLaunchAtLogin(checked);
    window.electronAPI.setLoginItemSettings(checked);
  };

  // macOS order and spelling (\u2303\u2325\u21E7\u2318, no "+"), the same as the header's.
  const acceleratorToDisplay = (acc: string): string => formatAccelerator(acc);

  const keyEventToAccelerator = (e: React.KeyboardEvent): string | null => {
    e.preventDefault();
    if (e.key === 'Escape') return null;

    const parts: string[] = [];
    if (e.metaKey) parts.push('Command');
    if (e.ctrlKey) parts.push('Control');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');

    if (parts.length === 0) return null;

    let key = e.key;
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(key)) return null;
    if (key.length === 1) key = key.toUpperCase();

    parts.push(key);
    return parts.join('+');
  };

  const handleShortcutKeyDown = async (e: React.KeyboardEvent) => {
    if (!editingShortcut) return;
    e.preventDefault();

    if (e.key === 'Escape') {
      // Resume the paused shortcut
      window.electronAPI.resumeShortcut(editingShortcut);
      setEditingShortcut(null);
      setShortcutError('');
      // The capture field unmounts: keep focus inside Settings, so the next
      // Esc reaches the panel and closes it.
      setTimeout(() => {
        document
          .querySelector<HTMLElement>('[data-settings-panel] [data-settings-tab="shortcuts"]')
          ?.focus({ preventScroll: true });
      }, 0);
      return;
    }

    // Skip if only modifier key pressed
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return;

    const parts: string[] = [];
    if (e.metaKey) parts.push('Command');
    if (e.ctrlKey) parts.push('Control');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');

    if (parts.length === 0) {
      setShortcutError('Need ⌘, ⌃, ⌥, or ⇧');
      return;
    }

    let key = e.key;
    if (key.length === 1) key = key.toUpperCase();
    parts.push(key);
    const accelerator = parts.join('+');

    const result = await window.electronAPI.setShortcut(editingShortcut, accelerator);
    if (result.success) {
      setShortcuts((prev) => ({ ...prev, [editingShortcut]: accelerator }));
      setEditingShortcut(null);
      setShortcutError('');
    } else {
      setShortcutError(result.error || 'Failed to set shortcut');
    }
  };

  const handleResetShortcuts = async () => {
    const defaults = await window.electronAPI.resetShortcuts();
    if (defaults) {
      setShortcuts(withShortcutDefaults(defaults));
    }
    setEditingShortcut(null);
    setShortcutError('');
  };

  const triggerUpdateCheck = () => {
    setUpdateStatus('checking');
    if (updateTimer) clearTimeout(updateTimer);
    const timer = setTimeout(() => setUpdateStatus('error'), 30000);
    setUpdateTimer(timer);
    window.electronAPI.checkForUpdate();
  };

  const shortcutRows = SHORTCUT_KEYS.map((key) => ({ key, label: SHORTCUT_LABELS[key] }));

  return (
    <Popup
      isOpen={isOpen}
      onClose={() => {}}
      placement="bottom-end"
      content={() => (
        <div
          data-settings-panel
          // Esc closes Settings first (focus goes back to the search box);
          // only the next Esc, from there, hides the window. A shortcut
          // being edited takes its own Esc (cancel) and keeps the panel.
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || editingShortcut) return;
            e.preventDefault();
            e.stopPropagation();
            setIsOpen(false);
          }}
          style={{
            width: 420,
            maxHeight: 560,
            overflowY: 'auto',
            overflowX: 'hidden',
            backgroundColor: SURFACE.panel,
            borderRadius: RADIUS.panel,
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)',
            border: `1px solid ${LINE.default}`,
          }}
        >
          <style>{`@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }`}</style>
          {/* Version + Update + Quit — compact top bar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 16px', borderBottom: `1px solid ${LINE.subtle}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <a
                href="https://github.com/grimmerk/codev/releases"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, textDecorationColor: SURFACE.hover }}
                title="View release notes"
              >v{appVersion}</a>
              {updateStatus === 'idle' && (
                <button
                  type="button"
                  onClick={triggerUpdateCheck}
                  style={{ ...UPDATE_ACTION_STYLE, color: ACCENT.text }}
                >
                  Check for update
                </button>
              )}
              {updateStatus === 'checking' && (
                <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Checking...</span>
              )}
              {updateStatus === 'downloading' && (
                <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>Downloading...</span>
              )}
              {updateStatus === 'ready' && (
                <button
                  type="button"
                  onClick={() => window.electronAPI.installUpdate()}
                  style={{ ...UPDATE_ACTION_STYLE, color: STATE.live.text, fontWeight: 600 }}
                >
                  {updateReleaseName ? `${updateReleaseName} ready — ` : ''}Install & Restart
                </button>
              )}
              {updateStatus === 'up-to-date' && (
                <button
                  type="button"
                  onClick={triggerUpdateCheck}
                  title="Up to date. Click to check again"
                  style={{ ...UPDATE_ACTION_STYLE, color: HINT_TEXT_COLOR }}
                >
                  Latest ↻
                </button>
              )}
              {updateStatus === 'error' && (
                <button
                  type="button"
                  onClick={triggerUpdateCheck}
                  style={{ ...UPDATE_ACTION_STYLE, color: STATE.danger.text }}
                >
                  Retry
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => closeAppClick()}
              title="Quit CodeV"
              style={{ ...buttonStyle('quiet'), color: STATE.danger.text, padding: '1px 6px' }}
            >
              Quit CodeV
            </button>
          </div>

          {/* Settings tabs */}
          <div style={{ display: 'flex', borderBottom: `1px solid ${LINE.subtle}`, padding: '0 16px' }}>
            {(['general', 'sessions', 'accounts', 'shortcuts', 'remote'] as const).map((tab) => (
              <button
                key={tab}
                data-settings-tab={tab}
                onClick={() => {
                  if (tab === settingsTab) return;
                  // Resume any paused shortcut when switching away from Shortcuts tab
                  if (editingShortcut) {
                    window.electronAPI.resumeShortcut(editingShortcut);
                    setEditingShortcut(null);
                    setShortcutError('');
                  }
                  setSettingsTab(tab);
                }}
                style={{
                  padding: '6px 12px',
                  fontSize: FONT.md,
                  border: 'none',
                  // No `outline: none`: a mouse click shows no ring
                  // (:focus-visible), and a keyboard user needs to see where
                  // focus is.
                  cursor: 'pointer',
                  backgroundColor: 'transparent',
                  color: settingsTab === tab ? THEME.primary : HINT_TEXT_COLOR,
                  borderBottom: settingsTab === tab ? `2px solid ${THEME.primary}` : '2px solid transparent',
                  transition: 'color 0.2s',
                  textTransform: 'capitalize' as const,
                }}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* General tab */}
          {settingsTab === 'general' && (
          <div style={{ padding: '4px 0' }}>
            <div style={rowStyle}>
              <span style={labelStyle}>Launch at Login</span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={launchAtLogin}
                  onChange={(e) => handleLaunchAtLoginChange(e.target.checked)}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: launchAtLogin ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: launchAtLogin ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            <div style={rowStyle}>
              <span style={labelStyle}>App Mode</span>
              <select
                value={appModeState}
                onChange={(e) => {
                  const mode = e.target.value;
                  setAppModeState(mode);
                  window.electronAPI.setAppMode(mode);
                }}
                style={selectStyle}
              >
                <option value="normal">Normal App</option>
                <option value="menubar">Menu Bar</option>
              </select>
            </div>
            <div style={rowStyle}>
              <span style={labelStyle}>Left-Click <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(tray)</span></span>
              <select
                value={leftClickBehavior}
                onChange={(e) => {
                  const behavior = e.target.value;
                  setLeftClickBehavior(behavior);
                  window.electronAPI.setLeftClickBehavior(behavior);
                }}
                style={selectStyle}
              >
                <option value="switcher_window">Quick Switcher</option>
                <option value="ai_assistant">AI Insight Chat</option>
                <option value="pure_chat">AI Smart Chat</option>
              </select>
            </div>
            <div style={rowStyle}>
              <span style={labelStyle}>Default Tab</span>
              <select
                value={defaultSwitcherMode}
                onChange={(e) => {
                  const mode = e.target.value;
                  setDefaultSwitcherMode(mode);
                  window.electronAPI.setDefaultSwitcherMode(mode);
                }}
                style={selectStyle}
              >
                <option value="projects">Projects</option>
                <option value="sessions">Sessions</option>
                <option value="terminal">Terminal</option>
              </select>
            </div>
            <div style={rowStyle}>
              <span style={labelStyle} title="Hidden: no Projects button in the header, and Tab / ⌃Tab pass it by. ⌘1 and the palette's Go to Projects still open it.">
                Projects Tab
              </span>
              <select
                value={showProjectsTab ? 'shown' : 'hidden'}
                onChange={(e) => {
                  const show = e.target.value === 'shown';
                  setShowProjectsTabSetting(show);
                  try {
                    localStorage.setItem(SHOW_PROJECTS_TAB_KEY, show ? '1' : '0');
                  } catch {
                    // Best effort, like the switcher's own chips.
                  }
                  window.dispatchEvent(new CustomEvent(SHOW_PROJECTS_TAB_EVENT, { detail: show }));
                }}
                style={selectStyle}
              >
                <option value="shown">Shown</option>
                <option value="hidden">Hidden</option>
              </select>
            </div>
            <div style={{ ...rowStyle, gap: '8px' }}>
              <span style={labelStyle}>Working Dir <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(projects/term)</span></span>
                <div style={{ color: TEXT.secondary, fontSize: FONT.md, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, textAlign: 'right' }}>
                  {workingFolderPath || 'None'}
                </div>
                <button
                  onClick={() => openFolderSelector()}
                  style={{ backgroundColor: 'transparent', border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.control, padding: '2px 6px', cursor: 'pointer', fontSize: FONT.md, color: THEME.text.primary, flexShrink: 0 }}
                  title="Change Folder"
                >
                  📁
                </button>
            </div>
            <div style={rowStyle}>
              <span style={labelStyle}>Launch Terminal <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(projects/sessions)</span></span>
              <select
                value={sessionTerminalApp}
                onChange={(e) => {
                  const app = e.target.value;
                  setSessionTerminalApp(app);
                  window.electronAPI.setSessionTerminalApp(app);
                }}
                style={selectStyle}
              >
                <option value="iterm2">iTerm2</option>
                <option value="terminal">Terminal.app</option>
                <option value="ghostty">Ghostty</option>
                <option value="cmux">cmux</option>
                <option value="vscode">VS Code</option>
              </select>
            </div>
            {(sessionTerminalApp === 'iterm2' || sessionTerminalApp === 'terminal' || sessionTerminalApp === 'ghostty') && (
              <div style={rowStyle}>
                <span style={{ ...labelStyle, paddingLeft: '12px', fontSize: FONT.heading, color: TEXT.secondary }}>{'\u21B3'} Open In</span>
                <select
                  value={sessionTerminalMode}
                  onChange={(e) => {
                    const mode = e.target.value;
                    setSessionTerminalMode(mode);
                    window.electronAPI.setSessionTerminalMode(mode);
                  }}
                  style={selectStyle}
                >
                  <option value="tab">New Tab</option>
                  <option value="window">New Window</option>
                </select>
              </div>
            )}
            <div style={{ ...rowStyle, gap: '6px' }}>
              <span style={labelStyle}>IDE <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(projects)</span></span>
              <select
                value={idePreference}
                onChange={(e) => {
                  const ide = e.target.value;
                  setIdePreference(ide);
                  window.electronAPI.notifyIDEPreferenceChanged(ide);
                  if (isMASBuild) {
                    window.electronAPI.checkIDEDataAccess(ide).then((granted: boolean) => {
                      setIdeDataAccessGranted(granted);
                    });
                  }
                }}
                style={selectStyle}
              >
                <option value="VSCode">VS Code</option>
                <option value="Cursor">Cursor</option>
              </select>
              {isMASBuild && (
                <button
                  onClick={() => window.electronAPI.openIDEDataSelector(idePreference)}
                  style={{
                    backgroundColor: ideDataAccessGranted ? STATE.live.line : THEME.primary,
                    color: 'white',
                    border: 'none',
                    borderRadius: RADIUS.chip,
                    padding: '3px 6px',
                    fontSize: FONT.xs,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {ideDataAccessGranted ? '✓' : 'Grant'}
                </button>
              )}
            </div>
          </div>
          )}

          {/* Sessions tab */}
          {settingsTab === 'sessions' && (
          <div style={{ padding: '4px 0' }}>
            <div style={rowStyle}>
              <span
                style={labelStyle}
                title="Compact: one line per row; the preview lines below open on the row you select with the keyboard, on a session waiting for you, and on every row while searching. Comfortable: every row shows them."
              >
                Rows
              </span>
              <select
                value={rowDensity}
                onChange={(e) => {
                  const value: RowDensity = e.target.value === 'comfortable' ? 'comfortable' : 'compact';
                  setRowDensitySetting(value);
                  try {
                    localStorage.setItem(ROW_DENSITY_KEY, value);
                  } catch {
                    // Best effort, like the switcher's own chips.
                  }
                  window.dispatchEvent(new CustomEvent(ROW_DENSITY_EVENT, { detail: value }));
                }}
                style={selectStyle}
              >
                <option value="compact">Compact — preview on the selected row</option>
                <option value="comfortable">Comfortable — preview on every row</option>
              </select>
            </div>
            <div style={{ padding: '4px 16px 0', fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
              Session Preview — the lines under each row's title
            </div>
            <div style={rowStyle}>
              <span style={labelStyle} title="Which of the session's user prompts each row shows under its title. None hides the prompt line.">User prompt</span>
              <select
                value={sessionPreview.userPrompt}
                onChange={(e) => {
                  const val = e.target.value as UserPromptPreview;
                  setSessionPreview((p) => ({ ...p, userPrompt: val }));
                  window.electronAPI.setSessionPreviewUserPrompt(val);
                  if (saveCallback) saveCallback('sessionPreviewUserPrompt', val);
                }}
                style={selectStyle}
              >
                <option value="none">None</option>
                <option value="first">First</option>
                <option value="last">Last</option>
                <option value="both">First + Last</option>
              </select>
            </div>
            <div style={rowStyle}>
              <span style={labelStyle} title="Show the session's last assistant reply (◀ blue text) under each row. A saved list's recap line is not affected.">Last assistant reply</span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  aria-label="Last assistant reply"
                  checked={sessionPreview.assistantReply}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setSessionPreview((p) => ({ ...p, assistantReply: on }));
                    window.electronAPI.setSessionPreviewAssistantReply(on);
                    if (saveCallback) saveCallback('sessionPreviewAssistantReply', on);
                  }}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: sessionPreview.assistantReply ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: sessionPreview.assistantReply ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
              None + off shows the title only. A search still shows the line it matched.
            </div>
            <div style={rowStyle}>
              <span style={labelStyle} title="Uses Claude Code hooks to detect session state">Session Status <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>(hooks)</span></span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={sessionStatusHooks}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setSessionStatusHooks(enabled);
                    window.electronAPI.setSessionStatusHooksEnabled(enabled);
                    setHookHealthNote(null);
                    // The toggle installs or removes in the background (a
                    // one-way message); look again once that has run.
                    setTimeout(refreshHookHealth, 600);
                  }}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: sessionStatusHooks ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: sessionStatusHooks ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            {sessionStatusHooks && hookHealth && (() => {
              const view = hookHealthView(hookHealth);
              return (
                <div style={{ padding: '0 16px 6px', fontSize: FONT.sm }}>
                  {view.lines.map((line) => (
                    <div
                      key={line}
                      style={{ color: view.tone === 'ok' ? STATE.live.text : STATE.pin.text, overflowWrap: 'anywhere' }}
                    >
                      {line}
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '4px' }}>
                    <button
                      style={{
                        ...smallButtonStyle,
                        whiteSpace: 'nowrap',
                        opacity: view.reinstall.enabled && !hookHealthBusy ? 1 : 0.5,
                        cursor: view.reinstall.enabled && !hookHealthBusy ? 'pointer' : 'default',
                      }}
                      title={
                        view.reinstall.why ||
                        'Write the hook script again and register it in every account\'s settings.json, as CodeV does at start'
                      }
                      disabled={!view.reinstall.enabled || hookHealthBusy}
                      onClick={reinstallHook}
                    >
                      Reinstall
                    </button>
                    <button
                      style={{ ...smallButtonStyle, whiteSpace: 'nowrap' }}
                      title="Read the hook script and each settings.json again"
                      disabled={hookHealthBusy}
                      onClick={() => {
                        setHookHealthNote(null);
                        refreshHookHealth();
                      }}
                    >
                      Check again
                    </button>
                    {(hookHealthNote || view.reinstall.why) && (
                      <span style={{ color: HINT_TEXT_COLOR }}>{hookHealthNote || view.reinstall.why}</span>
                    )}
                  </div>
                </div>
              );
            })()}
            <div style={rowStyle}>
              <span
                style={labelStyle}
                title="A small pill at the top of the screen (under the notch) while a running session waits for you. Click it to switch to that session; hover to list them."
              >
                Notch pill when a session needs you
              </span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={notchPill}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setNotchPill(enabled);
                    window.electronAPI.setNotchPillEnabled(enabled);
                  }}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: notchPill ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: notchPill ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
              Needs Session Status on. Click switches to the newest waiting session; hover lists them.
            </div>
            <div style={{ ...rowStyle, opacity: notchPill ? 1 : 0.5 }}>
              <span
                style={labelStyle}
                title="Installs a PermissionRequest hook in each account's settings.json. The pill then shows a permission prompt — the session, the tool and its input — with Allow and Deny. Nothing is approved without a click: after 110 s, or when you answer in the terminal, the terminal prompt decides as usual."
              >
                Answer permission prompts from the pill
              </span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: notchPill ? 'pointer' : 'default',
                }}
              >
                <input
                  type="checkbox"
                  checked={pillPermission}
                  disabled={!notchPill}
                  aria-label="Answer permission prompts from the pill"
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setPillPermission(enabled);
                    setPillPermissionError('');
                    window.electronAPI
                      .setPillPermissionEnabled(enabled)
                      .then((r) => setPillPermissionError(r?.ok ? '' : r?.error || 'failed'))
                      .catch((err: Error) => setPillPermissionError(err?.message || 'failed'));
                  }}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: pillPermission && notchPill ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: pillPermission && notchPill ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
              {notchPill
                ? 'Allow / Deny on the pill, for background sessions too. No click within 110 s: the terminal asks as usual.'
                : 'Needs the notch pill on.'}
              {pillPermissionError ? ` Could not apply: ${pillPermissionError}` : ''}
            </div>
            <div style={rowStyle}>
              <span
                style={labelStyle}
                title="Claude Code deletes transcripts older than cleanupPeriodDays (its settings.json); after that a session cannot be resumed or read"
              >
                Keep a compressed archive of transcripts
              </span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={!!transcriptArchive?.enabled}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setTranscriptArchive((p) => (p ? { ...p, enabled } : p));
                    window.electronAPI
                      .setTranscriptArchiveEnabled(enabled)
                      .then(setTranscriptArchive)
                      .catch(() => undefined);
                  }}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: transcriptArchive?.enabled ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: transcriptArchive?.enabled ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
              Copies every transcript idle for 7+ days into ~/.config/codev/transcript-archive, zstd-compressed
              (about a fifth of the original size), so a session can still be resumed and read after Claude Code
              deletes it. The archive only grows: plan on roughly 1 GB per 4.5 GB of transcripts.
              {transcriptArchive?.lastRun &&
                ` Last run: ${transcriptArchive.lastRun.archived} copied, ${(
                  transcriptArchive.lastRun.totalArchiveBytes / 1048576
                ).toFixed(0)} MB in the archive${transcriptArchive.lastRun.failed ? `, ${transcriptArchive.lastRun.failed} failed` : ''}.`}
              {transcriptArchive?.running && ' Archiving now…'}
            </div>
            <div style={rowStyle}>
              <span
                style={labelStyle}
                title="A saved list of the sessions running now, written when that set changes, every 15 minutes and on quit"
              >
                Auto-backup the running sessions
              </span>
              <label
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  width: '40px',
                  height: '22px',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  aria-label="Auto-backup the running sessions"
                  checked={autoBackup}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setAutoBackup(enabled);
                    // A failed save leaves CodeV on the old value: show it.
                    window.electronAPI
                      .setSessionAutoBackupEnabled(enabled)
                      .then(setAutoBackup)
                      .catch(() => setAutoBackup(!enabled));
                  }}
                  style={{ opacity: 0, width: 0, height: 0 }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: autoBackup ? THEME.primary : LINE.strong,
                    borderRadius: RADIUS.round,
                    transition: 'background-color 0.2s',
                  }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: autoBackup ? '20px' : '2px',
                    width: '18px',
                    height: '18px',
                    backgroundColor: TEXT.bright,
                    borderRadius: '50%',
                    transition: 'left 0.2s',
                  }}
                />
              </label>
            </div>
            <div style={{ padding: '0 16px 2px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
              Saves the running sessions (both accounts, background ones too) as a list under Sessions → 🗂 →
              Auto backups, a minute after the set changes, every 15 minutes and when CodeV quits. An unchanged set
              is not saved again; the newest 10 are kept. Open one to reopen what was running after a crash or a
              reboot; "keep" turns it into a saved list. Backups are kept in their own file, so an older CodeV build
              still edits your saved lists.
            </div>
          </div>
          )}

          {/* Accounts tab */}
          {settingsTab === 'accounts' && (
          <div style={{ padding: '4px 0' }}>
            <div
              style={{
                padding: '2px 16px 6px',
                fontSize: FONT.sm,
                color: THEME.text.secondary,
              }}
            >
              Claude Code (Anthropic) accounts — each launches claude with its
              own config dir. Names are renameable labels; folders never move.
            </div>
            {accountsReadOnly && (
              <div style={{ padding: '0 16px 6px', fontSize: FONT.sm, color: STATE.warn.text }}>
                {accountsLockTip}.
              </div>
            )}
            {/* Only after a successful load — avoids flashing while the IPC
                call is in flight and contradicting an error message. */}
            {accountsLoaded && !accountsError && accounts.length === 0 && (
              <div
                style={{
                  padding: '4px 16px',
                  fontSize: FONT.md,
                  color: THEME.text.secondary,
                }}
              >
                No accounts registered yet — your existing ~/.claude login stays
                the default. Add a second account below to go multi-account;
                your existing login is registered at the same time, with the
                name you set below.
              </div>
            )}
            {accounts.map((a) => (
              <Fragment key={a.label}>
              <div style={rowStyle}>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={labelStyle} title={`Config dir: ${a.dir}`}>
                    {a.label}
                    {a.isCurrentDefault && (
                      <span style={{ color: THEME.primary, fontSize: FONT.sm, marginLeft: '6px' }}>
                        default
                      </span>
                    )}
                  </span>
                  <span style={{ fontSize: FONT.sm, color: THEME.text.secondary }}>
                    {a.loggedIn
                      ? `${a.email || 'logged in'} — launch: ${
                          a.isCurrentDefault
                            ? `claude (or claude ${a.label})`
                            : `claude ${a.label}`
                        }`
                      : `not logged in — log in & launch: claude ${a.label}`}
                    {/* Name and folder can diverge (rename never moves
                        folders) — surface the folder when they do. */}
                    {!a.dir.endsWith(`/.claude-${a.label}`) && (
                      <span style={{ color: HINT_TEXT_COLOR }}>
                        {` · folder: ${a.dir.replace(/^\/Users\/[^/]+/, '~')}`}
                      </span>
                    )}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  {renamingLabel === a.label ? (
                    <>
                      <input
                        value={renameInput}
                        onChange={(e) => setRenameInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            handleRenameAccount(a.label, renameInput.trim());
                          } else if (e.key === 'Escape') {
                            // Cancels the rename only: the panel's own Esc
                            // (close Settings) must not see this one.
                            e.preventDefault();
                            e.stopPropagation();
                            setRenamingLabel(null);
                            // The field unmounts: keep focus inside Settings,
                            // so the next Esc reaches the panel.
                            setTimeout(() => {
                              document
                                .querySelector<HTMLElement>('[data-settings-panel] [data-settings-tab="accounts"]')
                                ?.focus({ preventScroll: true });
                            }, 0);
                          }
                        }}
                        autoFocus
                        style={{ ...selectStyle, cursor: 'text', width: '110px' }}
                      />
                      <button
                        style={smallButtonStyle}
                        onClick={() => handleRenameAccount(a.label, renameInput.trim())}
                        disabled={accountsLocked}
                        title={accountsReadOnly ? accountsLockTip : undefined}
                      >
                        Save
                      </button>
                      <button
                        style={smallButtonStyle}
                        onClick={() => setRenamingLabel(null)}
                        disabled={accountsLocked}
                        title={accountsReadOnly ? accountsLockTip : undefined}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      {!a.isAnchor && (
                        <button
                          style={{
                            ...smallButtonStyle,
                            color:
                              sharingLabel === a.label
                                ? THEME.primary
                                : smallButtonStyle.color,
                          }}
                          onClick={() => toggleSharing(a.label)}
                          disabled={accountsBusy}
                          title="Share the anchor's CLAUDE.md / skills / commands with this account"
                        >
                              Sharing {sharingLabel === a.label ? '▾' : '▸'}
                        </button>
                      )}
                      <button
                        style={smallButtonStyle}
                        onClick={() => {
                          setRenamingLabel(a.label);
                          setRenameInput(a.label);
                        }}
                        disabled={accountsLocked}
                        title={accountsReadOnly ? accountsLockTip : "Rename the label — the folder never moves"}
                      >
                        Rename
                      </button>
                      {!a.isCurrentDefault && (
                        <button
                          style={smallButtonStyle}
                          onClick={() => handleSetDefaultAccount(a.label)}
                          disabled={accountsLocked}
                          title={accountsReadOnly ? accountsLockTip : "Make bare `claude` resolve to this account"}
                        >
                          Set default
                        </button>
                      )}
                      {!a.isAnchor && (
                        <button
                          style={{ ...smallButtonStyle, color: THEME.button.warning }}
                          onClick={() => handleRemoveAccount(a.label)}
                          disabled={accountsLocked}
                          title={accountsReadOnly ? accountsLockTip : "Unregister only — folder, login & sessions stay on disk; re-add the same name to reattach"}
                        >
                          Remove
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {sharingLabel === a.label && (
                <div style={{ padding: '0 16px 8px 28px' }}>
                  <div
                    style={{
                      fontSize: FONT.sm,
                      color: THEME.text.secondary,
                      paddingBottom: '4px',
                    }}
                  >
                    Share from the anchor (~/.claude) — Link stays in sync;
                    Copy is an independent fork
                  </div>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '6px',
                      fontSize: FONT.sm,
                      // The panel sets no colour, so an unstyled label inherits
                      // the platform default — black on this dark background.
                      color: THEME.text.primary,
                      padding: '2px 0 8px',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={!!a.shareMemoryWithAnchor}
                      disabled={accountsLocked}
                      title={accountsReadOnly ? accountsLockTip : undefined}
                      onChange={(e) =>
                        setShareMemory(a.label, e.target.checked)
                      }
                      style={{ marginTop: '2px' }}
                    />
                    <span>
                      Memory: share with the anchor, per project
                      {memoryNotAppliedLabels(shellFile.now).has(a.label) && (
                        <span
                          style={{
                            color: THEME.button.warning,
                            display: 'block',
                          }}
                        >
                          Not applied: ~/.config/codev/accounts.sh on disk has
                          no memory redirect for "{a.label}" (another CodeV
                          build wrote it). See the note under Shell
                          integration.
                        </span>
                      )}
                      <span
                        style={{ color: THEME.text.secondary, display: 'block' }}
                      >
                        Auto-memory is per project, and each account keeps its
                        own. This points "{a.label}" at the anchor's copy for
                        whichever repository a session starts in, so one
                        repository has one memory. Session transcripts stay
                        with this account. A session started outside CodeV and
                        outside the <code>claude {a.label}</code> launcher — a
                        bare <code>CLAUDE_CONFIG_DIR=… claude</code>, or the
                        IDE extension — keeps using this account's own memory
                        for that session; nothing breaks, it just does not see
                        the shared one.
                      </span>
                    </span>
                  </label>
                  {!shareStatus && (
                    <div style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
                      Loading…
                    </div>
                  )}
                  {shareStatus &&
                    (['claude-md', 'skills', 'commands'] as const).map(
                      (item) => {
                        const st = shareStatus[item];
                        if (!st) return null;
                        const tilde = (p: string) =>
                          p.replace(/^\/Users\/[^/]+/, '~');
                        const desc =
                          st.state.kind === 'linked'
                            ? `linked → ${tilde(st.state.to || '')}`
                            : st.state.kind === 'broken-link'
                              ? 'BROKEN link'
                              : st.state.kind === 'mixed'
                                ? `mixed (${st.state.linked?.length ?? 0} linked, ${st.state.own?.length ?? 0} own)`
                                : st.state.kind === 'own'
                                  ? 'own (not shared)'
                                  : 'none';
                        return (
                          <div
                            key={item}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '3px 0',
                            }}
                          >
                            <span style={{ fontSize: FONT.md, color: TEXT.body }}>
                              {item}
                              <span
                                style={{
                                  color: HINT_TEXT_COLOR,
                                  marginLeft: '8px',
                                  fontSize: FONT.sm,
                                }}
                              >
                                {desc}
                              </span>
                            </span>
                            <span style={{ display: 'flex', gap: '6px' }}>
                              {(st.state.kind === 'none' ||
                                st.state.kind === 'own') && (
                                <>
                                  <button
                                    style={smallButtonStyle}
                                    onClick={() =>
                                      handleShare(a.label, item, 'link')
                                    }
                                    disabled={accountsLocked}
                                    title={accountsReadOnly ? accountsLockTip : "Symlink to the anchor's copy (stays in sync; existing content is backed up first)"}
                                  >
                                    Link
                                  </button>
                                  <button
                                    style={smallButtonStyle}
                                    onClick={() =>
                                      handleShare(a.label, item, 'copy')
                                    }
                                    disabled={accountsLocked}
                                    title={accountsReadOnly ? accountsLockTip : "Copy the anchor's version as an independent fork"}
                                  >
                                    Copy
                                  </button>
                                </>
                              )}
                              {(st.state.kind === 'linked' ||
                                st.state.kind === 'broken-link') && (
                                <>
                                  <button
                                    style={smallButtonStyle}
                                    onClick={() =>
                                      handleUnshare(a.label, item, {})
                                    }
                                    disabled={accountsLocked}
                                    title={accountsReadOnly ? accountsLockTip : "Remove the link — the anchor's copy is untouched"}
                                  >
                                    Unlink
                                  </button>
                                  {st.backups.length > 0 && (
                                    <button
                                      style={smallButtonStyle}
                                      onClick={() =>
                                        handleUnshare(a.label, item, {
                                          restoreBackup: true,
                                        })
                                      }
                                      disabled={accountsLocked}
                                      title={accountsReadOnly ? accountsLockTip : "Remove the link AND restore the content this account had before sharing"}
                                    >
                                      Unlink & restore
                                    </button>
                                  )}
                                </>
                              )}
                              {st.state.kind === 'mixed' && (
                                <span
                                  style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}
                                >
                                  per-entry — manage via codev account share
                                  --entry
                                </span>
                              )}
                            </span>
                          </div>
                        );
                      },
                    )}
                  {shareStatus && (
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '3px 0',
                      }}
                    >
                      <span style={{ fontSize: FONT.md, color: TEXT.body }}>
                        settings
                        <span
                          style={{
                            color: HINT_TEXT_COLOR,
                            marginLeft: '8px',
                            fontSize: FONT.sm,
                          }}
                        >
                          copy a key from the anchor (one-time)
                        </span>
                      </span>
                      <span style={{ display: 'flex', gap: '6px' }}>
                        {syncableKeys.map((k) => (
                          <button
                            key={k}
                            style={smallButtonStyle}
                            onClick={() => handleSyncSetting(a.label, k)}
                            disabled={accountsLocked}
                            title={accountsReadOnly ? accountsLockTip : `Copy the anchor's ${k} into this account's settings.json`}
                          >
                            {k}
                          </button>
                        ))}
                      </span>
                    </div>
                  )}
                </div>
              )}
              </Fragment>
            ))}

            {accountsLoaded && accounts.length === 0 && (
              <div style={rowStyle}>
                <span style={{ fontSize: FONT.md, color: THEME.text.secondary }}>
                  …and your existing ~/.claude login will be named
                </span>
                <input
                  value={anchorNameInput}
                  onChange={(e) => setAnchorNameInput(e.target.value)}
                  placeholder="main"
                  disabled={accountsLocked}
                  title={accountsReadOnly ? accountsLockTip : undefined}
                  style={{ ...selectStyle, cursor: 'text', width: '110px' }}
                />
              </div>
            )}
            <div style={rowStyle}>
              <input
                value={newAccountLabel}
                onChange={(e) => setNewAccountLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddAccount();
                }}
                placeholder="account name (e.g. work)"
                style={{ ...selectStyle, cursor: 'text', width: '170px' }}
              />
              <button
                style={smallButtonStyle}
                onClick={handleAddAccount}
                disabled={accountsLocked}
                title={accountsReadOnly ? accountsLockTip : undefined}
              >
                Add account
              </button>
            </div>
            <div style={{ padding: '0 16px 4px', fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
              Add creates or attaches the folder ~/.claude-&lt;name&gt; — to
              attach an existing custom folder: codev account add &lt;name&gt;
              --dir &lt;folder&gt;
            </div>

            <div style={rowStyle}>
              <span style={labelStyle}>Shell integration (~/.zshrc)</span>
              <button
                style={smallButtonStyle}
                onClick={handleAccountsShellToggle}
                disabled={accountsLocked}
                title={accountsReadOnly ? accountsLockTip : undefined}
              >
                {accountsShellInstalled ? 'Uninstall' : 'Install'}
              </button>
            </div>

            {(() => {
              const n = shellFileNotice(
                shellFile.now,
                shellFile.atLaunch,
                shellFile.managed,
              );
              if (!n) return null;
              return (
                <div
                  style={{
                    padding: '4px 16px',
                    fontSize: FONT.sm,
                    color:
                      n.level === 'warning'
                        ? THEME.button.warning
                        : THEME.text.secondary,
                  }}
                >
                  {n.text}
                  {n.offerRewrite && (
                    <button
                      style={{ ...smallButtonStyle, marginLeft: '8px' }}
                      disabled={accountsBusy}
                      onClick={() =>
                        runAccountOp(async () => {
                          const r =
                            await window.electronAPI.regenerateAccountsSh();
                          if (!r.ok) {
                            setAccountsNotice('');
                            setAccountsError(
                              r.error || 'Failed to rewrite accounts.sh',
                            );
                            return;
                          }
                          await refreshAccounts();
                          setAccountsNotice(
                            'Rewrote ~/.config/codev/accounts.sh — open a new terminal tab for it to take effect.',
                          );
                        })
                      }
                    >
                      Rewrite accounts.sh
                    </button>
                  )}
                </div>
              );
            })()}
            {accountsLoaded && (
              <CodexAccountsSettings
                claudeLabels={accounts.map((a) => a.label)}
                locked={accountsLocked}
                lockTip={accountsLockTip}
              />
            )}
            {(accountsError || accountsNotice) && (
              <div
                style={{
                  padding: '4px 16px',
                  fontSize: FONT.sm,
                  color: accountsError ? THEME.button.warning : THEME.text.folder,
                }}
              >
                {accountsError || accountsNotice}
              </div>
            )}
            <div style={{ padding: '4px 16px', fontSize: FONT.sm, color: THEME.text.secondary }}>
              Registry: ~/.config/codev/accounts.json
              {accounts.length > 0 &&
                (accountsShellInstalled
                  ? ` — launch any account above by its name: claude ${exampleAccountLabel} and claude-${exampleAccountLabel} are equivalent`
                  : ' — install Shell integration above to launch accounts by name from the terminal')}
            </div>
          </div>
          )}

          {/* Remote access tab */}
          {settingsTab === 'remote' && <RemoteAccessSettings />}

          {/* Shortcuts tab */}
          {settingsTab === 'shortcuts' && (
          <div style={{ padding: '10px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <span style={{ fontSize: FONT.heading, fontWeight: 600, color: THEME.text.secondary }}>Global Shortcuts</span>
              {/* Review P12: real buttons, so they are in the tab order and
                  answer Enter / Space. A mouse press keeps focus where it
                  was, as the plain text did. */}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleResetShortcuts}
                title="Reset every global shortcut to its default"
                style={{ ...buttonStyle('quiet'), padding: '0 4px' }}
              >
                Reset
              </button>
            </div>
            {shortcutRows.map((row) => (
              <div
                key={row.key}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '3px 0',
                  gap: '8px',
                }}
              >
                {editingShortcut === row.key ? (
                  <div
                    tabIndex={0}
                    onKeyDown={handleShortcutKeyDown}
                    ref={(el) => el?.focus()}
                    style={{
                      fontSize: FONT.md,
                      fontFamily: 'monospace',
                      color: shortcutError ? STATE.danger.text : THEME.primary,
                      backgroundColor: SURFACE.control,
                      border: `1px solid ${shortcutError ? STATE.danger.line : THEME.primary}`,
                      borderRadius: RADIUS.chip,
                      padding: '2px 6px',
                      minWidth: '90px',
                      textAlign: 'center',
                      outline: 'none',
                      animation: shortcutError ? 'none' : 'pulse 1.5s infinite',
                    }}
                  >
                    {shortcutError || 'Press keys...'}
                  </div>
                ) : (
                  <span style={{ fontSize: FONT.md, color: THEME.text.secondary, minWidth: '52px' }}>
                    {acceleratorToDisplay(shortcuts[row.key as keyof typeof shortcuts])}
                  </span>
                )}
                <span style={{ fontSize: FONT.md, color: THEME.text.secondary, flex: 1 }}>{row.label}</span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (editingShortcut === row.key) {
                      window.electronAPI.resumeShortcut(row.key);
                      setEditingShortcut(null);
                      setShortcutError('');
                    } else {
                      if (editingShortcut) {
                        window.electronAPI.resumeShortcut(editingShortcut);
                      }
                      window.electronAPI.pauseShortcut(row.key);
                      setEditingShortcut(row.key);
                      setShortcutError('');
                    }
                  }}
                  style={{ ...buttonStyle('quiet'), color: editingShortcut === row.key ? STATE.danger.text : ACCENT.text, padding: '0 4px', flexShrink: 0 }}
                >
                  {editingShortcut === row.key ? 'Cancel' : 'Edit'}
                </button>
              </div>
            ))}
            {/* Every in-app key, one table per place it works. Keys are
                written the macOS way (⌃⌥⇧⌘, no "+"), in the UI font: in the
                monospace font ⌘+O read as ⌘+0. */}
            {KEY_SECTIONS.map((section, i) => (
              <div
                key={section.title}
                style={{ borderTop: `1px solid ${LINE.subtle}`, marginTop: i === 0 ? '8px' : '6px', paddingTop: '6px' }}
              >
                <span style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
                  {section.title} {section.where && <span style={{ color: HINT_TEXT_COLOR }}>({section.where})</span>}
                </span>
                {section.rows.map((row) => (
                  <div key={row.keys} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '1px 0' }}>
                    <span style={{ fontSize: FONT.sm, color: TEXT.muted, whiteSpace: 'nowrap' }}>{row.keys}</span>
                    <span style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, textAlign: 'right' }}>{row.label}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
          )}

        </div>
      )}
      trigger={(triggerProps) => (
        <div style={{ position: 'relative', display: 'inline-block' }}>
          <Button
            {...triggerProps}
            data-settings-panel
            appearance="subtle"
            isSelected={isOpen}
            onClick={() => {
              if (openCallback) {
                openCallback();
              }
              setIsOpen(!isOpen);
            }}
            aria-label="Settings"
            style={{
              // Review P11: a control the height of the tabs, not the
              // heaviest thing in the header. Filled only while open.
              backgroundColor: isOpen ? ACCENT.base : 'transparent',
              border: `1px solid ${isOpen ? ACCENT.base : LINE.default}`,
              fontSize: FONT.md,
              fontWeight: isOpen ? 600 : 'normal',
              color: isOpen ? TEXT.onAccent : TEXT.secondary,
              padding: '5px 10px',
              height: 'auto',
              borderRadius: RADIUS.panel,
              transition: 'background-color 0.15s',
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              lineHeight: '16px',
            }}
          >
            <span aria-hidden="true" style={{ fontSize: FONT.lg, lineHeight: '14px', marginRight: '5px', color: isOpen ? TEXT.onAccent : TEXT.secondary }}>⚙</span>
            <span style={{ color: isOpen ? TEXT.onAccent : TEXT.secondary }}>Settings</span>
          </Button>
          {updateStatus === 'ready' && !isOpen && (
            <span
              style={{
                position: 'absolute',
                top: '-2px',
                right: '-2px',
                width: '8px',
                height: '8px',
                backgroundColor: STATE.live.line,
                borderRadius: '50%',
                border: `1.5px solid ${SURFACE.base}`,
              }}
            />
          )}
        </div>
      )}
    />
  );
};

export default PopupDefaultExample;
