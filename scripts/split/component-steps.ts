/**
 * What each step of `split-component.ts` moves (docs/refactor-split-plan.md
 * §7). A step runs once, on the commit before it; `--verify <that commit>`
 * proves the result afterwards.
 */
import type { Step } from './split-component';

const POPUP = { source: 'src/popup.tsx', component: 'PopupDefaultExample' };
/** A unique piece of the popup's mount-once effect, still there in every step. */
const MOUNT = 'window.electronAPI.getPillPermissionEnabled()';

export const STEPS: Record<string, Step> = {
  'settings-shortcuts': {
    ...POPUP,
    units: [
      {
        kind: 'hook',
        file: 'src/settings/use-app-update.ts',
        name: 'useAppUpdate',
        purpose:
          "The running version and the state of the auto-update: read once, then\nfollowed through the main process's update events.",
        ctx: [],
        moves: [
          'appVersion',
          'updateStatus',
          'updateReleaseName',
          'updateTimer',
          'triggerUpdateCheck',
        ],
        mount: {
          effect: MOUNT,
          statements: [
            'getAppVersion()',
            'getUpdateStatus()',
            'onUpdateStatus(',
          ],
        },
        as: 'appUpdate',
        before: 'AccountRow',
      },
      {
        kind: 'hook',
        file: 'src/settings/use-shortcut-settings.ts',
        name: 'useShortcutSettings',
        purpose:
          "The global shortcuts and which one is being edited. It lives in the\npopup, not in the tab: the tab bar and the panel's Esc read it too.",
        ctx: [],
        moves: ['shortcuts', 'editingShortcut', 'shortcutError'],
        mount: { effect: MOUNT, statements: ['getShortcuts()'] },
        as: 'shortcutSettings',
        before: 'AccountRow',
      },
      {
        kind: 'view',
        file: 'src/settings/SettingsTopBar.tsx',
        name: 'SettingsTopBar',
        purpose: 'Settings: the version, the update action and Quit.',
        moves: [],
        comment: 'Version + Update + Quit — compact top bar',
        from: ['appUpdate'],
        props: {},
      },
      {
        kind: 'view',
        file: 'src/settings/ShortcutsTab.tsx',
        name: 'ShortcutsTab',
        purpose:
          'Settings → Shortcuts: the editable global shortcuts, then every in-app key.',
        moves: [
          'acceleratorToDisplay',
          'handleShortcutKeyDown',
          'handleResetShortcuts',
          'shortcutRows',
        ],
        comment: 'Shortcuts tab',
        from: ['shortcutSettings'],
        props: {},
      },
    ],
  },
  'settings-general-sessions': {
    ...POPUP,
    units: [
      {
        kind: 'hook',
        file: 'src/settings/use-general-settings.ts',
        name: 'useGeneralSettings',
        purpose:
          'The values Settings → General shows. Read once when the popup mounts;\nLaunch at Login again each time Settings opens.',
        ctx: ['isOpen'],
        moves: [
          'launchAtLogin',
          'sessionTerminalApp',
          'sessionTerminalMode',
          'defaultSwitcherMode',
          'showProjectsTab',
          'idePreference',
          'leftClickBehavior',
          'isMASBuild',
          'appModeState',
          'ideDataAccessGranted',
          { text: 'getLoginItemSettings()' },
          'handleLaunchAtLoginChange',
        ],
        mount: {
          effect: MOUNT,
          statements: [
            'getAppMode()',
            'getSessionTerminalApp()',
            'getSessionTerminalMode()',
            'getDefaultSwitcherMode()',
            'getIDEPreference()',
            '.getLeftClickBehavior()',
            'getIsMAS()',
          ],
        },
        as: 'generalSettings',
        before: 'AccountRow',
      },
      {
        kind: 'hook',
        file: 'src/settings/use-session-settings.ts',
        name: 'useSessionSettings',
        purpose:
          'The values Settings → Sessions shows, and the state of the hooks behind\nthem. Read once when the popup mounts; the permission error is read again\neach time the tab is shown or the window regains focus.',
        ctx: ['settingsTab'],
        moves: [
          'sessionPreview',
          'rowDensity',
          'openScope',
          'sessionStatusHooks',
          'hookHealth',
          'hookHealthBusy',
          'hookHealthNote',
          'refreshHookHealth',
          'reinstallHook',
          'notchPill',
          'pillPermission',
          'pillPermissionError',
          'autoBackup',
          'transcriptArchive',
          { text: "settingsTab !== 'sessions'" },
        ],
        mount: {
          effect: MOUNT,
          statements: [
            'getSessionPreview()',
            'getSessionStatusHooksEnabled()',
            'refreshHookHealth()',
            'getNotchPillEnabled()',
            'getPillPermissionEnabled()',
            'getPillPermissionError()',
            'getTranscriptArchiveStatus()',
            'getSessionAutoBackupEnabled()',
          ],
        },
        as: 'sessionSettings',
        before: 'AccountRow',
      },
      {
        kind: 'view',
        file: 'src/settings/GeneralTab.tsx',
        name: 'GeneralTab',
        purpose:
          'Settings → General: how the app starts and shows itself, the folder, the\nterminal and the IDE.',
        moves: [],
        comment: 'General tab',
        from: ['generalSettings'],
        props: { workingFolderPath: 'string | undefined' },
      },
      {
        kind: 'view',
        file: 'src/settings/SessionsTab.tsx',
        name: 'SessionsTab',
        purpose:
          'Settings → Sessions: what the rows show, the status hook, the notch pill,\nthe transcript archive and the auto-backup.',
        moves: [],
        comment: 'Sessions tab',
        from: ['sessionSettings'],
        props: {
          saveCallback:
            '((key: string, value: string | boolean) => void) | undefined',
        },
      },
    ],
  },
  'settings-accounts': {
    ...POPUP,
    units: [
      {
        kind: 'hook',
        file: 'src/settings/use-accounts.ts',
        name: 'useAccounts',
        purpose:
          'The Claude Code accounts of Settings → Accounts: the registry as last\nread, the sharing panel, and every operation on them (one at a time).',
        ctx: ['isOpen', 'settingsTab'],
        moves: [
          'AccountRow',
          'accounts',
          'accountsLoaded',
          'accountsShellInstalled',
          'shellFile',
          'accountsError',
          'accountsNotice',
          'newAccountLabel',
          'anchorNameInput',
          'renamingLabel',
          'renameInput',
          'ShareEntry',
          'ShareStatusMap',
          'sharingLabel',
          'shareStatus',
          'syncableKeys',
          'accountsBusy',
          'accountsReadOnly',
          'accountsLocked',
          'accountsLockTip',
          'exampleAccountLabel',
          'refreshAccounts',
          { text: 'drop any stale notice/error' },
          'runAccountOp',
          'handleAddAccount',
          'handleRemoveAccount',
          'handleRenameAccount',
          'setShareMemory',
          'shareReqRef',
          'loadShareStatus',
          'toggleSharing',
          {
            text: "if (isOpen && settingsTab === 'accounts' && sharingLabel) {\n      loadShareStatus",
          },
          { text: 'const onFocus = ()' },
          'handleShare',
          'handleUnshare',
          'handleSyncSetting',
          'handleSetDefaultAccount',
          'handleAccountsShellToggle',
        ],
        as: 'accountSettings',
        before: { text: 'onOpenToTabConsumed?.()' },
        blankAfter: true,
      },
      {
        kind: 'view',
        file: 'src/settings/AccountsTab.tsx',
        name: 'AccountsTab',
        purpose:
          'Settings → Accounts: the registered Claude Code accounts, sharing with the\nanchor, the shell integration, and the Codex accounts.',
        moves: [],
        comment: 'Accounts tab',
        from: ['accountSettings'],
        props: {},
      },
    ],
  },
};
