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
  row: {
    name: 'phase 4',
    modules: {
      [`${S}/session-row-context.ts`]:
        'What the parts of a Sessions row read from the component: one typed object for all of them.',
      [`${S}/SessionRow.tsx`]:
        'One row of the Sessions list: the tick box of a saved list, the status dot, the title line and the lines under it.',
      [`${S}/SessionRowDot.tsx`]:
        'The status dot at the left of a Sessions row.',
      [`${S}/SessionRowTitle.tsx`]:
        'Star, title, project and branch: the left part of a Sessions row’s first line.',
      [`${S}/SessionRowBadges.tsx`]:
        'Pin and hide buttons, badges and the time: the right part of a Sessions row’s first line.',
      [`${S}/SessionRowPrompts.tsx`]:
        'The first and last prompt under a Sessions row’s title.',
      [`${S}/SessionRowMatches.tsx`]:
        'Why a Sessions row is a search result: the matching prompt, and the fields that matched off the row.',
      [`${S}/SessionRowReply.tsx`]:
        'The last line of a Sessions row: what blocks it, a list’s captured recap, or the last reply.',
    },
    contexts: {
      rowContext: {
        type: 'SessionRowContext',
        file: `${S}/session-row-context.ts`,
        types: {
          identityUi: 'ReturnType<typeof useSessionIdentityUi>',
          checklist: 'Checklist<SessionListMember> | null',
          jumpableMatches: 'Record<string, FullTextSessionMatch> | null',
          backgroundPidOf: '(s: any) => number | undefined',
          searchSnippets: 'Record<string, SearchHit>',
        },
      },
    },
    units: [
      {
        kind: 'jsx',
        file: `${S}/SessionRow.tsx`,
        name: 'SessionRow',
        doc: 'The row itself; `index` is its place in the rows on screen.',
        at: '<div data-session-index={index}',
        context: 'rowContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionRowDot.tsx`,
        name: 'SessionRowDot',
        doc: 'A fixed-width box, empty for a session that is not running.',
        at: '<div // The dot centres on the title line (20px)',
        context: 'rowContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionRowTitle.tsx`,
        name: 'SessionRowTitle',
        doc: 'The project name stands in when the session has no title.',
        at: "<div style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}> {sessionMarks.pins",
        context: 'rowContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionRowBadges.tsx`,
        name: 'SessionRowBadges',
        doc: 'The two buttons are on the selected row only.',
        at: "<div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, marginLeft: '10px' }}> {index === selectedSessionIndex",
        context: 'rowContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionRowPrompts.tsx`,
        name: 'SessionRowPrompts',
        doc: 'Null when no prompt is to be shown, so there is no empty line.',
        at: '(() => { const promptLines = userPromptLines(',
        context: 'rowContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionRowMatches.tsx`,
        name: 'SessionRowMatches',
        doc: 'Null outside a search, and when the row already shows its match.',
        at: '(() => { if (!isSearchingSessions) return null; // No main-side',
        context: 'rowContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionRowReply.tsx`,
        name: 'SessionRowReply',
        doc: 'One line, or null.',
        at: '(() => { const blocked = session.isActive',
        context: 'rowContext',
      },
    ],
  },
};
