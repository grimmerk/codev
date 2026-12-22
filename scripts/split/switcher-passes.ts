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

/** Names for what SwitcherApp writes inline, used by the passes from 5b on. */
const TYPES: Record<string, string> = {
  liveReport: 'LiveReport | null',
  sessionMarks: 'MarksState',
  applyEnrichment: '(enrichment: Enrichment) => void',
  pinsUndo: 'PinsUndo | null',
  groupPrompt: 'GroupPrompt | null',
  saveListPrompt: 'SaveListPrompt | null',
  listsStoreProblem: 'ListsStoreProblem | null',
  searchSnippets: 'Record<string, SearchHit>',
  identityUi: 'ReturnType<typeof useSessionIdentityUi>',
  ref: 'MutableRefObject<any>',
  pathInfoArray: 'VSWindowModel[]',
};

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

  zones: {
    name: 'phase 4b',
    modules: {
      [`${S}/SwitcherHeader.tsx`]:
        'The window header: the app name, the shortcut hint, the tab buttons and Settings.',
      [`${S}/SessionSearchBox.tsx`]:
        'The Sessions search box: typing, every key of the list, and the two chips inside its right end.',
      [`${S}/SessionScopeChips.tsx`]:
        'The chips and the count to the right of the Sessions search box.',
      [`${S}/SessionNotices.tsx`]:
        'The lines between the search box and the list: the full-text status, ignored terms, store problems, refusals and the unpin undo.',
      [`${S}/ListViewHeader.tsx`]:
        'The header over the rows while a saved list is viewed: rename, open, keep, close, and the reopen checklist line.',
      [`${S}/SavedListsZone.tsx`]:
        'The saved lists above the rows: one line per list, and the auto backups.',
      [`${S}/PinnedHeader.tsx`]:
        'The header of the pinned zone: fold, unpin all, only.',
      [`${S}/group-headers.tsx`]:
        'The sub-headers inside the Sessions list: one per named pin group, one per project.',
      [`${S}/ProjectSelect.tsx`]:
        'The Projects tab: the search box and the list of project folders (react-select).',
    },
    contexts: {
      searchBoxContext: {
        type: 'SearchBoxContext',
        file: `${S}/SessionSearchBox.tsx`,
        types: {
          identityUi: 'ReturnType<typeof useSessionIdentityUi>',
          checklist: 'Checklist<SessionListMember> | null',
        },
      },
      projectSelectContext: {
        type: 'ProjectSelectContext',
        file: `${S}/ProjectSelect.tsx`,
        types: { ref: 'MutableRefObject<any>', selectedOptions: 'any[]' },
      },
    },
    types: {
      liveReport: 'LiveReport | null',
      listsStoreProblem: 'ListsStoreProblem | null',
      pinsUndo: 'PinsUndo | null',
    },
    declare: {
      [`${S}/SessionNotices.tsx`]: `
/** What a lists store holds that cannot be trusted as written. */
export type ListsStoreProblem = {
  parseable: boolean;
  rawLists: number;
  rawMembers: number;
  keptLists: number;
  keptMembers: number;
};

/** The pin records an "unpin all" removed, while they can be put back. */
export type PinsUndo = {
  removed: Record<
    string,
    {
      pinnedAt: string;
      cwd: string;
      accountLabel?: string;
      group: string | null;
    }
  >;
  count: number;
  wasPinnedOnly: boolean;
};`,
    },
    units: [
      {
        kind: 'jsx',
        file: `${S}/SwitcherHeader.tsx`,
        name: 'SwitcherHeader',
        doc: 'Always on screen; it is also the drag area in normal mode.',
        at: "<div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: '6px 15px', borderBottom:",
      },
      {
        kind: 'jsx',
        file: `${S}/SessionSearchBox.tsx`,
        name: 'SessionSearchBox',
        doc: 'The input keeps the focus while the Sessions tab is on screen.',
        at: "<div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex' }}>",
        context: 'searchBoxContext',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionScopeChips.tsx`,
        name: 'SessionScopeChips',
        doc: 'Siblings of the search box in one row, hence the fragment.',
        at: '<span role="button" tabIndex={0} aria-pressed={searchHelpOpen}',
        through:
          '<span style={{ color: TEXT.hint, fontSize: FONT.sm, whiteSpace:',
      },
      {
        kind: 'jsx',
        file: `${S}/SessionNotices.tsx`,
        name: 'SessionNotices',
        doc: 'Each line is shown only when it has something to say.',
        at: '{isFullTextSearch && ( <div',
        through: '{pinsUndo && (',
      },
      {
        kind: 'jsx',
        file: `${S}/ListViewHeader.tsx`,
        name: 'ListViewHeader',
        doc: 'Rendered only while a list is viewed.',
        guard: 'listViewActive && viewingList && checklist',
        types: { checklist: 'Checklist<SessionListMember>' },
      },
      {
        kind: 'jsx',
        file: `${S}/SavedListsZone.tsx`,
        name: 'SavedListsZone',
        doc: 'Rendered while the lists chip is on and no list is viewed.',
        guard: '!listViewActive && listsExpanded',
      },
      {
        kind: 'jsx',
        file: `${S}/PinnedHeader.tsx`,
        name: 'PinnedHeader',
        doc: 'Rendered only over a pinned zone, and in the pinned-only scope.',
        guard:
          'pinnedRows.length > 0 && !liveOnlyActive && !listViewActive && (!isSearchingSessions || pinnedOnlyActive)',
      },
      {
        kind: 'statements',
        file: `${S}/group-headers.tsx`,
        name: 'createGroupHeaders',
        doc: 'Made in each render; the two functions are called while the rows are built.',
        ranges: [
          ['headerChip', 'headerChip'],
          ['renderProjectGroupHeader', 'renderPinGroupHeader'],
        ],
        callAt: 1,
      },
      {
        kind: 'jsx',
        file: `${S}/ProjectSelect.tsx`,
        name: 'ProjectSelect',
        doc: 'The list is always open; the select only does the filtering and the keys.',
        at: '<Select filterOption={filterOptions}',
        context: 'projectSelectContext',
      },
    ],
  },

  data: {
    name: 'phase 5a',
    modules: {
      [`${S}/use-session-search.ts`]:
        'The state behind the Sessions search box, and the search main runs over every prompt or transcript.',
      [`${S}/use-session-enrichment.ts`]:
        'What the transcripts say about each session: title, branch, pull request, last reply, recap, expired or archived.',
      [`${S}/use-session-statuses.ts`]:
        'The dot of each running session, from the status hook’s entries.',
      [`${S}/session-loader.ts`]:
        'Reading the session list: history first, then what runs, VS Code and Claude Desktop rows, titles and replies.',
    },
    types: {
      liveReport: 'LiveReport | null',
      sessionMarks: 'MarksState',
      applyEnrichment: '(enrichment: Enrichment) => void',
      searchSnippets: 'Record<string, SearchHit>',
      setSearchSnippets: 'Dispatch<SetStateAction<Record<string, SearchHit>>>',
      searchSnippetsRef: 'MutableRefObject<Record<string, SearchHit>>',
    },
    units: [
      {
        kind: 'statements',
        file: `${S}/use-session-search.ts`,
        name: 'useSessionSearchState',
        doc: 'State and refs only. The refs mirror what a timeout or an IPC answer reads.',
        ranges: [
          ['sessionSearchValue', 'sessionSearchValue'],
          ['searchSnippets', 'searchSnippetsQueryRef'],
          ['sortByMatch', 'expandedHits'],
          ['sessionSearchRef2', 'clearSessionSearchOnShowRef'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-search.ts`,
        name: 'useDeepSearch',
        doc: 'The debounced search in main, and the effect that filters the rows again when an answer or a late field arrives.',
        ranges: [
          [
            'scheduleDeepSearch',
            'text:const next = applySearchFilter(allSessionsRef.current, search)',
          ],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-enrichment.ts`,
        name: 'useSessionEnrichment',
        doc: 'Every map is by session id. An answer adds to it; `expired` and `archived` marks can also be taken back. `applyEnrichment` is the one way in.',
        ranges: [
          ['customTitles', 'assistantResponses'],
          ['recaps', 'archivedSessions'],
          ['applyEnrichment', 'applyEnrichment'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-statuses.ts`,
        name: 'useSessionStatuses',
        doc: 'The colour depends on the clock too, so a timer derives it again each minute.',
        ranges: [
          [
            'sessionStatuses',
            'text:sessionStatusesRef.current = sessionStatuses',
          ],
          ['rawStatusesRef', 'text:const next = deriveDotStatuses'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/session-loader.ts`,
        name: 'createSessionLoader',
        doc: 'Made in each render. The listeners registered at mount keep the first render’s copy: it reads the rows and the query through refs, and its search filter is that render’s (the effect of useDeepSearch then filters with current values).',
        ranges: [['fetchClaudeSessions', 'fetchClaudeSessions']],
      },
    ],
  },

  marks: {
    name: 'phase 5b',
    modules: {
      [`${S}/use-lists-notice.ts`]:
        'The red line under the search box that says why a write was refused; it goes away by itself.',
      [`${S}/use-session-marks.ts`]:
        'Pins, pin groups and hidden sessions: their state, what the user does with them, and keeping them in step with the store.',
    },
    types: TYPES,
    units: [
      {
        kind: 'statements',
        file: `${S}/use-lists-notice.ts`,
        name: 'useListsNotice',
        doc: 'One notice at a time; a new one restarts its six seconds.',
        ranges: [
          ['listsNotice', 'listsNotice'],
          ['listsNoticeTimerRef', 'showListsNotice'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-marks.ts`,
        name: 'useSessionMarksState',
        doc: 'State and refs only, declared before the search filters that read them.',
        ranges: [
          ['sessionMarks', 'pinnedOnly'],
          ['collapsedPinGroups', 'extraPinnedKeyRef'],
          ['confirmUnpinAll', 'pinsUndo'],
          ['reanchorSelectionRef', 'reanchorSelectionRef'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-marks.ts`,
        name: 'useSessionMarksActions',
        doc: 'What the user does with pins, groups and hides, and the effects that remember the folds.',
        ranges: [['applyMarksResult', 'runGroupAction']],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-marks.ts`,
        name: 'useSessionMarksSync',
        doc: 'Keeps the selection on its session after a change, loads the store and follows its pushes, and fetches pinned sessions outside the list.',
        ranges: [
          [
            'text:const target = reanchorSelectionRef.current',
            'text:extraPinnedKeyRef.current = key',
          ],
        ],
      },
    ],
  },

  lists: {
    name: 'phase 5c',
    modules: {
      [`${S}/use-live-scope.ts`]:
        'The live scope: which processes run, and when the list shows only them.',
      [`${S}/use-list-checklist.ts`]:
        'The reopen checklist of the saved list on screen: ticks, the armed button, and the stopped loops of its members.',
      [`${S}/use-session-lists.ts`]:
        'Saved lists: their state, what the user does with them, and keeping them in step with the store.',
    },
    types: TYPES,
    units: [
      {
        kind: 'statements',
        file: `${S}/use-live-scope.ts`,
        name: 'useLiveScopeState',
        doc: 'State and one ref, declared before the search filters that read them.',
        ranges: [['liveOnly', 'liveReport']],
      },
      {
        kind: 'statements',
        file: `${S}/use-live-scope.ts`,
        name: 'useLiveScope',
        doc: 'Reading the live report, the live chip, and the scope the Sessions tab opens in.',
        ranges: [
          [
            "text:localStorage.setItem('codev-live-stats'",
            'text:window.addEventListener(SESSIONS_OPEN_SCOPE_EVENT',
          ],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-lists.ts`,
        name: 'useSessionListsState',
        doc: 'State and refs only, declared before the search filters that read them.',
        ranges: [
          ['sessionLists', 'loopsAsked'],
          ['listsStoreProblem', 'viewingListRef'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-list-checklist.ts`,
        name: 'useListChecklist',
        doc: 'Null checklist while no list is viewed.',
        ranges: [['listShownIds', 'tickAllMembers']],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-lists.ts`,
        name: 'useSessionLists',
        doc: 'What the user does with lists: open, close, reopen members, save, rename, keep, delete.',
        ranges: [
          ["text:localStorage.setItem('codev-lists-expanded'", 'saveList'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/use-session-lists.ts`,
        name: 'useSessionListsSync',
        doc: 'Loads the store and follows its pushes, leaves a list that was deleted, and fetches the rows a scope needs outside the list.',
        ranges: [
          [
            'text:.getSessionLists() .then',
            'text:extraScopeKeyRef.current = key',
          ],
        ],
      },
    ],
  },

  commands: {
    name: 'phase 5d',
    modules: {
      [`${S}/use-row-selection.ts`]:
        'Which row is selected, which one is open, where the quick reply stands, and when the mouse may select.',
      [`${S}/row-actions.ts`]:
        'What a Sessions row does: opening it (↩, ⌘↩, a click, a ⌘-click), and the items the list adds to its right-click menu.',
      [`${S}/use-command-palette.ts`]:
        'The command palette’s state: open, closed, recently used, and what it shows that lives in main.',
      [`${S}/use-keyboard-layers.ts`]:
        'Which open layer owns the keyboard, and where the focus goes back to.',
      [`${S}/command-context.ts`]:
        'What the command palette knows about the window, and what its commands do.',
    },
    types: TYPES,
    units: [
      {
        kind: 'statements',
        file: `${S}/use-row-selection.ts`,
        name: 'useRowSelection',
        doc: 'The effects run in the order they always had: keyboard mark, quick reply, open row, pointer, search cleared.',
        ranges: [
          ['selectedSessionIndex', 'selectedSessionIndex'],
          ['expandedIndex', 'text:searchingForExpandRef.current = searching'],
          ['hoverSuppressTokenRef', 'hoverSuppressTokenRef'],
          ['suppressHoverSelection', 'hoverSelectRow'],
        ],
        callAt: 1,
      },
      {
        kind: 'statements',
        file: `${S}/use-row-selection.ts`,
        name: 'useWaitingReanchor',
        doc: 'Keeps the selection on the same session when a session starts or stops waiting and the rows move.',
        ranges: [
          ['selectedIdRef', 'text:selectedIdRef.current = displayedSessions'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/row-actions.ts`,
        name: 'createRowActions',
        doc: 'Called in each render: it hands the menu items to the refs the menu reads, and returns the openers.',
        ranges: [
          [
            'text:terminalGoneMenuItemsRef.current = (target',
            'text:pinGroupMenuItemsRef.current = (target',
          ],
          ['openSessionRow', 'openSessionRowByClick'],
        ],
        callAt: 1,
      },
      {
        kind: 'statements',
        file: `${S}/use-command-palette.ts`,
        name: 'useCommandPalette',
        doc: '`paletteActionsRef` holds this render’s open and close, for the listeners registered once.',
        ranges: [
          ['palette', 'paletteInfo'],
          ['openPalette', 'text:paletteActionsRef.current = { open'],
        ],
        callAt: 1,
      },
      {
        kind: 'statements',
        file: `${S}/use-keyboard-layers.ts`,
        name: 'useKeyboardLayers',
        doc: 'The three functions read refs only, so the first render’s copies stay right.',
        ranges: [
          ['identityUiRef', 'text:paletteOpenRef.current) closePalette()'],
        ],
      },
      {
        kind: 'statements',
        file: `${S}/command-context.ts`,
        name: 'buildCommandState',
        doc: 'What decides which commands show, and their labels.',
        ranges: [['paletteRow', 'commandState']],
      },
      {
        kind: 'statements',
        file: `${S}/command-context.ts`,
        name: 'createCommandActions',
        doc: 'One function per command (src/commands.ts names them).',
        ranges: [['switchTab', 'commandActions']],
      },
    ],
  },

  listeners: {
    name: 'phase 6',
    modules: {
      [`${S}/register-listeners.ts`]:
        'Every listener the switcher registers once, at mount: the window’s keys and clicks, the pushes from main, and the first reads.',
    },
    types: TYPES,
    units: [
      {
        kind: 'effect-body',
        file: `${S}/register-listeners.ts`,
        name: 'registerSwitcherListeners',
        doc: 'Called by the first render’s mount effect only: every value in `ctx` is that render’s, for as long as the window lives. Read what changes through a ref, and set state with an updater.',
        effect: 'loadTimes += 1',
        keepFirst: 2,
      },
    ],
  },
};
