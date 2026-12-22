/**
 * The Claude Code accounts of Settings → Accounts: the registry as last
 * read, the sharing panel, and every operation on them (one at a time).
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect, useRef, useState } from 'react';
import { ShellFileCheck } from '../accounts-sh-notice';

/** What the hook reads from PopupDefaultExample, as values of the current render. */
interface AccountsContext {
  isOpen: boolean;
  settingsTab: 'general' | 'sessions' | 'accounts' | 'shortcuts' | 'remote';
}

export const useAccounts = ({ isOpen, settingsTab }: AccountsContext) => {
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

  return {
    accounts,
    accountsLoaded,
    accountsShellInstalled,
    shellFile,
    accountsError,
    setAccountsError,
    accountsNotice,
    setAccountsNotice,
    newAccountLabel,
    setNewAccountLabel,
    anchorNameInput,
    setAnchorNameInput,
    renamingLabel,
    setRenamingLabel,
    renameInput,
    setRenameInput,
    sharingLabel,
    shareStatus,
    syncableKeys,
    accountsBusy,
    accountsReadOnly,
    accountsLocked,
    accountsLockTip,
    exampleAccountLabel,
    refreshAccounts,
    runAccountOp,
    handleAddAccount,
    handleRemoveAccount,
    handleRenameAccount,
    setShareMemory,
    toggleSharing,
    handleShare,
    handleUnshare,
    handleSyncSetting,
    handleSetDefaultAccount,
    handleAccountsShellToggle,
  };
};
