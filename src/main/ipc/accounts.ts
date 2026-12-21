/**
 * Settings → Accounts: Codex accounts, and removing, renaming, sharing and
 * syncing Claude Code accounts.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import { invalidateAccountsCache } from '../../accounts';
import * as accountManager from '../../cli/account-manager';
import * as shareManager from '../../cli/share-manager';

/** What main.ts passes in: constants it never reassigns. */
export interface AccountsIpcDeps {
  codexAccountOp: (
    op: () => void,
  ) => { ok: boolean; error?: undefined } | { ok: boolean; error: string };
  INSTANCE_NAME: string;
  refuseInTestInstance: (what: string) => { ok: false; error: string };
  syncAccountsAppPath: () => void;
}

export const registerAccountsIpc = (deps: AccountsIpcDeps): void => {
  const { codexAccountOp, INSTANCE_NAME, refuseInTestInstance, syncAccountsAppPath } = deps;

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
};
