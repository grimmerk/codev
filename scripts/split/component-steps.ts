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
};
