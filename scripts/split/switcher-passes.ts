/**
 * What phases 3 to 6 of the switcher split move, and where
 * (docs/refactor-split-plan.md §5.2). Read by `split-switcher-ui.ts`; the
 * fields are described in `component-engine.ts`.
 *
 * A pass is one commit. Code inside code that moves in the same phase goes in
 * an earlier pass than the code around it.
 */
import type { Pass } from './component-engine';

const S = 'src/switcher';

export const PASSES: Record<string, Pass> = {
  dialogs: {
    name: 'phase 3',
    modules: {
      [`${S}/LaunchAccountPicker.tsx`]:
        'The account picker of ⌥⌘↩ on the Projects tab: which Claude account a new session starts with.',
      [`${S}/SaveListDialog.tsx`]:
        'The dialog that names a new saved list, or renames one.',
      [`${S}/PinGroupDialog.tsx`]:
        'The ⌘G picker that moves a pin to a group, and the rename of a group.',
      [`${S}/SearchHelp.tsx`]:
        'The search-syntax and row-key sheet under the Sessions search box (the ? chip).',
    },
    declare: {
      [`${S}/SaveListDialog.tsx`]: `
/** The dialog's one state: a new list's \`count\`, or the list renamed. */
export type SaveListPrompt = { name: string; count: number; renameId?: string };`,
      [`${S}/PinGroupDialog.tsx`]: `
/** The dialog's one state: the pin to move, or the group renamed. */
export type GroupPrompt =
  | {
      mode: 'assign';
      session: { sessionId: string; project?: string; accountLabel?: string };
      pinned: boolean;
      current: string | null;
      name: string;
      active: number;
    }
  | { mode: 'rename'; from: string; name: string; active: number };`,
    },
    units: [
      {
        kind: 'statements',
        file: `${S}/LaunchAccountPicker.tsx`,
        name: 'useLaunchAccountPicker',
        doc: 'State and actions of the picker. It is shown while `launchPicker` is set.',
        ranges: [['LaunchAccount', 'pickLaunchAccount']],
        hoist: ['LaunchAccount'],
      },
      {
        kind: 'jsx',
        file: `${S}/LaunchAccountPicker.tsx`,
        name: 'LaunchAccountPicker',
        doc: 'Rendered only while `launchPicker` is set.',
        guard: 'launchPicker',
        types: {
          launchPicker: '{ path: string; accounts: LaunchAccount[] }',
          setLaunchPicker: '(picker: null) => void',
        },
      },
      {
        kind: 'jsx',
        file: `${S}/SaveListDialog.tsx`,
        name: 'SaveListDialog',
        doc: 'Rendered only while `saveListPrompt` is set.',
        guard: 'saveListPrompt',
        types: {
          saveListPrompt: 'SaveListPrompt',
          setSaveListPrompt: 'Dispatch<SetStateAction<SaveListPrompt | null>>',
        },
      },
      {
        kind: 'jsx',
        file: `${S}/PinGroupDialog.tsx`,
        name: 'PinGroupDialog',
        doc: 'Rendered only while `groupPrompt` is set.',
        guard: 'groupPrompt',
        types: {
          groupPrompt: 'GroupPrompt',
          setGroupPrompt: 'Dispatch<SetStateAction<GroupPrompt | null>>',
          groupPromptOptions:
            '(p: GroupPrompt) => { label: string; value: string | null }[]',
          submitGroupPrompt:
            '(choice?: { value: string | null }) => Promise<void>',
        },
      },
      {
        kind: 'jsx',
        file: `${S}/SearchHelp.tsx`,
        name: 'SearchHelp',
        doc: 'Rendered only while the ? chip is on.',
        guard: 'searchHelpOpen',
      },
    ],
  },
};
