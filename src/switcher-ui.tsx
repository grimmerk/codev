import { VSWindow as VSWindowModel } from '@prisma/client';
import { FC, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ReactDOM from 'react-dom/client';
import Highlighter from 'react-highlight-words';
import Select, { components, OptionProps } from 'react-select';
import { HoverButton } from './HoverButton';
import PopupDefaultExample from './popup';
import {
  identityTargetOf,
  IdentityTarget,
  MenuItem,
  sessionRowKey,
  useSessionIdentityUi,
} from './session-identity-ui';
import { IdleSeen, sessionsTurnedIdle } from './idle-refresh';
import type { LiveRowInfo, PinSection } from './session-list-view';
import { collapsedGroupAbove, groupAtRow, type RowGroup } from './row-groups';
import type { SessionList, SessionListMember } from './session-lists';
import {
  buildSessionListView,
  ListViewSession,
  mergeSessionsById,
} from './session-list-view';
import {
  compileQuery,
  hasFullText,
  effectiveStatus,
  highlightNeedles,
  isEmptyQuery,
  matchedInTitle,
  matchesSessionId,
  parseQuery,
  rendererOnlyQuery,
  sessionRepos,
  titleMatchesFirst,
  truncateMiddle,
  windowAroundMatch,
} from './session-search';
import { cleanGroupName, groupKeyOf, groupNamesOf } from './pin-groups';
import {
  isQuietPrompt,
  asUserPrompt,
  DEFAULT_SESSION_PREVIEW,
  matchingReply,
  offRowPromptMatch,
  SessionPreviewSettings,
  userPromptLines,
} from './session-preview';
import { ARCHIVED_HINT, EXPIRED_HINT, isExpiredRow, mergeExpired } from './session-expired';
import { buildProjectOptions, liveCountsByProject, ProjectOption } from './project-rows';
import TerminalTab from './terminal-tab';
import { describeAge, indexAgeMs } from './cli/full-text-view';
import { FullTextMatchLines } from './search-result-card';
import {
  currentFullTextMatches,
  JumpTo,
  jumpOf,
  pickResultSnippets,
  plainMatchLabel,
  plainSearchJump,
  promptJump,
} from './search-result-snippets';
import { deriveDotStatuses, sameStatuses } from './session-dot-status';
import {
  LIVE_PREVIEW_INTERVAL_MS,
  mergeChangedResponses,
  workingSessionsToRefresh,
} from './live-preview';
import { blockedLineOf, programStatusTip } from './program-status';
import { formatAccelerator } from './key-labels';
import { readRowDensity, ROW_DENSITY_EVENT, RowDensity, showsPreviewLines } from './row-density';
import { hoverSelects, PointerPoint } from './hover-selection';
import {
  cycleTab,
  readShowProjectsTab,
  SHOW_PROJECTS_TAB_EVENT,
  startTab,
  toggleTab,
} from './tab-order';
import { ACCENT, buttonStyle, chipStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, RAISED_HINT_TEXT_COLOR, SCROLLBAR_CSS, STATE, SURFACE, TEXT } from './ui-tokens';
import {
  backgroundViewerBadge,
  showTerminalBadge,
  terminalBadgeOf,
  terminalsDiffer,
} from './terminal-badge';
import { sessionsEmptyMessage } from './sessions-empty-state';
import { CommandPalette } from './command-palette-ui';
import { branchedJobHint } from './background-session';
import { quickReplyKeyOpens } from './reply-sender';
import { QuickReply } from './reply-sender-ui';
import { createLatestGate } from './latest-gate';
import { normalizeDefaultTab } from './default-tab';
import { isDesktopSession, modifiedOpenFor } from './desktop-terminal-resume';
import {
  COMMAND_IDS,
  CommandActions,
  CommandState,
  interpretSearchBox,
  MRU_KEY,
  parseMru,
  pushMru,
  SettingsSection,
} from './commands';

type LiveReport = Awaited<ReturnType<Window['electronAPI']['getLiveSessions']>>;
/** One session's search result detail: hits, their time, and which fields matched. */
type SearchHit = Awaited<
  ReturnType<Window['electronAPI']['searchClaudeSessions']>
>['snippets'][string];
/** A `text:` search's answer, for the query that asked it. */
type FullTextState = {
  query: string;
  pending: boolean;
  response: Awaited<ReturnType<Window['electronAPI']['searchTranscripts']>> | null;
};
type ListsResponse = Awaited<ReturnType<Window['electronAPI']['getSessionLists']>>;
/** Shape every list mutation returns (save / delete / rename). */
type ListsWriteResult = {
  ok: boolean;
  error?: string;
  lists?: { lists: SessionList[] };
};

type SwitcherMode = 'projects' | 'sessions' | 'terminal';
// import { fetchVSCodeBasedOpenedWindows, SERVER_URL, deleteRecentProjectRecord } from "./vscode-based-ide-utility"
// The local server's URL, from main via the preload (src/instance.ts).
export const SERVER_URL = window.electronAPI.serverUrl;

// The matched-prompt line answers "why is this row here". It used to be #999
// with a U+2315 marker unreadable at 11px (reported as "•" and then "ρ" by the
// person who asked for the feature), so it read as a second copy of the
// first-message line — issue #138. The identity now lives in the chip below
// rather than in the line's colour: an amber line body sat too close to the
// orange last-message line, and the snippet IS a user prompt, so the neutral
// prompt grey is also the honest colour for its text.
const SNIPPET_LINE_STYLE = { color: TEXT.raisedHint, fontSize: FONT.sm } as const;

// Unified search-match highlight — high contrast on every row color scheme
// (the previous per-site translucent styles were near-invisible on colored text).
const SEARCH_HIGHLIGHT_STYLE = {
  backgroundColor: STATE.pin.fill,
  color: TEXT.onHighlight,
  padding: '0 2px',
  borderRadius: RADIUS.mark,
  fontWeight: 600,
} as const;

// The label naming what a snippet line is (`match #N`, `match path`, …).
//
// It used to be FILLED with the same amber as SEARCH_HIGHLIGHT_STYLE, which
// was right while a row carried at most one of them (#139): one chip and the
// highlighted words read as a single "search found this here" system. PR #152
// made a row carry up to four — `match #N` plus path, assistant, and recap or
// reply — and at that count the filled amber competes with the thing it points
// at, since the label and the matched words are then the same solid block of
// colour. Reported as noise, and as "I cannot tell a field label from matched
// text".
//
// So the hue stays (the label is still part of the search system) and the
// weight goes: an outlined pill, which is what every other badge on the row
// already is (PR, account, terminal). Filled amber now means exactly one
// thing: text the query actually matched.
//
// `display` is deliberately left at inline. An inline border costs no line
// height and is not clipped by the line's `overflow: hidden`; inline-block
// adds 2–8px per row, measured 2026-09-08 across four rows of chips.
const SNIPPET_MARKER_STYLE = {
  // The highlight amber, dimmed for text and at half strength for the border.
  color: STATE.pin.text,
  border: '1px solid rgba(245, 185, 66, 0.5)',
  borderRadius: RADIUS.chip,
  padding: '0 6px',
  fontSize: FONT.xs,
  fontWeight: 600,
} as const;

// Boundary header of the expanded minor-sessions group. Sticky: it pins to
// the top while scrolled inside the minors zone, so collapsing never
// requires scrolling back to the boundary row.
const MINOR_FOLD_HEADER_STYLE = {
  padding: '6px 10px 4px 24px',
  color: HINT_TEXT_COLOR,
  fontSize: FONT.md,
  cursor: 'pointer',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  backgroundColor: SURFACE.list,
} as const;

// Always-visible fold bar below the scroll area while minors are expanded.
const MINOR_FOLD_BAR_STYLE = {
  padding: '6px 15px 8px',
  color: TEXT.hint,
  fontSize: FONT.md,
  cursor: 'pointer',
  borderTop: `1px solid ${SURFACE.field}`,
  flexShrink: 0,
} as const;

// Referenced by style constants declared above THEME (which is defined later
// in this file); the value is THEME.text.primary.
const THEME_TEXT_PRIMARY = TEXT.primary;

// Header row of the pinned zone at the top of the Sessions list. It carries
// two independent toggles on one line — the label groups/ungroups the zone,
// the "only" chip scopes browsing and search to pins — so neither costs
// vertical space, which is the scarce resource in a menu-bar popup.
const PINNED_HEADER_STYLE = {
  padding: '6px 10px 2px 24px',
  color: STATE.pin.text,
  fontSize: FONT.md,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
} as const;

const PINNED_ONLY_CHIP_STYLE = {
  fontSize: FONT.xs,
  borderRadius: RADIUS.chip,
  padding: '1px 6px',
  cursor: 'pointer',
  border: '1px solid #6b5a1e',
  color: STATE.pin.text,
  backgroundColor: 'transparent',
} as const;

// "unpin all" once armed: the same chip in the destructive colour the
// saved-list delete uses, so the second click reads as the dangerous one.
const UNPIN_ALL_CONFIRM_STYLE = {
  ...PINNED_ONLY_CHIP_STYLE,
  border: `1px solid ${STATE.danger.line}`,
  color: STATE.danger.text,
} as const;

// Sub-header of a named pin group inside the pinned zone (item 18): the
// pinned header's colour, one step quieter and indented under it.
const PIN_GROUP_HEADER_STYLE = {
  ...PINNED_HEADER_STYLE,
  padding: '4px 10px 1px 34px',
  color: '#b0913a',
  fontSize: FONT.sm,
} as const;

// localStorage key: the names of the pin groups folded under their header.
const PIN_GROUPS_COLLAPSED_KEY = 'codev-pin-groups-collapsed';

// localStorage key: the `by project` chip (#153), remembered across runs.
// Which project groups are folded is remembered for the app run only.
const BY_PROJECT_KEY = 'codev-sessions-by-project';

const PROJECT_GROUP_HEADER_STYLE = {
  padding: '6px 10px 1px 24px',
  color: '#9aa8b8',
  fontSize: FONT.sm,
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  cursor: 'pointer',
  userSelect: 'none',
} as const;

// How long "Unpinned N sessions · Undo" stays up after an unpin-all.
const UNPIN_ALL_UNDO_MS = 10_000;

const PINNED_ONLY_CHIP_ACTIVE_STYLE = {
  ...PINNED_ONLY_CHIP_STYLE,
  border: '1px solid #c9a227',
  color: TEXT.onHighlight,
  backgroundColor: '#c9a227',
} as const;

// Scope chips in the search row (issues #94 / #145). They sit beside the
// session count because that row has spare width and the list has none —
// every scope is one click away without costing a line.
// The search row's chips are the token chip (ui-tokens.ts chipStyle): one
// shape for every chip, the hue naming the state it scopes to.
const SCOPE_CHIP_STYLE: React.CSSProperties = {
  ...chipStyle('live'),
  cursor: 'pointer',
  backgroundColor: 'transparent',
};

const SCOPE_CHIP_ACTIVE_STYLE = {
  ...SCOPE_CHIP_STYLE,
  border: `1px solid ${STATE.live.line}`,
  color: TEXT.onHighlight,
  backgroundColor: STATE.live.line,
} as const;

const LISTS_CHIP_STYLE = {
  ...SCOPE_CHIP_STYLE,
  border: `1px solid ${STATE.list.line}`,
  color: STATE.list.text,
} as const;

// A chip inside the search box that does not apply right now. The box has
// one width whatever its chips do (docs/ui-overhaul-2026-12.md), so a hidden
// chip takes no space: with `visibility: hidden` a hidden `save list…` still
// pushed `by match` over the typed text in a saved-list view.
const RESERVED_CHIP_HIDDEN = { display: 'none' } as const;

const LISTS_CHIP_ACTIVE_STYLE = {
  ...LISTS_CHIP_STYLE,
  border: `1px solid ${STATE.list.text}`,
  color: TEXT.onHighlight,
  backgroundColor: STATE.list.text,
} as const;

// Header of the saved-lists zone and of a list being viewed. Same geometry as
// the pinned header so the two zones read as siblings.
const LISTS_HEADER_STYLE = {
  ...PINNED_HEADER_STYLE,
  color: STATE.list.text,
} as const;

const LIST_ROW_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '4px 10px 4px 24px',
  margin: '1px 0',
  borderRadius: RADIUS.chip,
  cursor: 'pointer',
  fontSize: FONT.md,
  color: THEME_TEXT_PRIMARY,
} as const;

// A saved-list row is three SIBLINGS in a plain wrapper: the opener (a
// labelled button that fills the row, so a click on the padding opens it and
// it is the row's first Tab stop) and the rename / delete controls beside it.
// Nothing interactive sits inside a button — interactive descendants of a
// button are not reliably exposed by assistive tech.
// The wrapper carries NO gap or padding of its own: every pixel of the row
// belongs to the opener or to a control, so there is no dead area to click.
// (It still delegates a direct click, should one ever land on it.)
const LIST_WRAPPER_STYLE = {
  display: 'flex',
  alignItems: 'stretch',
  margin: '1px 0',
  borderRadius: RADIUS.chip,
  fontSize: FONT.md,
  color: THEME_TEXT_PRIMARY,
} as const;

const LIST_OPENER_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flex: 1,
  minWidth: 0,
  padding: '4px 8px 4px 24px',
  cursor: 'pointer',
  outlineOffset: '-2px',
} as const;

// Each control pads itself; the last one carries the row's right edge.
const LIST_CONTROL_STYLE = {
  display: 'flex',
  alignItems: 'center',
  padding: '4px 4px',
  cursor: 'pointer',
  fontSize: FONT.sm,
  flexShrink: 0,
} as const;

// Per-row process facts in the live scope: memory, uptime, terminal. Muted —
// the row is still a session row first.
const LIVE_INFO_STYLE = {
  fontSize: FONT.xs,
  color: STATE.live.text,
  border: `1px solid ${STATE.live.dim}`,
  borderRadius: RADIUS.chip,
  padding: '1px 5px',
  whiteSpace: 'nowrap',
} as const;

/** The row chip of a session whose terminal is closed (#94). */
const TERMINAL_GONE_HINT =
  'Running, but the terminal it was started in is closed — nothing can type into it, and switching cannot find a window. Right-click → Stop process… (asks first), then resume it.';
const LIVE_WARN_STYLE = {
  ...LIVE_INFO_STYLE,
  color: STATE.pin.text,
  border: `1px solid ${STATE.pin.line}`,
} as const;

// The recap line on a saved-list member. Its own marker, its own colour
// family (the list blue), so it is never mistaken for the amber search
// snippet or the grey message lines.
const RECAP_MARKER_STYLE = {
  color: TEXT.onHighlight,
  backgroundColor: STATE.list.text,
  borderRadius: RADIUS.mark,
  padding: '0 4px',
  fontSize: FONT.xs,
  fontWeight: 600,
} as const;

// Global styles for the switcher UI (moved from index.css)
const globalStyles = `
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica,
      Arial, sans-serif;
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
  }

  @keyframes blink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0; }
  }

  @keyframes statusPulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.85); }
  }

  @keyframes statusBlink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.2; }
  }

:root {
    color-scheme: dark;
  }

  #switcher-root {
    height: 100vh;
    width: 100vw;
    padding: 0;
    margin: 0;
  }

  /* The status dots pulse and blink; a user who asked the system for
     reduced motion gets them still. */
  @media (prefers-reduced-motion: reduce) {
    * {
      animation: none !important;
      transition: none !important;
    }
  }

  /* One keyboard focus ring for every control: buttons, chips acting as
     buttons, selects. Many controls set outline: none inline (it hid the
     ring for mouse users too); :focus-visible shows it only for the
     keyboard, so the !important does not bring back the mouse ring. */
  button:focus-visible,
  select:focus-visible,
  [role="button"]:focus-visible,
  [role="tab"]:focus-visible,
  [role="option"]:focus-visible {
    outline: 2px solid ${ACCENT.base} !important;
    outline-offset: 1px;
  }

  /* The search placeholder teaches the text: and > prefixes, so it has to
     be readable: Chromium's default grey is 3.5:1 on the ${SURFACE.field} field. */
  input::placeholder {
    color: ${RAISED_HINT_TEXT_COLOR};
  }

  /* A pin group's rename / ungroup / unpin chips appear on hover or when one
     of them has keyboard focus (review P5): three chips on every group header
     competed with the rows. An armed chip ("unpin 3?") stays up. Opacity, not
     display, so they keep their place and stay in the tab order. */
  .codev-pin-group-actions {
    opacity: 0;
  }
  .codev-pin-group-header:hover .codev-pin-group-actions,
  .codev-pin-group-actions:focus-within,
  .codev-pin-group-actions[data-armed] {
    opacity: 1;
  }

  /* The pinned zone's own "unpin all" follows its groups (review P5, the
     half #227 left): shown on hover over the header, on keyboard focus and
     while armed, so the destructive chip no longer sits at rest beside the
     harmless "only" toggle. The palette's "Unpin all" is always there. */
  .codev-pinned-unpin-all {
    opacity: 0;
  }
  .codev-pinned-header:hover .codev-pinned-unpin-all,
  .codev-pinned-unpin-all:focus-visible,
  .codev-pinned-unpin-all[data-armed] {
    opacity: 1;
  }

  /* The whole saved-list row is the click target; say so on hover. */
  .codev-list-row:hover {
    background-color: ${SURFACE.raised};
  }

  ${SCROLLBAR_CSS}
`;

// Apply global styles
const styleElement = document.createElement('style');
styleElement.innerHTML = globalStyles;
document.head.appendChild(styleElement);

/** A VS Code or Claude Desktop session: listed from its transcript, never from history.jsonl. */
const isTranscriptOnlySession = (s: { entrypoint?: string }): boolean =>
  s.entrypoint === 'claude-vscode' || s.entrypoint === 'claude-desktop';

function invokeVSCode(path: string, optionPress = false) {
  // press option for VSCode -r --reuse-window
  // Force to open a file or folder in an already opened window.
  const option = `${optionPress ? '-r ' : ''}`;
  window.electronAPI.invokeVSCode(`${path}`, option);
}

function hideApp() {
  window.electronAPI.hideApp();
}

function searchWorkingFolder(path: string) {
  window.electronAPI.searchWorkingFolder(path);
}

export function openFolderSelector() {
  window.electronAPI.openFolderSelector();
}

export function closeAppClick() {
  window.electronAPI.closeAppClick();
}

export function fetchVSCodeBasedIDESqlite() {
  window.electronAPI.fetchVSCodeBasedIDESqlite();
}
export function deleteVSCodeBasedIDESqliteRecord(path: string) {
  console.log('ui deleteVSCodeBasedIDESqliteRecord:');

  window.electronAPI.deleteVSCodeBasedIDESqliteRecord(path);
}

// When a switch was asked for, for main's switch timing log (switch-timing.ts):
// the wall clock, and this process's high-resolution clock as epoch ms so main
// can subtract its own. The stamp itself carries a time and a row count;
// which session it was, main already knows from the call's other arguments.
const switchStamp = (via: 'enter' | 'click', rows: number) => ({
  wallMs: Date.now(),
  perfEpochMs: performance.timeOrigin + performance.now(),
  via,
  rows,
});

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const fetchWorkingFolder = async (): Promise<{
  id: number;
  workingFolder?: string;
}> => {
  const url = `${SERVER_URL}/user`;
  const resp = await fetch(url);
  const json = await resp.json();
  return json;
};

const saveWorkingFolder = async (workingFolder: string) => {
  const url = `${SERVER_URL}/user`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  const resp = await fetch(url, {
    body: JSON.stringify({ workingFolder }),
    method: 'POST',
    headers,
  });
  const json = await resp.json();
  return json;
};

// const retryFetchRecentProjectRecord = async (): Promise<void> => {
//   if (isDebug) {
//     console.log('retryFetchData');
//   }
// fetchVSCodeBasedIDESqlite();
// const url = `${SERVER_URL}/xwins`;
// let retryTimes = 20;
// let succeed = false;
// let json: VSWindowModel[] = [];
// while (!succeed && retryTimes > 0) {
//   try {
//     // at least 6/5*50 milliseconds needed for serve start time
//     // most of the times are 7 or 6 times
//     if (isDebug && retryTimes != 20) {
//       console.log('retrying fetchData');
//     }
//     // const resp = await fetch(url);
//     // json = await resp.json();
//     /** TODO: add this back */
//     // json = await fetchVSCodeBasedOpenedWindows();
//     succeed = true;
//   } catch (err) {
//     retryTimes -= 1;
//     await sleep(50);
//   }
// }
// return json;
// };

const OPTION_KEY = 18;

// Brand color theme - Based on CodeV app icon's turquoise color
const THEME = {
  primary: ACCENT.base, // Turquoise, main brand color
  text: {
    primary: TEXT.primary, // Light text for dark background
    secondary: TEXT.secondary, // Grey text for paths
    newItem: STATE.fresh.text, // Green for unopened items
  },
  background: {
    hover: SURFACE.hover, // Hover background color
    selected: SURFACE.selected, // Selected item background color
  },
};

/** Enhanced option label formatter - horizontal layout for higher information density */
/** Convert Electron accelerator to macOS symbol string (e.g. "Command+Control+R" → "⌃⌘R") */
const acceleratorToSymbols = (acc: string): string => formatAccelerator(acc);

let _homeDir = '';
let _homePrefix = '';
// Fetch home dir async on load, cache for sync access
window.electronAPI?.getHomeDir?.().then((dir: string) => {
  _homeDir = dir || '';
  _homePrefix = _homeDir ? _homeDir + '/' : '';
});
const getHomeDir = (): string => _homeDir;

/** Replace /Users/<user>/ with ~/ for display */
const shortenPath = (p: string): string => {
  const home = getHomeDir();
  if (!home) return p;
  if (p === home) return '~';
  const prefix = _homePrefix;
  return p?.startsWith(prefix) ? '~/' + p.slice(prefix.length) : p;
};

// Note: the unused formatOptionLabel was removed — the inline version
// in the Select component (with branch display + IDE dot) is the one used.

export interface SelectInputOptionInterface {
  readonly value: string;
  readonly label: string;
  isDisabled: boolean;
  isSelected: boolean;
}

// Enhanced Option component with improved styling and hover effects
const OptionUI = (
  props: OptionProps<SelectInputOptionInterface>,
  onDeleteClick?: (data: any) => void,
  onCmdClick?: (path: string) => void,
) => {
  const { selectOption, selectProps, data, isSelected, isFocused } = props;
  const { value, label } = data;

  return (
    <div
      key={value}
      onClickCapture={(e) => {
        if (e.metaKey && onCmdClick) {
          e.stopPropagation();
          e.preventDefault();
          onCmdClick(value);
        }
      }}
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        // No vertical padding: the 34px height already centres the row,
        // and the 6px top and bottom made each row 46px (content-box) —
        // ten projects to an 800x600 window instead of thirteen.
        padding: '0 10px',
        margin: '1px 0',
        borderRadius: RADIUS.chip,
        borderLeft: isFocused
          ? `3px solid ${THEME.primary}`
          : '3px solid transparent',
        // The same selected row as Sessions: graphite fill, turquoise edge.
        backgroundColor: isFocused ? SURFACE.rowSelected : 'transparent',
        transition: 'background-color 0.15s',
        cursor: 'pointer',
        height: '34px', // Match item height
      }}
    >
      <components.Option {...props} />
      <div>
        <HoverButton
          width={22}
          height={22}
          onClick={(e) => {
            e.stopPropagation(); // Prevent triggering selection
            if (onDeleteClick) {
              onDeleteClick(data);
            }
          }}
        >
          ✕
        </HoverButton>
      </div>
    </div>
  );
};

/** Format relative time for session display */
// Sessions carry epoch-ms numbers; the old `string` annotation only survived
// because every caller went through an `any` row. `new Date()` takes both.
const formatRelativeTime = (timestamp: number | string): string => {
  if (!timestamp) return '';
  const diff = Date.now() - new Date(timestamp).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

/** `17d` / `2d13h` / `3h05m` / `12m` — how long a process has been up. */
const formatUptime = (sec: number): string => {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d >= 3) return `${d}d`;
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
  return `${m}m`;
};

const formatMb = (kb: number): string => {
  const mb = kb / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)}GB` : `${Math.round(mb)}MB`;
};

/**
 * Default name for a saved list: today's `MMDD`, the way the user names
 * them, and `MMDD-2`, `MMDD-3`… once that is taken. A name is a label, not
 * an identity (lists are keyed by a generated id), so duplicates are legal —
 * they are just not what a second save in one day usually means.
 */
const nextListName = (existing: string[]): string => {
  const d = new Date();
  const base = `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
};

/** Caution it will be invoked twice due to <React.StrictMode> !! */
let loadTimes = 0;
/**
 * One tooltip for the whole window, drawn by us. Native `title` tooltips are
 * painted by Chromium only while the window is the key window, and a
 * frameless popup that the pointer merely crosses usually is not — measured
 * in the first live test as "the tooltip almost never shows". Elements carry
 * `data-tip` instead; this layer reads it on hover and positions a box under
 * the element, clamped to the viewport.
 */
function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const onOver = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
      const text = el?.getAttribute('data-tip');
      if (!el || !text) {
        setTip(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setTip({ text, x: r.left, y: r.bottom + 6 });
    };
    const onLeave = () => setTip(null);
    document.addEventListener('mouseover', onOver);
    document.addEventListener('mousedown', onLeave);
    document.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onLeave);
    return () => {
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mousedown', onLeave);
      document.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onLeave);
    };
  }, []);
  if (!tip) return null;
  const maxWidth = 360;
  const left = Math.max(8, Math.min(tip.x, window.innerWidth - maxWidth - 8));
  return (
    <div
      role="tooltip"
      style={{
        position: 'fixed',
        left,
        top: Math.min(tip.y, window.innerHeight - 60),
        maxWidth,
        padding: '5px 8px',
        backgroundColor: SURFACE.hover,
        color: TEXT.primary,
        border: `1px solid ${LINE.strong}`,
        borderRadius: RADIUS.control,
        fontSize: FONT.sm,
        lineHeight: '15px',
        whiteSpace: 'pre-wrap',
        pointerEvents: 'none',
        zIndex: 10000,
        boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
      }}
    >
      {tip.text}
    </div>
  );
}

function SwitcherApp() {
  const optionPress = useRef(false);
  const launchClaudeRef = useRef<'external' | 'codev' | 'external-pick' | null>(null);

  // 2c-lite: ⌥⌘+Enter — pick the account for a new-session launch.
  type LaunchAccount = {
    label: string;
    email?: string;
    loggedIn?: boolean;
    isCurrentDefault: boolean;
  };
  const [launchPicker, setLaunchPicker] = useState<{
    path: string;
    accounts: LaunchAccount[];
  } | null>(null);
  const [launchPickerIndex, setLaunchPickerIndex] = useState(0);
  // Multi-account? → advertise ⌥⌘+Enter in the search-bar hint (single-account
  // users see the unchanged short hint — no extra clutter).
  const [isMultiAccountUI, setIsMultiAccountUI] = useState(false);

  const openAccountPickerForLaunch = async (projectPath: string) => {
    try {
      const r = await window.electronAPI.getAccounts();
      if (!r.ok) {
        // The user explicitly asked to pick — don't guess an identity when
        // the account list can't be loaded.
        console.error('[account-picker] failed to load accounts:', r.error);
        return;
      }
      const accounts = (r.accounts || []) as LaunchAccount[];
      if (accounts.length <= 1) {
        // Single account (or no registry): nothing to pick — launch as usual.
        window.electronAPI.launchNewClaudeSession(projectPath);
        return;
      }
      setLaunchPickerIndex(0);
      setLaunchPicker({ path: projectPath, accounts });
    } catch (e) {
      console.error('[account-picker] failed to load accounts:', e);
    }
  };

  const pickLaunchAccount = (account: LaunchAccount) => {
    if (!launchPicker) return;
    window.electronAPI.launchNewClaudeSession(launchPicker.path, account.label);
    setLaunchPicker(null);
  };

  const ref = useRef(null);
  const sessionSearchRef = useRef<HTMLInputElement>(null);
  const ignoreMouseEnterRef = useRef(false);
  // The command palette's input (command-palette-ui.tsx), while it is open.
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const forceFocusOnInput = () => {
    if (modeRef.current === 'terminal') return; // terminal handles its own focus
    if (paletteInputRef.current) {
      paletteInputRef.current.focus();
    } else if (modeRef.current === 'sessions') {
      sessionSearchRef.current?.focus();
    } else {
      ref.current?.focus();
    }
  };

  // Read initial mode from URL hash (set by main process) to avoid flash
  const initialMode = (() => {
    const hash = window.location.hash; // e.g. #mode=sessions
    const match = hash.match(/mode=(\w+)/);
    const m = match?.[1];
    return startTab(normalizeDefaultTab(m), readShowProjectsTab(window.localStorage));
  })();
  const [mode, setMode] = useState<SwitcherMode>(initialMode);
  // Settings → General → "Projects tab" (docs/ui-overhaul-2026-12.md).
  const [showProjectsTab, setShowProjectsTab] = useState(() => readShowProjectsTab(window.localStorage));
  const showProjectsTabRef = useRef(showProjectsTab);
  useEffect(() => {
    showProjectsTabRef.current = showProjectsTab;
  }, [showProjectsTab]);
  useEffect(() => {
    const onChange = (e: Event) => {
      const show = (e as CustomEvent<boolean>).detail !== false;
      setShowProjectsTab(show);
      // Hidden while Projects is on screen: leave it, or its button would stay
      // in the header until the next tab switch. ⌘1 can still open it later.
      const tab = startTab(modeRef.current, show);
      if (tab === modeRef.current) return;
      modeRef.current = tab;
      setMode(tab);
      fetchClaudeSessions();
    };
    window.addEventListener(SHOW_PROJECTS_TAB_EVENT, onChange);
    return () => window.removeEventListener(SHOW_PROJECTS_TAB_EVENT, onChange);
  }, []);
  // Main reads the Term tab's own shell for the copy-session shortcut only
  // while Term is the tab on screen.
  useEffect(() => {
    window.electronAPI.reportSwitcherMode?.(mode);
  }, [mode]);
  const [inputValue, setInputValue] = useState('');
  const [sessionSearchValue, setSessionSearchValue] = useState('');
  const [selectedOptions, setSelectedOptions] = useState([]);
  const [pathInfoArray, setPathInfoArray] = useState<VSWindowModel[]>([]);
  const [workingFolderPath, setWorkingFolderPath] = useState('');
  const [workingPathInfoArray, setWorkingPathInfoArray] = useState<string[]>(
    [],
  );
  const [projectBranches, setProjectBranches] = useState<Record<string, string>>({});
  const [activeIDEFolders, setActiveIDEFolders] = useState<Set<string>>(new Set());
  const [allSessions, setAllSessions] = useState<ListViewSession[]>([]);
  // False until the first read of the session list returns, so an empty
  // list says "Reading sessions…" rather than "no sessions".
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [sessions, setSessions] = useState<ListViewSession[]>([]);
  const [selectedSessionIndex, setSelectedSessionIndex] = useState(-1);
  // Row density (src/row-density.ts): compact rows open their preview lines
  // on the row the KEYBOARD selected, never on a hover-selected one.
  const [rowDensity, setRowDensity] = useState<RowDensity>(() => readRowDensity(window.localStorage));
  useEffect(() => {
    const onChange = (e: Event) => setRowDensity((e as CustomEvent<RowDensity>).detail === 'comfortable' ? 'comfortable' : 'compact');
    window.addEventListener(ROW_DENSITY_EVENT, onChange);
    return () => window.removeEventListener(ROW_DENSITY_EVENT, onChange);
  }, []);
  const [expandedIndex, setExpandedIndex] = useState(-1);
  // The index a hover selected, or -1. An index rather than a flag: a flag
  // left set by a hover could swallow the next selection change that was not
  // a hover (one from a timeout, say), and the open row would not follow it.
  const hoverSelectRef = useRef(-1);
  // The index ↑↓ / PageUp / PageDown last selected, or -1 once anything
  // else changed the selection (a hover, a click on a header, a search, a
  // fold): `r` opens the quick reply only on a row the keyboard chose
  // (reply-sender.ts, quickReplyKeyOpens). Set where the keys compute the
  // index, cleared by the effect below — not by each pointer handler, which
  // a new one would forget.
  const keyboardIndexRef = useRef(-1);
  useEffect(() => {
    if (keyboardIndexRef.current !== selectedSessionIndex) keyboardIndexRef.current = -1;
  }, [selectedSessionIndex]);
  // The quick reply (`r`): a box under one rendered row (by `sessionRowKey`).
  const [quickReply, setQuickReply] = useState<IdentityTarget | null>(null);
  // Is its row on screen in THIS render? Set while the rows are built; a box
  // whose row was filtered out, folded or dropped is closed (effect below).
  const quickReplyShownRef = useRef(false);
  quickReplyShownRef.current = false;
  useEffect(() => {
    if (quickReply && !quickReplyShownRef.current) setQuickReply(null);
  });
  // The pointer (src/hover-selection.ts): where it is now, and where it was
  // when the selection last changed. The mouse selects a row only after the
  // pointer travelled from the anchor, not when a row slid under it.
  const pointerNowRef = useRef<PointerPoint | null>(null);
  const pointerAnchorRef = useRef<PointerPoint | null>(null);
  useEffect(() => {
    const hovered = hoverSelectRef.current;
    hoverSelectRef.current = -1;
    if (hovered === selectedSessionIndex) return;
    setExpandedIndex(selectedSessionIndex);
    // A selection the mouse did not make: jitter from here on is not a move.
    pointerAnchorRef.current = pointerNowRef.current;
  }, [selectedSessionIndex]);
  useEffect(() => {
    // Bubble phase on window: runs after React's row handlers for the same
    // event. The first point after the window shows becomes the anchor.
    const onMove = (e: MouseEvent) => {
      pointerNowRef.current = { x: e.clientX, y: e.clientY };
      if (!pointerAnchorRef.current) pointerAnchorRef.current = pointerNowRef.current;
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, []);
  // Clearing the search closes the open row: the list underneath is a
  // different list, and its first row was not chosen with the keyboard.
  const searchingForExpandRef = useRef(false);
  useEffect(() => {
    const searching = sessionSearchValue.trim().length > 0;
    if (searchingForExpandRef.current && !searching) setExpandedIndex(-1);
    searchingForExpandRef.current = searching;
  }, [sessionSearchValue]);
  const [sessionPreview, setSessionPreview] = useState<SessionPreviewSettings>(DEFAULT_SESSION_PREVIEW);
  const [customTitles, setCustomTitles] = useState<Record<string, string>>({});
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [prLinks, setPrLinks] = useState<Record<string, { prNumber: number; prUrl: string }>>({});
  const [assistantResponses, setAssistantResponses] = useState<Record<string, string>>({});
  const [terminalApps, setTerminalApps] = useState<Record<string, string>>({});
  const [sessionStatuses, setSessionStatuses] = useState<Record<string, string>>({});
  // Read by the search matcher (is:waiting / working / idle), which runs from
  // timeouts: a ref, written in an effect like the other mirrored state.
  const sessionStatusesRef = useRef<Record<string, string>>({});
  useEffect(() => {
    sessionStatusesRef.current = sessionStatuses;
  }, [sessionStatuses]);
  const [searchSnippets, setSearchSnippets] = useState<Record<string, SearchHit>>({});
  // Mirrored for applySearchFilter (stale-closure trap, see sessionSearchRef2).
  const searchSnippetsRef = useRef<Record<string, SearchHit>>({});
  // `text:` mode (full-text index): a separate result set, best match first.
  const [fullText, setFullText] = useState<FullTextState | null>(null);
  const fullTextRef = useRef<FullTextState | null>(null);
  // The query those snippets answer: while a new query's search is in
  // flight they still belong to the previous one.
  const searchSnippetsQueryRef = useRef('');
  // The hook statuses as last received. The dot colour is a function of the
  // clock as well (the stale-working rule, #110), so it is re-derived from
  // these on a timer — nothing else fires while a session just sits.
  const rawStatusesRef = useRef<Record<string, any>>({});
  // The same entries, for what a row shows beyond the colour: the Term tab's
  // program-reported state and line (OSC 7501, src/program-status.ts).
  const [statusEntries, setStatusEntries] = useState<Record<string, any>>({});
  const applyStatuses = (rawStatuses: Record<string, any>) => {
    rawStatusesRef.current = rawStatuses;
    setStatusEntries(rawStatuses);
    setSessionStatuses(deriveDotStatuses(rawStatuses));
  };
  useEffect(() => {
    const timer = setInterval(() => {
      const next = deriveDotStatuses(rawStatusesRef.current);
      setSessionStatuses((prev) => (sameStatuses(prev, next) ? prev : next));
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  // The header's ⤢ (normal mode). `invoke` rejects when the main handler
  // throws; neither activation path wants an unhandled rejection for it.
  const resetWindowBounds = async () => {
    try {
      await window.electronAPI.resetSwitcherWindowBounds();
    } catch (err) {
      console.warn('[switcher] reset window bounds failed:', err);
    }
  };
  // Issue #146: order results by when the match happened instead of the
  // session's last activity. Off by default — "what was I just working on"
  // is the commoner question, and it wants last activity.
  const [sortByMatch, setSortByMatch] = useState(false);
  const sortByMatchRef = useRef(false);
  // Which of a session's hits the row shows, and whether its context
  // (the prompts before and after) is unfolded.
  const [hitIndex, setHitIndex] = useState<Record<string, number>>({});
  const [expandedHits, setExpandedHits] = useState<Set<string>>(new Set());
  const [minorsExpanded, setMinorsExpanded] = useState(false);
  // Folding waits for the first active-session detection so a just-started
  // (≤2 msgs, not-yet-detected) session is never folded away at app start.
  const [activeDetectionReady, setActiveDetectionReady] = useState(false);
  // Pin/hide marks (PR-2), pushed from main via fs.watch on session-marks.json
  const [sessionMarks, setSessionMarks] = useState<{
    pins: Record<string, { pinnedAt: string; cwd: string; accountLabel?: string; group?: string | null }>;
    hidden: string[];
  }>({ pins: {}, hidden: [] });
  // False until the first getSessionMarks() response lands. Before that an
  // empty pin set means "not known yet", not "no pins".
  const [marksLoaded, setMarksLoaded] = useState(false);
  // Set by the first fs.watch push; makes the initial read's response stale.
  const marksPushSeenRef = useRef(false);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(() => {
    try {
      return localStorage.getItem('codev-pinned-collapsed') === '1';
    } catch {
      return false;
    }
  });
  // Browse/search SCOPE: while on, only pinned sessions are listed and the
  // search box searches inside them. Independent of the collapse toggle, which
  // only decides whether pins are grouped at the top or left in time order.
  const [pinnedOnly, setPinnedOnly] = useState(() => {
    try {
      return localStorage.getItem('codev-pinned-only') === '1';
    } catch {
      return false;
    }
  });
  // `by project` (#153): off by default, remembered; folds for this run only.
  const [groupByProject, setGroupByProject] = useState<boolean>(() => {
    try {
      return localStorage.getItem(BY_PROJECT_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set());
  // Named pin groups folded under their sub-header (item 18), by name.
  // A name no pin carries any more is harmless here and simply never shown.
  const [collapsedPinGroups, setCollapsedPinGroups] = useState<Set<string>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(PIN_GROUPS_COLLAPSED_KEY) || '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x: unknown) => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });
  // The "move to group" picker (⌘G, the row menu) and the group rename share
  // one dialog. `active` is the highlighted option (-1 = the typed name).
  const [groupPrompt, setGroupPrompt] = useState<
    | {
        mode: 'assign';
        session: { sessionId: string; project?: string; accountLabel?: string };
        pinned: boolean;
        current: string | null;
        name: string;
        active: number;
      }
    | { mode: 'rename'; from: string; name: string; active: number }
    | null
  >(null);
  // Group header actions armed by a first click (same two-step as unpin all).
  const [confirmGroupAction, setConfirmGroupAction] = useState<
    { group: string; action: 'ungroup' | 'unpin' } | null
  >(null);
  // Pinned sessions living outside the loaded list (fetched by id)
  const [extraPinnedSessions, setExtraPinnedSessions] = useState<
    ListViewSession[]
  >([]);
  // Mirrored into a ref: applySearchFilter runs from a debounced timeout and
  // from setState updaters, where reading React state gives the value captured
  // when the callback was created (the stale-closure trap this file has been
  // bitten by twice — see sessionSearchRef2).
  const extraPinnedSessionsRef = useRef<ListViewSession[]>([]);
  const extraPinnedKeyRef = useRef('');
  // Overlapping session refreshes (focus, tab switch): only the latest one
  // started applies its answers (latest-gate.ts).
  const detectGateRef = useRef(createLatestGate());
  // The transcript's recap line per session (enrichment), captured into lists.
  const [recaps, setRecaps] = useState<Record<string, { text: string; at: string }>>({});
  // Sessions whose transcript Claude Code cleaned up (#135): marked, and a
  // resume is refused with a hint instead of a terminal that errors out.
  const [expiredSessions, setExpiredSessions] = useState<Record<string, true>>({});
  // Gone from Claude Code but kept in CodeV's transcript archive: resumable.
  const [archivedSessions, setArchivedSessions] = useState<Record<string, true>>({});
  // Live scope (issue #94): only running sessions, with process facts. Not
  // persisted — it describes this moment, not a preference.
  const [liveOnly, setLiveOnly] = useState(false);
  const liveOnlyRef = useRef(false);
  // Per-row process figures inside the live scope. Off by default: memory
  // and uptime track message count closely enough that on most rows they
  // are noise (user verdict, second live test); the one number that says
  // whether there is a problem is the total beside the search box, which
  // stays. Persisted — a preference, not a moment.
  const [liveStats, setLiveStats] = useState(() => {
    try {
      return localStorage.getItem('codev-live-stats') === '1';
    } catch {
      return false;
    }
  });
  const [liveReport, setLiveReport] = useState<LiveReport | null>(null);
  // Saved session lists (issue #145), pushed from main via fs.watch.
  const [sessionLists, setSessionLists] = useState<SessionList[]>([]);
  const [listsLoaded, setListsLoaded] = useState(false);
  const listsPushSeenRef = useRef(false);
  const [listsExpanded, setListsExpanded] = useState(() => {
    try {
      return localStorage.getItem('codev-lists-expanded') === '1';
    } catch {
      return false;
    }
  });
  const [viewingListId, setViewingListId] = useState<string | null>(null);
  const [confirmDeleteListId, setConfirmDeleteListId] = useState<string | null>(null);
  // "Open the members not running" (issue #145): armed by a first click,
  // fired by the second, same shape as delete. `openingList` while the main
  // process is still staggering the launches.
  const [confirmOpenListId, setConfirmOpenListId] = useState<string | null>(null);
  // Auto backups (session-auto-backup.ts): folded until asked for, and the
  // members of the one being restored that the person unticked.
  const [autoBackupsExpanded, setAutoBackupsExpanded] = useState(false);
  const [uncheckedRestoreIds, setUncheckedRestoreIds] = useState<Set<string>>(() => new Set());
  const [openingList, setOpeningList] = useState(false);
  // "Unpin all" in the pinned header: armed by a first click (disarms by
  // itself after a few seconds), fired by the second. Then an Undo line holds
  // the removed pin records for a short while.
  const [confirmUnpinAll, setConfirmUnpinAll] = useState(false);
  const [pinsUndo, setPinsUndo] = useState<{
    removed: Record<string, { pinnedAt: string; cwd: string; accountLabel?: string; group: string | null }>;
    count: number;
    wasPinnedOnly: boolean;
  } | null>(null);
  // The query-language cheat sheet under the search box (issue #140).
  const [searchHelpOpen, setSearchHelpOpen] = useState(false);
  // Command mode of the search box (commands.ts, command-palette-ui.tsx).
  // `key` remounts the palette, so a second ⌘K / > starts it afresh. The
  // search text is never touched on the way in, so leaving restores it.
  const [palette, setPalette] = useState<{ query: string; key: number } | null>(null);
  const paletteOpenRef = useRef(false);
  const [commandMru, setCommandMru] = useState<string[]>(() => {
    try {
      return parseMru(localStorage.getItem(MRU_KEY), COMMAND_IDS);
    } catch {
      return [];
    }
  });
  // What the palette shows that lives in main: read each time it opens.
  const [paletteInfo, setPaletteInfo] = useState<{
    remoteAccess: CommandState['remoteAccess'];
    archive: CommandState['archive'];
    defaultTerminal: string;
  }>({ remoteAccess: 'unknown', archive: 'unknown', defaultTerminal: 'iterm2' });
  // Width of the sessions list, for width-aware line caps (issue #148).
  // 0 until measured, which the cap scale treats as the default width.
  const sessionListRef = useRef<HTMLDivElement | null>(null);
  const [sessionListWidth, setSessionListWidth] = useState(0);
  useEffect(() => {
    const el = sessionListRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      setSessionListWidth((prev) => (Math.abs(prev - w) > 8 ? w : prev));
    });
    ro.observe(el);
    return () => ro.disconnect();
  });
  const [listsNotice, setListsNotice] = useState<string | null>(null);
  // Set when the lists store exists but cannot be trusted as written — a
  // file an earlier build wrote, or hand-edited. Persistent until repaired
  // or until a readable store is pushed; carries what a repair would keep.
  const [listsStoreProblem, setListsStoreProblem] = useState<{
    parseable: boolean;
    rawLists: number;
    rawMembers: number;
    keptLists: number;
    keptMembers: number;
  } | null>(null);
  // One dialog for two jobs: naming a new list (`count` set) and renaming an
  // existing one (`renameId` set). Same input, same keys, one code path.
  const [saveListPrompt, setSaveListPrompt] = useState<{
    name: string;
    count: number;
    renameId?: string;
  } | null>(null);
  // Rows a scope needs that are outside the loaded list (list members, live
  // sessions older than the window), fetched by id — same mechanism as pins.
  const [extraScopeSessions, setExtraScopeSessions] = useState<ListViewSession[]>([]);
  const extraScopeSessionsRef = useRef<ListViewSession[]>([]);
  const extraScopeKeyRef = useRef('');
  const viewingListRef = useRef<SessionList | null>(null);
  // Keep the selection on the same session after pin/hide reshuffles the list
  const reanchorSelectionRef = useRef<string | null>(null);
  const hoverSuppressTokenRef = useRef(0);
  const modeRef = useRef<SwitcherMode>(initialMode);
  const activeStateRef = useRef<Record<string, number>>({});
  const allSessionsRef = useRef<ListViewSession[]>([]);
  // The idle timestamp last seen per session (idle-refresh.ts); null until
  // the first status snapshot is the baseline.
  const idleSeenRef = useRef<IdleSeen | null>(null);
  // #105: a working session's reply line follows its transcript — one timer
  // for the list, reading only the working sessions (live-preview.ts).
  useEffect(() => {
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      const working = workingSessionsToRefresh(rawStatusesRef.current, allSessionsRef.current);
      if (working.length === 0) return;
      inFlight = true;
      window.electronAPI
        .loadLastAssistantResponses(working)
        .then((fresh: Record<string, string>) => {
          setAssistantResponses((prev: Record<string, string>) => mergeChangedResponses(prev, fresh));
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, LIVE_PREVIEW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);
  const sessionSearchRef2 = useRef(''); // tracks current search value for use in closures
  const deepSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deepSearchSeqRef = useRef(0);
  // Bumped when a deep-search response lands, so the single filtering site
  // (the refresh effect) reruns with current state instead of a stale closure.
  const [deepSearchRev, setDeepSearchRev] = useState(0);
  const deepMatchesRef = useRef<ListViewSession[]>([]); // latest main-side full-prompt matches
  // Set true when a session is opened; on the next window show, clear the search so
  // returning to Sessions shows the full list. Toggling away without selecting keeps it.
  const clearSessionSearchOnShowRef = useRef(false);
  const [currentAppMode, setCurrentAppMode] = useState('menubar');
  const [modeBanner, setModeBanner] = useState<string | null>(null);
  const [quickSwitcherShortcut, setQuickSwitcherShortcut] = useState('');
  const [commandPaletteShortcut, setCommandPaletteShortcut] = useState('');
  const [settingsOpenToTab, setSettingsOpenToTab] = useState<SettingsSection | null>(null);
  // Settings is a layer too (layerOwnsKeyboard).
  const [settingsOpen, setSettingsOpen] = useState(false);
  const bannerTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Session identity: right-click copy menu, ⌘⇧C, detail view (⌘I / ⌘→).
  const flashBanner = useCallback((msg: string) => {
    if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
    setModeBanner(msg);
    bannerTimeoutRef.current = setTimeout(() => setModeBanner(null), 3000);
  }, []);
  // Pin-group items for the row menu. Through a ref: the hook runs here, above
  // the pin state and handlers it needs, so it reads the latest assignment
  // (made further down in this render) rather than closing over them.
  const pinGroupMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // The same for "Stop process…" on a session whose terminal is gone (#94).
  const terminalGoneMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // "Reply here" (the quick reply, `r`).
  const quickReplyMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // And "Attach in a new tab" on a background session (`claude --bg`).
  const backgroundMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // "Branched from" in the details (#142 C1) selects the parent's row.
  const showSessionRef = useRef<(sessionId: string) => boolean>(() => false);
  const identityUi = useSessionIdentityUi({
    notify: flashBanner,
    restoreFocus: forceFocusOnInput,
    extraItems: (target) => [
      ...quickReplyMenuItemsRef.current(target),
      ...pinGroupMenuItemsRef.current(target),
      ...terminalGoneMenuItemsRef.current(target),
      ...backgroundMenuItemsRef.current(target),
    ],
    showSession: (sessionId) => showSessionRef.current(sessionId),
  });

  const updateWorkingPathUIAndList = async (path: string) => {
    setWorkingFolderPath(path);

    if (path) {
      searchWorkingFolder(path);
    }
  };

  const fetchRecentProjectRecord = async () => {
    fetchVSCodeBasedIDESqlite(); //retryFetchRecentProjectRecord();
  };

  // Sessions the ps join saw running — the `is:live` answer, and the "not
  // running" side of opening a list. A registration-only fallback for the
  // moment before the first report lands.
  const liveSessionIds = () => {
    const ids = new Set<string>();
    for (const p of liveReport?.live ?? []) if (p.sessionId) ids.add(p.sessionId);
    if (!liveReport) for (const id of Object.keys(activeStateRef.current)) ids.add(id);
    return ids;
  };
  // Sessions whose every running process has lost its terminal (the grey
  // dot). Cached per live report: the search filter asks once per row.
  const terminalGoneCacheRef = useRef<{ report: unknown; ids: Set<string> }>({ report: null, ids: new Set() });
  const terminalGoneIds = (): Set<string> => {
    if (terminalGoneCacheRef.current.report !== liveReport) {
      const gone = new Set<string>();
      const alive = new Set<string>();
      for (const p of liveReport?.live ?? []) {
        if (!p.sessionId) continue;
        (p.terminalGone ? gone : alive).add(p.sessionId);
      }
      for (const id of alive) gone.delete(id);
      terminalGoneCacheRef.current = { report: liveReport, ids: gone };
    }
    return terminalGoneCacheRef.current.ids;
  };
  const isRunning = (s: { sessionId: string; isActive?: boolean }, liveIds: Set<string>) =>
    liveIds.has(s.sessionId) || (!liveReport && !!s.isActive);

  // The SAME matcher the main-side search runs (session-search.ts), over
  // what this side has: first/last prompt, enrichment, a saved-list member's
  // captured fields, and the two things only this side can judge — `is:live`
  // (the ps join) and `is:pinned` (the pin store). The session id is
  // searchable too, by the prefix rule in matchesSessionId (#142).
  // The title a row is searched (and ranked) by: enrichment first, else what
  // a saved list captured for a member whose session is gone.
  const searchTitleOf = (s: any): string | undefined =>
    customTitles[s.sessionId] || (s.__listMember as SessionListMember | undefined)?.title;
  const filterSessionsLocally = (allItems: any[], query: string) => {
    const parsed = parseQuery(query);
    if (isEmptyQuery(parsed)) return allItems;
    const matcher = compileQuery(parsed);
    const liveIds = liveSessionIds();
    return allItems.filter((s) => {
      const id = s.sessionId;
      const prInfo = prLinks[id];
      const entrypoint = (s as any).entrypoint;
      const terminalBadge =
        terminalApps[id] ||
        (entrypoint === 'claude-vscode' ? 'vscode' : entrypoint === 'claude-desktop' ? 'desktop' : '');
      // A saved-list member whose session is gone has only what was captured;
      // search those fields too, or a query on its captured title drops it.
      const captured = s.__listMember as SessionListMember | undefined;
      const title = searchTitleOf(s);
      const branch = branches[id] || captured?.branch;
      const recap = recaps[id]?.text || captured?.recap?.text;
      const prompts = [s.firstUserMessage, s.lastUserMessage, captured?.lastUserMessage].filter(
        (p): p is string => !!p,
      );
      const text = [
        s.projectName,
        s.project,
        s.firstUserMessage,
        s.lastUserMessage,
        title,
        branch,
        prInfo ? `PR #${prInfo.prNumber} ${prInfo.prUrl}` : '',
        assistantResponses[id],
        terminalBadge,
        recap,
        captured?.lastAssistantMessage,
      ]
        .filter(Boolean)
        .join('\n');
      return matcher.test({
        sessionId: id,
        text,
        title,
        branch,
        project: `${s.projectName ?? ''} ${s.project ?? ''}`,
        account: s.accountLabel,
        recap,
        prompts,
        hasPr: !!prInfo,
        // This side has no mined references; the badge is the repo context.
        repos: sessionRepos(prInfo?.prUrl),
        isLive: isRunning(s, liveIds),
        isPinned: id in sessionMarks.pins,
        status: effectiveStatus(sessionStatusesRef.current[id], terminalGoneIds().has(id)),
        group: groupKeyOf(sessionMarks.pins[id]?.group) ?? undefined,
        lastTimestamp: s.lastTimestamp,
      });
    });
  };

  // Union of the local field filter and the latest main-side full-prompt search
  // results (issue #131). Deep matches outside the loaded list are appended,
  // then everything re-sorts into the usual recency order, title hits first.
  const applySearchFilter = (allItems: any[], query: string) => {
    // `text:` mode: the index decides which sessions and in what order; the
    // main side already applied every other term but `is:` and `group:`,
    // which only this side can judge (docs/transcript-search-design.md). Until the first
    // answer for a new query lands, the previous answer stays on screen.
    const parsedQ = parseQuery(query);
    if (hasFullText(parsedQ)) {
      const res = fullTextRef.current?.response;
      if (!res || res.ok === false) return [];
      const loaded = new Map(allItems.map((s: any) => [s.sessionId, s]));
      const liveIds = liveSessionIds();
      const restQuery = rendererOnlyQuery(parsedQ);
      const isMatcher = restQuery ? compileQuery(restQuery) : null;
      return res.sessions
        .map((s: any) => ({
          ...(loaded.get(s.sessionId) ?? s),
          isActive: s.sessionId in activeStateRef.current,
          activePid: activeStateRef.current[s.sessionId],
        }))
        .filter(
          (s: any) =>
            !isMatcher ||
            isMatcher.test({
              sessionId: s.sessionId,
              text: '',
              isLive: isRunning(s, liveIds),
              isPinned: s.sessionId in sessionMarks.pins,
              status: effectiveStatus(sessionStatusesRef.current[s.sessionId], terminalGoneIds().has(s.sessionId)),
              group: groupKeyOf(sessionMarks.pins[s.sessionId]?.group) ?? undefined,
            }),
        );
    }
    if (!query.trim()) return filterSessionsByQuery(allItems, query);
    // Title hits first, each group in the order below
    // produced (recency, or match time). A row counts as a title hit when
    // this side sees the query in its title, or the main side said so (it
    // knows titles of sessions this side has not enriched yet).
    const parsed = parsedQ;
    return titleMatchesFirst(
      filterSessionsByQuery(allItems, query),
      (s: any) =>
        matchedInTitle(searchTitleOf(s), parsed, sessionRepos(prLinks[s.sessionId]?.prUrl)) ||
        (searchSnippetsQueryRef.current === query &&
          !!searchSnippetsRef.current[s.sessionId]?.reasons?.includes('title')),
    );
  };
  const filterSessionsByQuery = (allItems: any[], query: string) => {
    // Pins outside the loaded window are only in the by-id fetch, and their
    // title / branch / PR live in renderer enrichment the main-side prompt
    // search cannot see — without widening the candidate set here, searching
    // for such a pin's title finds nothing, and in pinned-only mode that reads
    // as "no pinned session matches" for a pin that is visible while browsing.
    // Only while a query is live: this runs on every keystroke including the
    // one that empties the box, and widening the browse list is not this
    // function's job.
    // While viewing a saved list, members the by-id fetch could not resolve
    // exist only as captured records; give them a placeholder row here so a
    // query on a captured field keeps them, the way the list view itself
    // renders them. mergeSessionsById keeps the first occurrence, so resolved
    // members are untouched.
    const members = viewingListRef.current?.members ?? [];
    const listPlaceholders: ListViewSession[] = members.map((m) => ({
      sessionId: m.sessionId,
      project: m.project,
      projectName: m.projectName,
      firstUserMessage: '',
      lastUserMessage: m.lastUserMessage || '',
      lastTimestamp: m.lastTimestamp,
      messageCount: undefined,
      isActive: false,
      accountLabel: m.accountLabel,
      __listMember: m,
    }));
    // A member that DID resolve to a real row must search its captured
    // fields too (the list view shows the captured recap on that row), so
    // the captured record is attached to the resolved candidate as well.
    const memberById = new Map(members.map((m) => [m.sessionId, m]));
    const withCaptured = (rows: ListViewSession[]) =>
      memberById.size === 0
        ? rows
        : rows.map((s) =>
            memberById.has(s.sessionId) && !s.__listMember
              ? { ...s, __listMember: memberById.get(s.sessionId) }
              : s,
          );
    const candidates = query.trim()
      ? mergeSessionsById(
          withCaptured(
            mergeSessionsById(
              mergeSessionsById(allItems, extraPinnedSessionsRef.current),
              extraScopeSessionsRef.current,
            ),
          ),
          listPlaceholders,
        )
      : allItems;
    const base = filterSessionsLocally(candidates, query);
    if (!query.trim() || deepMatchesRef.current.length === 0) return base;
    const seen = new Set(base.map((s: any) => s.sessionId));
    // The main side judged every term it can see; `is:` and `group:` it
    // cannot (the ps join and the pin store live here), so a deep match still
    // has to pass those before it is appended.
    const restQuery = rendererOnlyQuery(parseQuery(query));
    const isMatcher = restQuery ? compileQuery(restQuery) : null;
    const liveIds = liveSessionIds();
    const extra = deepMatchesRef.current
      .filter((s: any) => !seen.has(s.sessionId))
      .map((s: any) => ({
        ...s,
        isActive: s.sessionId in activeStateRef.current,
        activePid: activeStateRef.current[s.sessionId],
      }))
      .filter(
        (s: any) =>
          !isMatcher ||
          isMatcher.test({
            sessionId: s.sessionId,
            text: '',
            isLive: isRunning(s, liveIds),
            isPinned: s.sessionId in sessionMarks.pins,
            status: effectiveStatus(sessionStatusesRef.current[s.sessionId], terminalGoneIds().has(s.sessionId)),
            group: groupKeyOf(sessionMarks.pins[s.sessionId]?.group) ?? undefined,
          }),
      );
    // Base rows arrive in timeline order; only a merge or a match-time sort
    // needs a re-sort. Match time falls back to last activity for a row whose
    // match was not in a prompt (title, branch, badge).
    if (extra.length === 0 && !sortByMatchRef.current) return base;
    const merged = extra.length === 0 ? [...base] : [...base, ...extra];
    const key = (s: any): number =>
      sortByMatchRef.current
        ? searchSnippetsRef.current[s.sessionId]?.matchedAt || s.lastTimestamp || 0
        : s.lastTimestamp || 0;
    merged.sort((a: any, b: any) => key(b) - key(a));
    return merged;
  };

  // Every enrichment response lands the same way; one function so a field
  // added to the response (recaps) cannot be picked up at three call sites
  // and forgotten at the fourth.
  const applyEnrichment = (enrichment: {
    titles?: Record<string, string>;
    branches?: Record<string, string>;
    prLinks?: Record<string, { prNumber: number; prUrl: string }>;
    recaps?: Record<string, { text: string; at: string }>;
    expired?: Record<string, boolean>;
    archived?: Record<string, boolean>;
  }) => {
    if (enrichment.expired) {
      setExpiredSessions((prev) => mergeExpired(prev, enrichment.expired));
    }
    if (enrichment.archived) {
      setArchivedSessions((prev) => mergeExpired(prev, enrichment.archived));
    }
    if (enrichment.titles && Object.keys(enrichment.titles).length > 0) {
      setCustomTitles((prev: Record<string, string>) => ({ ...prev, ...enrichment.titles }));
    }
    if (enrichment.branches && Object.keys(enrichment.branches).length > 0) {
      setBranches((prev: Record<string, string>) => ({ ...prev, ...enrichment.branches }));
    }
    if (enrichment.prLinks && Object.keys(enrichment.prLinks).length > 0) {
      setPrLinks((prev) => ({ ...prev, ...enrichment.prLinks }));
    }
    if (enrichment.recaps && Object.keys(enrichment.recaps).length > 0) {
      setRecaps((prev) => ({ ...prev, ...enrichment.recaps }));
    }
  };

  // Debounced main-side search over ALL sessions × ALL user prompts.
  const scheduleDeepSearch = (query: string) => {
    if (deepSearchTimerRef.current) clearTimeout(deepSearchTimerRef.current);
    deepMatchesRef.current = [];
    const seq = ++deepSearchSeqRef.current;
    if (!query.trim()) {
      setSearchSnippets({});
      fullTextRef.current = null;
      setFullText(null);
      return;
    }
    if (hasFullText(parseQuery(query))) {
      // Full-text mode: one index search per pause in typing. The main side
      // kills a search still running when the next arrives, and the sequence
      // check drops any answer that is no longer for the current query.
      setSearchSnippets({});
      searchSnippetsRef.current = {};
      const pending = { query, pending: true, response: fullTextRef.current?.response ?? null };
      fullTextRef.current = pending;
      setFullText(pending);
      deepSearchTimerRef.current = setTimeout(async () => {
        const res = await window.electronAPI.searchTranscripts(query);
        if (seq !== deepSearchSeqRef.current || sessionSearchRef2.current !== query) return;
        if (res && res.ok === false && res.reason === 'cancelled') return;
        const next = { query, pending: false, response: res ?? null };
        fullTextRef.current = next;
        setFullText(next);
        setDeepSearchRev((r) => r + 1);
        if (res?.ok) {
          const loaded = new Set(allSessionsRef.current.map((s: any) => s.sessionId));
          const appended = res.sessions.filter((s: any) => !loaded.has(s.sessionId));
          if (appended.length > 0) {
            window.electronAPI.loadSessionEnrichment(appended).then(applyEnrichment);
          }
        }
      }, 250);
      return;
    }
    if (fullTextRef.current) {
      fullTextRef.current = null;
      setFullText(null);
    }
    deepSearchTimerRef.current = setTimeout(async () => {
      const res = await window.electronAPI.searchClaudeSessions(query);
      // Drop stale responses (query changed while this one was in flight)
      if (seq !== deepSearchSeqRef.current || sessionSearchRef2.current !== query) return;
      deepMatchesRef.current = res?.sessions || [];
      searchSnippetsRef.current = res?.snippets || {};
      searchSnippetsQueryRef.current = query;
      setSearchSnippets(res?.snippets || {});
      // Bump a revision instead of filtering here. This callback was created
      // ~180ms + one IPC round-trip ago and closes over the enrichment maps of
      // THAT render, so filtering now would overwrite fresher results with a
      // stale view. The refresh effect below owns the filtering; it runs from
      // a current render, and this is one of its dependencies.
      setDeepSearchRev((r) => r + 1);
      // Lazy-enrich deep matches that aren't in the loaded list. Bounded by
      // the deep-search result cap (100), same magnitude as the initial load.
      const loaded = new Set(
        allSessionsRef.current.map((s: any) => s.sessionId),
      );
      const appended = deepMatchesRef.current.filter(
        (s: any) => !loaded.has(s.sessionId),
      );
      if (appended.length > 0) {
        window.electronAPI.loadSessionEnrichment(appended).then(applyEnrichment);
        window.electronAPI.loadLastAssistantResponses(appended).then((responses: Record<string, string>) => {
          if (responses && Object.keys(responses).length > 0) {
            setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
          }
        });
      }
    }, 180);
  };

  // `sessions` is a materialized filter result, so anything that arrives after
  // the query was typed is invisible to it: the by-id pin fetch, and the
  // title / branch / PR / last-reply enrichment those rows are matched on.
  // Without this, a row that matches only on a late-arriving field stays
  // missing until the next keystroke — and in pinned-only mode that reads as
  // "no pinned session matches" for a pin you can see while browsing.
  useEffect(() => {
    const search = sessionSearchRef2.current;
    if (!search.trim()) return;
    setSessions((prev: any[]) => {
      const next = applySearchFilter(allSessionsRef.current, search);
      // Identical rows in identical order → keep the old array. Some of the
      // deps below are refreshed by polling, and a fresh array every tick
      // would re-render the list for nothing.
      if (
        next.length === prev.length &&
        next.every((s: any, i: number) => s.sessionId === prev[i].sessionId)
      ) {
        return prev;
      }
      return next;
    });
  }, [
    deepSearchRev,
    customTitles,
    branches,
    prLinks,
    recaps,
    assistantResponses,
    terminalApps,
    extraPinnedSessions,
    extraScopeSessions,
    // `is:live` and `is:pinned` read these; a row must (dis)appear when
    // they change, not on the next keystroke. `is:waiting` / `working` /
    // `idle` read the status hook's state.
    liveReport,
    sessionMarks,
    sessionStatuses,
    // Sorting by match time reads the snippets and the toggle.
    searchSnippets,
    sortByMatch,
  ]);

  const isSearchingSessions = sessionSearchValue.trim().length > 0;
  // One parse per render for everything that highlights or annotates a row.
  const parsedSearch = parseQuery(sessionSearchValue);
  const isFullTextSearch = hasFullText(parsedSearch);
  const fullTextMatches =
    fullText?.response && fullText.response.ok ? fullText.response.matches : {};
  // Null while those are still the previous query's: the rows stay, but
  // nothing jumps to them.
  const jumpableMatches = currentFullTextMatches(fullText, sessionSearchValue);
  // ⌘O on a full-text result opens the conversation at its best match — at
  // the end while the answer on screen is still the previous query's.
  // ⌘O on a plain-search result opens it at the most recent matching
  // prompt, or at the end when the title matched (plainSearchJump).
  const withSearchJump = <T extends { sessionId: string }>(t: T | null): T | null => {
    if (!t) return t;
    let jumpTo: JumpTo | null = null;
    if (isFullTextSearch) {
      const best = pickResultSnippets(jumpableMatches?.[t.sessionId]?.snippets ?? [], 1)[0];
      jumpTo = best ? jumpOf(best, parsedSearch.link[0]) : null;
    } else {
      const current = searchSnippetsQueryRef.current === sessionSearchValue;
      jumpTo = current ? plainSearchJump(searchSnippets[t.sessionId], highlightNeedles(parsedSearch)) : null;
    }
    return jumpTo ? { ...t, jumpTo } : t;
  };
  const searchHighlightWords = highlightNeedles(parsedSearch);
  const searchWordsLower = searchHighlightWords.map((w) => w.toLowerCase());
  // One rule for every length-capped line in a row: while searching, the window
  // moves to the first match so you can see WHY the row is in the results;
  // otherwise it keeps both ends, because these titles put the newest step last.
  // Issue #148 step 2: the caps are in characters, tuned for the default
  // 800px window. A wider window scales them up (never down — the constants
  // stay the floor), measured off the list container, so a resize actually
  // shows more of each line instead of more empty space to its right.
  const capScale = Math.max(1, sessionListWidth / 760);
  const fitToRow = (text: string, max: number) => {
    const cap = Math.round(max * capScale);
    return isSearchingSessions
      ? windowAroundMatch(text, searchWordsLower, cap)
      : truncateMiddle(text, cap);
  };
  const hiddenSet = new Set(sessionMarks.hidden);
  const hasPins = Object.keys(sessionMarks.pins).length > 0;
  const viewingList =
    viewingListId ? sessionLists.find((l) => l.id === viewingListId) ?? null : null;
  const manualLists = sessionLists.filter((l) => l.kind !== 'auto');
  const autoLists = sessionLists.filter((l) => l.kind === 'auto');
  // Mirrored into a ref for applySearchFilter, which runs from debounced
  // timeouts and setState updaters (the stale-closure trap, see above).
  // Written in an effect, not during render: with concurrent rendering a
  // render can be abandoned, and a ref written by it would leave those
  // callbacks filtering against a list that was never committed.
  useEffect(() => {
    viewingListRef.current = viewingList;
  }, [viewingList]);
  // Process facts by session, plus a synthetic row for every running process
  // that has no session row to carry them: no id at all (the "unregistered"
  // case the live view exists for), or an id the session list does not know —
  // a session with no prompt yet, or one the by-id fetch has not returned.
  // Either way the live scope must show every process the chip counted; the
  // first live test caught "33 live" beside a 32-row list.
  const liveBySession: Record<string, LiveRowInfo> = {};
  // Waiting for you: the status hook says needs-attention and the session's
  // terminal is still there (a terminal-gone session's dot is grey, and
  // nobody can answer it). One rule for the chip, the live-scope order and
  // compact rows.
  const isWaitingId = (id: string) =>
    effectiveStatus(sessionStatuses[id], terminalGoneIds().has(id)) === 'needs-attention';
  const liveOrphans: ListViewSession[] = [];
  const knownById = new Map<string, ListViewSession>();
  for (const s of allSessions) knownById.set(s.sessionId, s);
  for (const s of extraScopeSessions) {
    if (!knownById.has(s.sessionId)) knownById.set(s.sessionId, s);
  }
  // Which process represents a session that has several? The one the
  // registration-based detection mapped to it — IF that pid is still in the
  // live report; the detection's map is cached and can name a process that
  // has since been replaced. Otherwise the first live process on that id.
  // Choosing from the report, not the cache, is what keeps a stale map from
  // classifying every current process as an "extra" row.
  const livePidsById = new Map<string, number[]>();
  for (const p of liveReport?.live ?? []) {
    if (!p.sessionId) continue;
    const pids = livePidsById.get(p.sessionId) ?? [];
    pids.push(p.pid);
    livePidsById.set(p.sessionId, pids);
  }
  const representativeOf = (id: string): number | undefined => {
    const pids = livePidsById.get(id) ?? [];
    const mapped = activeStateRef.current[id];
    return mapped !== undefined && pids.includes(mapped) ? mapped : pids[0];
  };
  for (const p of liveReport?.live ?? []) {
    const info: LiveRowInfo = {
      pid: p.pid,
      rssKb: p.rssKb,
      tty: p.tty,
      uptimeSec: p.uptimeSec,
      registered: p.registered,
      ...(p.terminalGone ? { terminalGone: true } : {}),
      ...(p.background ? { background: true } : {}),
      ...(p.background && p.viewer?.terminal ? { viewerTerminal: p.viewer.terminal } : {}),
      ...(p.background && p.viewer ? { hasViewer: true } : {}),
      ...(p.background && p.branchedFrom ? { branchedFrom: p.branchedFrom } : {}),
    };
    const id = p.sessionId;
    const known = id ? knownById.get(id) : undefined;
    if (id && known) {
      // A real row represents ONE process. Any other process on the same id
      // (a resumed copy, a /branch parent and child) gets a row of its own —
      // the chip counts processes, so the list must show processes, and the
      // memory total must add every one of them.
      if (representativeOf(id) === p.pid) {
        liveBySession[id] = info;
        continue;
      }
      liveOrphans.push({
        ...known,
        isActive: true,
        activePid: p.pid,
        __live: info,
        __liveExtra: true,
      });
      continue;
    }
    if (id && representativeOf(id) === p.pid) liveBySession[id] = info;
    liveOrphans.push({
      sessionId: id || `pid:${p.pid}`,
      project: p.cwd || '',
      projectName: (p.cwd || '').split('/').filter(Boolean).pop() || `pid ${p.pid}`,
      accountLabel: p.accountLabel,
      accountIsAnchor: p.accountIsAnchor,
      firstUserMessage: '',
      lastUserMessage: '',
      lastTimestamp: 0,
      messageCount: undefined,
      isActive: true,
      activePid: p.pid,
      __liveOrphan: !id,
      __live: info,
    });
  }
  // The pid of a running background session (`claude --bg`) a row stands
  // for, or undefined: such a row attaches instead of switching.
  const backgroundPidOf = (s: any): number | undefined => {
    if (!s?.isActive) return undefined;
    const info: LiveRowInfo | undefined = s.__live || liveBySession[s.sessionId];
    return info?.background ? info.pid : undefined;
  };
  // A live session older than the loaded window is only in the by-id fetch;
  // widen the browse list so the live scope can see it (search widens its
  // own candidates the same way).
  const scopedSessions =
    liveOnly && !viewingList && !isSearchingSessions
      ? mergeSessionsById(sessions, extraScopeSessions)
      : sessions;
  // Which rows appear, in which group, in which order — one pure function so
  // the browse-state matrix (search x scopes x grouped) is testable without
  // running the app. See src/session-list-view.ts.
  const {
    pinnedRows,
    visiblePinnedRows,
    pinSections,
    minorSessions,
    displayedSessions,
    minorFoldHeaderIndex,
    hiddenMinorCount,
    pinnedOnlyActive,
    liveOnlyActive,
    listViewActive,
    canGroupPins,
    projectGroups,
    listedCount,
    foldedCount,
  } = buildSessionListView({
    sessions: scopedSessions,
    allSessions,
    extraPinnedSessions,
    pins: sessionMarks.pins,
    hidden: sessionMarks.hidden,
    activePids: activeStateRef.current,
    hasCustomTitle: (id: string) => !!customTitles[id],
    hasPrLink: (id: string) => !!prLinks[id],
    isSearching: isSearchingSessions,
    pinnedOnly,
    pinnedCollapsed,
    minorsExpanded,
    activeDetectionReady,
    liveOnly,
    isWaiting: (id: string) => isWaitingId(id),
    liveBySession,
    liveOrphans,
    collapsedPinGroups,
    viewingList,
    extraListSessions: extraScopeSessions,
    groupByProject,
    collapsedProjects,
  });
  const liveCount = liveReport
    ? liveReport.live.length
    : Object.keys(activeStateRef.current).length;
  // Running sessions waiting for you (a permission prompt, a question): the
  // one state that asks for action, so it gets its own chip in the search
  // row whenever it is not zero. Clicking it searches `is:waiting`.
  const waitingIds = [...liveSessionIds()].filter(isWaitingId).sort();
  const waitingCount = waitingIds.length;
  const waitingKey = waitingIds.join(',');
  // The chip's own set: a compact row opens for exactly the sessions the
  // `N waiting` chip counts (the live report), not the detection cache.
  const waitingIdSet = new Set(waitingIds);
  // A session starting or stopping to wait moves rows: in the live scope it
  // reorders them (waiting first), in compact mode it opens or closes a row.
  // Keep the selection on the same SESSION (a position would now name a
  // different one, and Enter / ⌘O / ⌘D would act on it), and ignore the
  // mouseenter Chromium fires on the row that slides under a still pointer.
  const selectedIdRef = useRef<string | null>(null);
  const firstWaitingKeyRef = useRef(true);
  useEffect(() => {
    if (firstWaitingKeyRef.current) {
      firstWaitingKeyRef.current = false;
      return;
    }
    suppressHoverSelection();
    const id = selectedIdRef.current;
    if (!id) return;
    let next = -1;
    for (let i = displayedSessions.length - 1; i >= 0; i--) {
      if (displayedSessions[i].sessionId === id) {
        next = i;
        break;
      }
    }
    if (next >= 0 && next !== selectedSessionIndex) setSelectedSessionIndex(next);
    // Only the waiting set triggers this; the list and index are read as of now.
  }, [waitingKey]);
  // Declared after the effect above, so that effect still sees the id the
  // selection had BEFORE this render's reorder.
  useEffect(() => {
    selectedIdRef.current = displayedSessions[selectedSessionIndex]?.sessionId ?? null;
  });
  // Width the in-box chips need (see the search box): `by match` while
  // searching, `save list…` while a scope or a search is on.
  const searchBoxPadRight =
    12 +
    (isSearchingSessions ? 70 : 0) +
    ((liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive ? 74 : 0);
  const previewOpenFor = (session: any, index: number) =>
    showsPreviewLines({
      density: rowDensity,
      keyboardSelected: index === expandedIndex,
      waiting: waitingIdSet.has(session.sessionId),
    });
  const toggleWaitingScope = () =>
    setSessionSearchText(sessionSearchValue.trim() === 'is:waiting' ? '' : 'is:waiting');
  // Swap and pressure level from the live report. A chip only when the
  // machine is actually under pressure (level warn/critical, or swap past
  // 8GB — the reference machine was stuttering at 13–18GB); the plain
  // figures live in the live chip's tooltip so the row stays quiet otherwise.
  const memory = liveReport?.memory;
  // Both swap figures are the whole machine's (`vm.swapusage` has no
  // per-process view), and beside `● N live` they read as Claude Code's own
  // (#156), so the scope is stated, not left to be inferred.
  const memorySummary = memory
    ? `machine swap ${formatMb(memory.swapUsedMb * 1024)} in use by every app, not only Claude Code (swap file ${formatMb(memory.swapTotalMb * 1024)}, grows on demand, not a limit) · pressure ${memory.level >= 4 ? 'critical' : memory.level >= 2 ? 'warn' : 'normal'}`
    : '';
  const memoryWarning =
    memory && (memory.level >= 2 || memory.swapUsedMb > 8 * 1024)
      ? {
          critical: memory.level >= 4,
          label: `${memory.level >= 4 ? '⚠ ' : ''}swap ${formatMb(memory.swapUsedMb * 1024)}`,
          detail: memorySummary,
        }
      : null;
  // Live rows that share a title (typically /branch siblings, issue #142 C0)
  // get a tty tag so they can be told apart on screen; the tty is also what
  // the switch now matches on, so the tag names the thing the click uses.
  const liveTitleDupes = (() => {
    const seen = new Map<string, number>();
    for (const s of displayedSessions) {
      if (!s.isActive) continue;
      const t = customTitles[s.sessionId] || s.__listMember?.title;
      if (t) seen.set(t, (seen.get(t) ?? 0) + 1);
    }
    return new Set([...seen].filter(([, n]) => n > 1).map(([t]) => t));
  })();
  // The terminal badge only when the rows on screen use more than one
  // terminal (src/terminal-badge.ts).
  const terminalBadgesDiffer = terminalsDiffer(
    displayedSessions.map((s) => terminalBadgeOf(s, terminalApps[s.sessionId])),
  );
  const staleCount = liveReport?.staleRegistrations.length ?? 0;
  // Memory of the rows on screen — not of every live process — so the figure
  // beside a search result describes the result.
  const displayedRssKb = liveOnlyActive
    ? displayedSessions.reduce((sum, s) => {
        const live = s.__live || liveBySession[s.sessionId];
        return sum + (live?.rssKb ?? 0);
      }, 0)
    : 0;
  // Manually hidden sessions may be titled/long — keep the fold label honest.
  const minorFoldSuffix =
    hiddenMinorCount > 0
      ? `(≤2 msgs, untitled · ${hiddenMinorCount} hidden)`
      : '(≤2 msgs, untitled)';

  // Pin/hide moves rows under a STATIONARY cursor; Chromium then re-hit-tests
  // and fires mouseenter on whatever row slid under the mouse, teleporting the
  // selection (and overriding the re-anchor below) — the same phenomenon the
  // window-show code suppresses with ignoreMouseEnterRef. Suppress it around
  // every marks-driven layout change too.
  const suppressHoverSelection = (ms = 400) => {
    ignoreMouseEnterRef.current = true;
    const token = ++hoverSuppressTokenRef.current;
    setTimeout(() => {
      if (hoverSuppressTokenRef.current === token) {
        ignoreMouseEnterRef.current = false;
      }
    }, ms);
  };
  // A mouse event over a Sessions row: select it, if the pointer moved.
  const hoverSelectRow = (e: { clientX: number; clientY: number }, index: number) => {
    if (
      !hoverSelects({
        suppressed: ignoreMouseEnterRef.current,
        alreadySelected: index === selectedSessionIndex,
        anchor: pointerAnchorRef.current,
        now: { x: e.clientX, y: e.clientY },
      })
    ) {
      return;
    }
    pointerAnchorRef.current = { x: e.clientX, y: e.clientY };
    hoverSelectRef.current = index;
    keyboardIndexRef.current = -1;
    setSelectedSessionIndex(index);
  };

  // Arm the re-anchor together with the marks update (same commit): arming at
  // toggle-call time let any unrelated render consume the ref before the list
  // actually reshuffled, leaving the selection on the wrong row again.
  const applyMarksResult = (r: any, reanchorSessionId?: string) => {
    if (r?.ok && r.marks) {
      if (reanchorSessionId) reanchorSelectionRef.current = reanchorSessionId;
      suppressHoverSelection();
      setSessionMarks({ pins: r.marks.pins || {}, hidden: r.marks.hidden || [] });
    }
  };
  const togglePin = (session: any) => {
    if (sessionMarks.pins[session.sessionId]) {
      window.electronAPI
        .unpinSession(session.sessionId)
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    } else {
      window.electronAPI
        .pinSession(session.sessionId, { cwd: session.project, accountLabel: session.accountLabel })
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    }
  };
  const toggleHide = (session: any) => {
    if (hiddenSet.has(session.sessionId)) {
      window.electronAPI
        .unhideSession(session.sessionId)
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    } else {
      window.electronAPI
        .hideSession(session.sessionId)
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    }
  };
  // Persist the two header toggles from effects, never from inside a state
  // updater: an updater must be pure (React is free to call it more than once),
  // and one effect owning each key means no second writer can disagree with it
  // about what is stored — the reset below just sets state and this follows.
  useEffect(() => {
    try {
      localStorage.setItem(
        'codev-pinned-collapsed',
        pinnedCollapsed ? '1' : '0',
      );
    } catch {
      // Best effort: a browsing preference is not worth failing a render over
      // (localStorage throws when the quota is full or storage is blocked).
      // The in-memory state stays correct; only the next launch forgets it.
    }
  }, [pinnedCollapsed]);
  useEffect(() => {
    try {
      localStorage.setItem('codev-pinned-only', pinnedOnly ? '1' : '0');
    } catch {
      // Best effort, same as above.
    }
  }, [pinnedOnly]);
  const togglePinnedCollapsed = () => {
    setPinnedCollapsed((prev) => !prev);
    // The list just changed length — snap the selection back to the top,
    // same as the minors fold collapse does.
    setSelectedSessionIndex(0);
  };
  // Pinned-only needs pins to mean anything, so an empty pin set must clear the
  // stored preference — otherwise the next pin, possibly weeks later, silently
  // collapses the list to that one row.
  //
  // Gated on the marks having actually loaded, not on having seen pins earlier
  // in this run: at mount the pin set is empty simply because the IPC load has
  // not landed, and an ungated `!hasPins` check would wipe a legitimately
  // stored preference. Watching for a non-empty → empty transition instead
  // would only cover the case where the last pin is removed while the app is
  // running, and miss the one where it is already gone at launch (a reset or
  // hand-edited marks file) — which is the same footgun, one restart later.
  useEffect(() => {
    if (!marksLoaded || hasPins || !pinnedOnly) return;
    setPinnedOnly(false);
  }, [marksLoaded, hasPins, pinnedOnly]);
  const togglePinnedOnly = () => {
    setPinnedOnly((prev) => !prev);
    setSelectedSessionIndex(0);
  };
  // Unpin every pinned session, every account, in one write — undoable for
  // UNPIN_ALL_UNDO_MS. The ids sent are the ones on screen when the user
  // confirmed; the store removes exactly those (a pin made meanwhile stays).
  const unpinAllArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinsUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armUnpinAll = () => {
    setConfirmUnpinAll(true);
    if (unpinAllArmTimerRef.current) clearTimeout(unpinAllArmTimerRef.current);
    unpinAllArmTimerRef.current = setTimeout(() => setConfirmUnpinAll(false), 4000);
  };
  const marksRefusal = (what: string, error?: string) =>
    error === 'marks store unreadable'
      ? `${what}: ~/.config/codev/session-marks.json cannot be read as-is — fix or remove it`
      : `${what}: ${error || 'unknown error'}`;
  const unpinAll = () => unpinSessionIds(Object.keys(sessionMarks.pins));
  // Shared by "unpin all" and a group's "unpin N": same write, same undo.
  const unpinSessionIds = async (ids: string[]) => {
    setConfirmUnpinAll(false);
    if (unpinAllArmTimerRef.current) clearTimeout(unpinAllArmTimerRef.current);
    if (ids.length === 0) return;
    const wasPinnedOnly = pinnedOnly;
    try {
      const r = await window.electronAPI.unpinSessions(ids);
      if (!r?.ok) {
        showListsNotice(marksRefusal('Not unpinned', r?.error));
        return;
      }
      applyMarksResult(r);
      setSelectedSessionIndex(0);
      const removed = r.removed ?? {};
      const count = Object.keys(removed).length;
      if (pinsUndoTimerRef.current) clearTimeout(pinsUndoTimerRef.current);
      if (count === 0) return;
      setPinsUndo({ removed, count, wasPinnedOnly });
      pinsUndoTimerRef.current = setTimeout(() => setPinsUndo(null), UNPIN_ALL_UNDO_MS);
    } catch {
      showListsNotice('Unpin all failed');
    }
  };
  const undoUnpinAll = async () => {
    const undo = pinsUndo;
    if (!undo) return;
    setPinsUndo(null);
    if (pinsUndoTimerRef.current) clearTimeout(pinsUndoTimerRef.current);
    try {
      const r = await window.electronAPI.restorePins(undo.removed);
      if (!r?.ok) {
        showListsNotice(marksRefusal('Pins not restored', r?.error));
        return;
      }
      applyMarksResult(r);
      // Emptying the pin set switched pinned-only off (see the effect
      // above); the undo puts that back too.
      if (undo.wasPinnedOnly) setPinnedOnly(true);
    } catch {
      showListsNotice('Restoring the pins failed');
    }
  };

  // --- Pin groups (item 18) ---
  // A group is the name each pin carries (see session-marks.ts); these
  // handlers rewrite names through three small IPC calls and never add or
  // remove a pin, except "pin to group" on an unpinned row, which pins.
  useEffect(() => {
    try {
      localStorage.setItem(PIN_GROUPS_COLLAPSED_KEY, JSON.stringify([...collapsedPinGroups]));
    } catch {
      // Best effort, same as the pinned toggles.
    }
  }, [collapsedPinGroups]);
  const pinGroupNames = groupNamesOf(sessionMarks.pins);
  const setPinGroupCollapsed = (group: string, collapsed: boolean) =>
    setCollapsedPinGroups((prev) => {
      if (prev.has(group) === collapsed) return prev;
      const next = new Set(prev);
      if (collapsed) next.add(group);
      else next.delete(group);
      return next;
    });
  const togglePinGroupCollapsed = (group: string) => {
    suppressHoverSelection();
    setPinGroupCollapsed(group, !collapsedPinGroups.has(group));
    // Rows above the selection may have folded away; same snap as the
    // pinned header's own toggle.
    setSelectedSessionIndex(0);
  };
  const refocusSearch = () => setTimeout(() => sessionSearchRef.current?.focus(), 0);
  const openGroupPicker = (session: {
    sessionId: string;
    project?: string;
    accountLabel?: string;
    __liveOrphan?: boolean;
    __listMember?: { accountLabel?: string };
  }) => {
    if (!session?.sessionId || session.__liveOrphan) return;
    const pin = sessionMarks.pins[session.sessionId];
    setGroupPrompt({
      mode: 'assign',
      session: {
        sessionId: session.sessionId,
        project: session.project,
        accountLabel: session.accountLabel ?? session.__listMember?.accountLabel,
      },
      pinned: !!pin,
      current: groupKeyOf(pin?.group),
      name: '',
      active: -1,
    });
  };
  const openRenamePinGroup = (group: string) =>
    setGroupPrompt({ mode: 'rename', from: group, name: group, active: -1 });
  // Closing unmounts the focused input; hand focus back to the search box
  // (the save-list dialog lesson: otherwise the arrow keys go nowhere).
  const closeGroupPrompt = () => {
    setGroupPrompt(null);
    refocusSearch();
  };
  /** The picker's choices: other groups matching what is typed, then "No group". */
  const groupPromptOptions = (
    p: NonNullable<typeof groupPrompt>,
  ): { label: string; value: string | null }[] => {
    if (p.mode !== 'assign') return [];
    const typed = p.name.trim().toLowerCase();
    const options: { label: string; value: string | null }[] = pinGroupNames
      .filter((g) => g !== p.current && (!typed || g.toLowerCase().includes(typed)))
      .map((g) => ({ label: g, value: g }));
    if (p.current) options.push({ label: 'No group', value: null });
    return options;
  };
  const groupChangeResult = (r: any, failure: string, reanchorId?: string): boolean => {
    if (!r?.ok) {
      showListsNotice(marksRefusal(failure, r?.error));
      return false;
    }
    applyMarksResult(r, reanchorId);
    return true;
  };
  /** Move one pin, unfolding the group it lands in so the row stays in view. */
  const movePinToGroup = async (sessionId: string, group: string | null) => {
    refocusSearch();
    try {
      const r = await window.electronAPI.setPinGroup([sessionId], group);
      if (!groupChangeResult(r, 'Group not changed', sessionId)) return;
      const landed = groupKeyOf(r.marks?.pins?.[sessionId]?.group);
      if (landed) setPinGroupCollapsed(landed, false);
    } catch {
      showListsNotice('Changing the group failed');
    }
  };
  const submitGroupPrompt = async (choice?: { value: string | null }) => {
    const p = groupPrompt;
    if (!p) return;
    closeGroupPrompt();
    try {
      if (p.mode === 'rename') {
        const to = cleanGroupName(p.name);
        if (!to || to === p.from) return;
        const r = await window.electronAPI.renamePinGroup(p.from, to);
        if (!groupChangeResult(r, 'Group not renamed')) return;
        // The fold follows the group to its new name (or the one it merged into).
        const landed =
          groupNamesOf(r.marks?.pins ?? {}).find((g) => g.toLowerCase() === to.toLowerCase()) ?? to;
        if (collapsedPinGroups.has(p.from)) {
          setPinGroupCollapsed(p.from, false);
          setPinGroupCollapsed(landed, true);
        }
        return;
      }
      const options = groupPromptOptions(p);
      const picked = choice ?? (p.active >= 0 ? options[p.active] : undefined);
      const group = picked ? picked.value : cleanGroupName(p.name);
      if (!p.pinned) {
        // Pin straight into the group, in one write.
        const r = await window.electronAPI.pinSession(p.session.sessionId, {
          cwd: p.session.project,
          accountLabel: p.session.accountLabel,
          ...(group ? { group } : {}),
        });
        if (!groupChangeResult(r, 'Not pinned', p.session.sessionId)) return;
        const landed = groupKeyOf(r.marks?.pins?.[p.session.sessionId]?.group);
        if (landed) setPinGroupCollapsed(landed, false);
        return;
      }
      if (group === p.current) return;
      await movePinToGroup(p.session.sessionId, group);
    } catch {
      showListsNotice('Changing the group failed');
    }
  };
  // A group header's "ungroup" and "unpin N": armed by a first click, fired by
  // the second, disarmed by themselves after a few seconds (as unpin all).
  const groupActionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armGroupAction = (group: string, action: 'ungroup' | 'unpin') => {
    setConfirmGroupAction({ group, action });
    if (groupActionTimerRef.current) clearTimeout(groupActionTimerRef.current);
    groupActionTimerRef.current = setTimeout(() => setConfirmGroupAction(null), 4000);
  };
  const runGroupAction = async (section: PinSection, action: 'ungroup' | 'unpin') => {
    const group = section.group;
    if (!group) return;
    if (confirmGroupAction?.group !== group || confirmGroupAction.action !== action) {
      armGroupAction(group, action);
      return;
    }
    setConfirmGroupAction(null);
    if (groupActionTimerRef.current) clearTimeout(groupActionTimerRef.current);
    if (action === 'unpin') {
      await unpinSessionIds(section.sessionIds);
      return;
    }
    try {
      // Deleting a group ungroups its pins; it never unpins them.
      groupChangeResult(await window.electronAPI.deletePinGroup(group), 'Group not removed');
    } catch {
      showListsNotice('Removing the group failed');
    }
  };
  // A session whose terminal is gone (#94): one item per such process of
  // the row's session. The main process asks for confirmation and checks a
  // fresh report before and after; nothing here stops anything by itself.
  terminalGoneMenuItemsRef.current = (target: IdentityTarget): MenuItem[] => {
    const gone = (liveReport?.live ?? []).filter(
      (p) => p.terminalGone && p.sessionId === target.sessionId,
    );
    if (gone.length === 0) return [];
    return [
      { kind: 'separator' },
      ...gone.map(
        (p): MenuItem => ({
          kind: 'action',
          label: 'Stop process (terminal closed)…',
          preview: `pid ${p.pid}`,
          run: async () => {
            try {
              const r = await window.electronAPI.stopTerminalGoneSession(
                p.pid,
                target.sessionId,
                customTitles[target.sessionId] || target.fallbackTitle,
              );
              if (!('reason' in r)) {
                flashBanner(`Stopped pid ${p.pid}; the session can be resumed`);
              } else if (r.reason === 'changed' || r.reason === 'not-terminal-gone') {
                flashBanner('Not stopped: that process is no longer a session without a terminal');
              } else if (r.reason === 'failed') {
                flashBanner(`Not stopped: ${r.error || 'unknown error'}`);
              }
            } catch {
              flashBanner('Not stopped: the request failed');
            }
            refreshLiveReport();
            fetchClaudeSessions();
          },
        }),
      ),
    ];
  };
  // A background session (`claude --bg`) has no tab to switch to: its row
  // attaches it in a new tab instead (main re-checks the registration).
  const attachBackground = (sessionId: string, pid: number) => {
    window.electronAPI
      .attachBackgroundSession(sessionId, pid)
      .then((r) =>
        flashBanner(r.ok === true ? 'Attaching the background session in a new tab' : r.message),
      )
      .catch(() => flashBanner('Not attached: the request failed'));
  };
  // No reply box for an expired session (its transcript is gone), as in ⌘O.
  quickReplyMenuItemsRef.current = (target: IdentityTarget): MenuItem[] =>
    target.expired
      ? []
      : [{ kind: 'action', label: 'Reply here', hint: 'r / ⌥R', run: () => setQuickReply(target) }];
  backgroundMenuItemsRef.current = (target: IdentityTarget): MenuItem[] => {
    const bg = (liveReport?.live ?? []).find(
      (p) => p.background && p.sessionId === target.sessionId,
    );
    if (!bg) return [];
    return [
      { kind: 'separator' },
      {
        kind: 'action',
        label: 'Attach in a new tab',
        preview: bg.attachId ? `claude attach ${bg.attachId}` : `pid ${bg.pid}`,
        run: () => attachBackground(target.sessionId, bg.pid),
      },
    ];
  };
  showSessionRef.current = (sessionId: string): boolean => {
    const index = displayedSessions.findIndex(
      (s: any) => s.sessionId === sessionId && !s.__liveOrphan,
    );
    if (index < 0) {
      flashBanner(
        `The session it was branched from (${sessionId.slice(0, 8)}) is not in the list now — clear the search or the scope to see it`,
      );
      return false;
    }
    setSelectedSessionIndex(index);
    setTimeout(
      () => document.querySelector(`[data-session-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }),
      0,
    );
    return true;
  };
  pinGroupMenuItemsRef.current = (target: IdentityTarget): MenuItem[] => {
    const pin = sessionMarks.pins[target.sessionId];
    const items: MenuItem[] = [
      {
        kind: 'action',
        label: pin ? 'Move to group…' : 'Pin to group…',
        hint: '⌘G',
        run: () => openGroupPicker(target),
      },
    ];
    if (!pin) return items;
    const current = groupKeyOf(pin.group);
    // A few one-click moves; the picker above has every group.
    for (const g of pinGroupNames.filter((name) => name !== current).slice(0, 5)) {
      items.push({
        kind: 'action',
        label: `Move to ${truncateMiddle(g, 36)}`,
        run: () => movePinToGroup(target.sessionId, g),
      });
    }
    if (current) {
      items.push({
        kind: 'action',
        label: 'Remove from group',
        preview: truncateMiddle(current, 30),
        run: () => movePinToGroup(target.sessionId, null),
      });
    }
    return items;
  };
  // One keyboard-reachable chip: Enter / Space act like a click, and a mouse
  // press never takes focus from the search box. The click stops at the chip
  // because `rename` opens a dialog: the document-level click handler would
  // otherwise pull focus back to the search box (same as `save list…`).
  const headerChip = (
    label: string,
    tip: string,
    onActivate: () => void,
    style: Record<string, string | number>,
  ) => (
    <span
      role="button"
      tabIndex={0}
      data-tip={tip}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onActivate();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate();
        }
      }}
      style={style}
    >
      {label}
    </span>
  );
  /** A named group's sub-header in the pinned zone: fold, rename, ungroup, unpin. */
  // `by project` (#153): fold / unfold one project's rows. The selection
  // moves to where the group's header sits, so `→` there opens it again.
  const setProjectCollapsed = (key: string, collapsed: boolean) => {
    suppressHoverSelection();
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  const toggleGroupByProject = () => {
    const next = !groupByProject;
    setGroupByProject(next);
    try {
      localStorage.setItem(BY_PROJECT_KEY, next ? '1' : '0');
    } catch {
      // Best effort, same as the other chips.
    }
    setSelectedSessionIndex(0);
  };
  const renderProjectGroupHeader = (g: RowGroup) => (
    <div
      key={`project-group:${g.key}`}
      role="button"
      tabIndex={0}
      aria-expanded={!g.collapsed}
      data-project-group={g.key}
      data-tip={
        g.collapsed
          ? `Show ${g.count} session${g.count > 1 ? 's' : ''} of ${g.key} (→ on the row below)`
          : `Fold ${g.key} (← on one of its rows)`
      }
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setProjectCollapsed(g.key, !g.collapsed);
        setSelectedSessionIndex(Math.min(g.headerIndex, Math.max(displayedSessions.length - 1, 0)));
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setProjectCollapsed(g.key, !g.collapsed);
        }
      }}
      style={PROJECT_GROUP_HEADER_STYLE}
    >
      <span style={{ width: '10px', color: TEXT.hint }}>{g.collapsed ? '▸' : '▾'}</span>
      <span style={{ color: '#c8d2dc', fontWeight: 500 }}>{g.key}</span>
      <span style={{ color: HINT_TEXT_COLOR }}>
        · {g.count}
        {g.lastTimestamp ? ` · ${formatRelativeTime(g.lastTimestamp)}` : ''}
      </span>
      {g.liveCount > 0 && (
        <span style={{ color: STATE.live.text }} data-tip={`${g.liveCount} running`}>
          ● {g.liveCount}
        </span>
      )}
    </div>
  );
  const renderPinGroupHeader = (section: PinSection) => {
    const group = section.group as string;
    const n = section.sessionIds.length;
    const armed = confirmGroupAction?.group === group ? confirmGroupAction.action : null;
    return (
      <div key={`pin-group:${group}`} className="codev-pin-group-header" style={PIN_GROUP_HEADER_STYLE}>
        <span
          role="button"
          tabIndex={0}
          aria-expanded={!section.collapsed}
          data-tip={`${section.collapsed ? 'Show' : 'Fold'} this group · rename, ungroup and unpin appear on hover`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => togglePinGroupCollapsed(group)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              togglePinGroupCollapsed(group);
            }
          }}
          style={{
            cursor: 'pointer',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {section.collapsed ? '▸ ' : '▾ '}
          {group} ({n})
        </span>
        <span
          className="codev-pin-group-actions"
          data-armed={armed ? '' : undefined}
          style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}
        >
          {headerChip('rename', 'Rename this group (a name in use merges the two)', () => openRenamePinGroup(group), PINNED_ONLY_CHIP_STYLE)}
          {headerChip(
            armed === 'ungroup' ? 'ungroup?' : 'ungroup',
            armed === 'ungroup'
              ? `Click again: the ${n} pin${n === 1 ? '' : 's'} stay pinned, without a group`
              : 'Remove the group — its sessions stay pinned (asks first)',
            () => runGroupAction(section, 'ungroup'),
            armed === 'ungroup' ? UNPIN_ALL_CONFIRM_STYLE : PINNED_ONLY_CHIP_STYLE,
          )}
          {headerChip(
            armed === 'unpin' ? `unpin ${n}?` : `unpin ${n}`,
            armed === 'unpin'
              ? `Click again to unpin the ${n} session${n === 1 ? '' : 's'} in this group — you can undo it for a few seconds`
              : 'Unpin every session in this group (asks first)',
            () => runGroupAction(section, 'unpin'),
            armed === 'unpin' ? UNPIN_ALL_CONFIRM_STYLE : PINNED_ONLY_CHIP_STYLE,
          )}
        </span>
      </div>
    );
  };

  // --- Live scope (issue #94) ---
  useEffect(() => {
    try {
      localStorage.setItem('codev-live-stats', liveStats ? '1' : '0');
    } catch {
      // Best effort, same as the pinned toggles.
    }
  }, [liveStats]);
  // Requests overlap (every session refetch starts one, and `ps` can take
  // half a second on a swapping machine); only the newest may land, or an
  // older snapshot would overwrite a newer one. Same pattern as the deep
  // search's deepSearchSeqRef.
  const liveReportSeqRef = useRef(0);
  const refreshLiveReport = async () => {
    const seq = ++liveReportSeqRef.current;
    try {
      // null = "could not look" (a failed ps); keep the last good report.
      const r = await window.electronAPI.getLiveSessions();
      if (seq !== liveReportSeqRef.current) return; // superseded meanwhile
      if (r) setLiveReport(r);
    } catch {
      // Same: never replace a good report with nothing.
    }
  };
  const toggleLiveOnly = () => {
    const next = !liveOnly;
    liveOnlyRef.current = next;
    setLiveOnly(next);
    // Scopes are exclusive: entering one leaves the other.
    if (next) setViewingListId(null);
    setSelectedSessionIndex(0);
    if (next) refreshLiveReport();
  };

  // --- Saved lists (issue #145) ---
  useEffect(() => {
    try {
      localStorage.setItem('codev-lists-expanded', listsExpanded ? '1' : '0');
    } catch {
      // Best effort, same as the pinned toggles.
    }
  }, [listsExpanded]);
  // A refused write must be visible. The store refuses (rather than
  // overwrites) when it cannot trust what is on disk; the first live test
  // hit that and saw nothing at all, which read as "the button is broken".
  const listsNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showListsNotice = (text: string) => {
    setListsNotice(text);
    if (listsNoticeTimerRef.current) clearTimeout(listsNoticeTimerRef.current);
    listsNoticeTimerRef.current = setTimeout(() => setListsNotice(null), 6000);
  };
  const applyListsResult = (r: ListsWriteResult | undefined) => {
    if (r?.ok && r.lists) {
      setSessionLists(r.lists.lists || []);
      setListsLoaded(true);
    } else if (r && !r.ok) {
      showListsNotice(
        r.error === 'lists store unreadable'
          ? 'Not saved: ~/.config/codev/session-lists.json cannot be read as-is — fix or remove it'
          : `Not saved: ${r.error || 'unknown error'}`,
      );
    }
  };
  const openList = (id: string) => {
    liveOnlyRef.current = false;
    setLiveOnly(false);
    setViewingListId(id);
    setConfirmDeleteListId(null);
    setConfirmOpenListId(null);
    setUncheckedRestoreIds(new Set());
    setSelectedSessionIndex(0);
    // Members resolve their running state from the ps join as well as the
    // registration map (see activeFrom in session-list-view.ts), so viewing a
    // list refreshes the report too — one `ps`, and a click switches instead
    // of resuming a second copy.
    refreshLiveReport();
  };
  const closeList = () => {
    setViewingListId(null);
    setConfirmOpenListId(null);
    setSelectedSessionIndex(0);
  };
  // Resume the members of a list that are not running (issue #145). The
  // main process staggers the launches and reports what it skipped; the
  // running set is re-read on return so the rows turn green as they register.
  const openListMembers = async (members: SessionListMember[]) => {
    setConfirmOpenListId(null);
    if (members.length === 0 || openingList) return;
    setOpeningList(true);
    try {
      const r = await window.electronAPI.openSessionListMembers(
        members.map((m) => ({
          sessionId: m.sessionId,
          project: m.project,
          accountLabel: m.accountLabel,
          title: m.title,
          background: m.background,
        })),
      );
      if (r?.error) {
        showListsNotice(r.error);
      } else if (r && r.skipped.length > 0) {
        const byReason = new Map<string, number>();
        for (const s of r.skipped) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
        const why = [...byReason].map(([reason, n]) => `${n} ${reason}`).join(', ');
        showListsNotice(`Opened ${r.opened.length}, skipped ${r.skipped.length} (${why})`);
      }
    } catch {
      showListsNotice('open failed');
    } finally {
      setOpeningList(false);
      refreshLiveReport();
    }
  };
  const keepList = async (id: string) => {
    try {
      const r = await window.electronAPI.keepSessionList(id);
      applyListsResult(r);
      // The checklist goes away with the auto kind; what it had unticked
      // must not keep shaping the open button where nothing shows it. A
      // failed keep leaves the checklist, and its ticks, as they were.
      if (r?.ok) setUncheckedRestoreIds(new Set());
    } catch {
      showListsNotice('keep failed');
    }
  };
  const deleteList = async (id: string) => {
    try {
      const r = await window.electronAPI.deleteSessionList(id);
      applyListsResult(r);
      setConfirmDeleteListId(null);
      if (r?.ok && viewingListId === id) setViewingListId(null);
    } catch {
      showListsNotice('delete failed');
    }
  };
  // What gets saved is exactly what is on screen, minus rows that are not
  // sessions (orphan processes have no id to resume). Every field is what the
  // renderer already holds for the row; nothing is re-read from disk.
  const captureDisplayedSessions = (): SessionListMember[] =>
    displayedSessions
      .filter((s) => !s.__liveOrphan)
      .map((s) => ({
        sessionId: s.sessionId,
        project: s.project || '',
        projectName: s.projectName || '',
        accountLabel: s.accountLabel,
        title: customTitles[s.sessionId] || s.__listMember?.title,
        branch: branches[s.sessionId] || s.__listMember?.branch,
        pinned: !!sessionMarks.pins[s.sessionId],
        lastTimestamp: s.lastTimestamp || 0,
        recap: recaps[s.sessionId] || s.__listMember?.recap,
        lastUserMessage: s.lastUserMessage || undefined,
        lastAssistantMessage:
          assistantResponses[s.sessionId] || s.__listMember?.lastAssistantMessage,
      }));
  const openSaveListPrompt = () => {
    const count = displayedSessions.filter((s) => !s.__liveOrphan).length;
    if (count === 0) return;
    setSaveListPrompt({ name: nextListName(sessionLists.map((l) => l.name)), count });
  };
  // Closing the dialog unmounts the focused input, which drops focus to the
  // body — arrow keys then go nowhere until a click lands on something (the
  // document click handler is what refocuses the search box). Hand focus
  // back explicitly, for Enter and for Esc alike.
  const closeSaveListPrompt = () => {
    setSaveListPrompt(null);
    setTimeout(() => sessionSearchRef.current?.focus(), 0);
  };
  const openRenameListPrompt = (id: string) => {
    const current = sessionLists.find((l) => l.id === id);
    if (!current) return;
    setSaveListPrompt({ name: current.name, count: current.members.length, renameId: id });
  };
  const saveList = async () => {
    if (!saveListPrompt) return;
    if (saveListPrompt.renameId) {
      // Rename: an empty name keeps the old one (the store does the same).
      const id = saveListPrompt.renameId;
      const name = saveListPrompt.name.trim();
      closeSaveListPrompt();
      if (!name) return;
      try {
        applyListsResult(await window.electronAPI.renameSessionList(id, name));
      } catch {
        showListsNotice('rename failed');
      }
      return;
    }
    const members = captureDisplayedSessions();
    const name =
      saveListPrompt.name.trim() || nextListName(sessionLists.map((l) => l.name));
    closeSaveListPrompt();
    try {
      const r = await window.electronAPI.saveSessionList(name, members);
      applyListsResult(r);
      if (r?.ok) setListsExpanded(true);
    } catch {
      showListsNotice('save failed');
    }
  };

  // Load lists once + subscribe to main-side pushes — the same shape, and the
  // same two guards, as the marks effect below: a push that already landed
  // outranks the in-flight snapshot, and an unknown read is never applied.
  useEffect(() => {
    window.electronAPI
      .getSessionLists()
      .then((r: ListsResponse | undefined) => {
        if (!r || listsPushSeenRef.current) return;
        if (r.known === false) {
          // Do not apply the (empty) value — but do say why the list is
          // empty, with the numbers a repair would keep. Silence here read
          // as "my list was deleted" in the second live test.
          setListsStoreProblem(
            r.inspection ?? {
              parseable: false,
              rawLists: 0,
              rawMembers: 0,
              keptLists: 0,
              keptMembers: 0,
            },
          );
          return;
        }
        setSessionLists(r.lists || []);
        setListsLoaded(true);
      })
      .catch(() => {});
    const unsubscribe = window.electronAPI.onSessionListsUpdated(
      (_event: unknown, r: { lists?: SessionList[] } | undefined) => {
        if (!r) return;
        listsPushSeenRef.current = true;
        setSessionLists(r.lists || []);
        setListsLoaded(true);
        // A push is an authoritative read by construction.
        setListsStoreProblem(null);
      },
    );
    return unsubscribe;
  }, []);

  // A list that was deleted (here or by hand) cannot stay open.
  useEffect(() => {
    if (!listsLoaded || !viewingListId) return;
    if (!sessionLists.some((l) => l.id === viewingListId)) setViewingListId(null);
  }, [listsLoaded, sessionLists, viewingListId]);

  // Fetch by id the rows a scope needs that the loaded list does not have:
  // the members of the list being viewed, and live sessions older than the
  // window. Same key-compare as the pins fetch, so a re-render is free.
  useEffect(() => {
    const loaded = new Set(allSessions.map((s: any) => s.sessionId));
    const wanted = new Set<string>();
    for (const m of viewingList?.members ?? []) wanted.add(m.sessionId);
    for (const p of liveReport?.live ?? []) {
      if (p.sessionId) wanted.add(p.sessionId);
    }
    const missing = [...wanted].filter((id) => !loaded.has(id));
    const key = missing.sort().join(',');
    if (key === extraScopeKeyRef.current) return;
    extraScopeKeyRef.current = key;
    if (missing.length === 0) {
      extraScopeSessionsRef.current = [];
      setExtraScopeSessions([]);
      return;
    }
    window.electronAPI
      .getSessionsByIds(missing)
      .then((result: any[]) => {
        if (extraScopeKeyRef.current !== key) return;
        const found = result || [];
        extraScopeSessionsRef.current = found;
        setExtraScopeSessions(found);
        if (found.length === 0) return;
        window.electronAPI.loadSessionEnrichment(found).then(applyEnrichment);
        window.electronAPI
          .loadLastAssistantResponses(found)
          .then((responses: Record<string, string>) => {
            if (responses && Object.keys(responses).length > 0) {
              setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
            }
          });
      })
      .catch(() => {});
  }, [viewingList, liveReport, allSessions]);

  // Pinning/hiding inserts or removes rows above the selection, shifting every
  // index — without re-anchoring, the next ⌘D would act on an unintended row.
  // Re-anchor to the same session's LAST occurrence (the timeline copy).
  useEffect(() => {
    const target = reanchorSelectionRef.current;
    if (!target) return;
    reanchorSelectionRef.current = null;
    let next = -1;
    for (let i = displayedSessions.length - 1; i >= 0; i--) {
      if (displayedSessions[i].sessionId === target) {
        next = i;
        break;
      }
    }
    if (next >= 0) {
      setSelectedSessionIndex(next);
    } else {
      // The session left the visible list (hidden into a collapsed fold) —
      // just clamp the selection into range.
      setSelectedSessionIndex((cur) =>
        Math.min(cur, Math.max(displayedSessions.length - 1, 0)),
      );
    }
  });

  // Load marks once + subscribe to main-side pushes (fs.watch on the store)
  useEffect(() => {
    window.electronAPI
      .getSessionMarks()
      .then((m: any) => {
        if (!m) return;
        // A watcher push that has already landed is newer than this response by
        // definition — the store changed after we asked. Applying the in-flight
        // snapshot on top of it would roll the pin set back, and an emptier
        // snapshot would then clear and PERSIST pinnedOnly.
        if (marksPushSeenRef.current) return;
        // Guard BEFORE touching state: an unknown read carries empty marks,
        // and applying them would hide valid pins from the UI until something
        // else re-reads the store.
        if (m.known === false) return;
        setSessionMarks({
          pins: m.pins || {},
          hidden: m.hidden || [],
        });
        // Only an AUTHORITATIVE read makes the pin set trustworthy. A
        // rejection, a nullish payload, or `known: false` (the store exists
        // but could not be parsed — main returns empty marks either way) all
        // leave it UNKNOWN rather than empty, and the pinned-only reset must
        // never act on unknown: it would wipe a valid stored preference on a
        // transient filesystem failure, which is the exact damage that reset
        // exists to prevent. Not clearing is the safe direction; the watcher
        // below promotes the flag if the store becomes readable later.
        setMarksLoaded(true);
      })
      .catch(() => {});
    const unsubscribe = window.electronAPI.onSessionMarksUpdated(
      (_event: any, m: any) => {
        if (m) {
          marksPushSeenRef.current = true;
          suppressHoverSelection();
          setSessionMarks({
            pins: m.pins || {},
            hidden: m.hidden || [],
          });
          // A push is a real read: the main-side watcher drops unknown reads
          // rather than broadcasting them, so arriving here means the store
          // was parsed successfully.
          setMarksLoaded(true);
        }
      },
    );
    return unsubscribe;
  }, []);

  // Fetch pinned sessions that aren't in the loaded list (by id), then enrich
  useEffect(() => {
    const loaded = new Set(allSessions.map((s: any) => s.sessionId));
    const missing = Object.keys(sessionMarks.pins).filter((id) => !loaded.has(id));
    const key = missing.sort().join(',');
    if (key === extraPinnedKeyRef.current) return;
    extraPinnedKeyRef.current = key;
    if (missing.length === 0) {
      extraPinnedSessionsRef.current = [];
      setExtraPinnedSessions([]);
      return;
    }
    window.electronAPI.getSessionsByIds(missing).then((result: any[]) => {
      // Drop stale responses (a newer pin set superseded this request)
      if (extraPinnedKeyRef.current !== key) return;
      const found = result || [];
      extraPinnedSessionsRef.current = found;
      setExtraPinnedSessions(found);
      if (found.length === 0) return;
      window.electronAPI.loadSessionEnrichment(found).then(applyEnrichment);
      window.electronAPI.loadLastAssistantResponses(found).then((responses: Record<string, string>) => {
        if (responses && Object.keys(responses).length > 0) {
          setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
        }
      });
    }).catch(() => {});
  }, [sessionMarks.pins, allSessions]);

  const fetchClaudeSessions = async () => {
    // Overlapping refreshes (focus, tab switch) can answer in either order:
    // only the latest one started applies its results (latest-gate.ts). The
    // token is taken before the first await, so it orders refreshes, not
    // whichever reaches detection first.
    const isLatestRefresh = detectGateRef.current.next();
    // Step 1: Show sessions immediately, preserve old active states (SWR via ref)
    const result = await window.electronAPI.getClaudeSessions(100);
    if (!isLatestRefresh()) return;
    const cachedActive = activeStateRef.current;
    const fromHistory = (result || []).map((s: any) => {
      if (s.sessionId in cachedActive) {
        return { ...s, isActive: true, activePid: cachedActive[s.sessionId] };
      }
      return s;
    });
    // VS Code / Claude Desktop rows are not in history.jsonl; they arrive with
    // steps 3 and 5. Keep the previous ones meanwhile, or every refetch drops
    // them and they reappear a moment later, sliding the list under the user.
    // Same for a running CLI session history does not list yet (#149) — while
    // it is still running; once it has a prompt, its history row takes over.
    const historyIds = new Set(fromHistory.map((s: any) => s.sessionId));
    const carried = allSessionsRef.current
      .filter(
        (s: any) =>
          (isTranscriptOnlySession(s) ||
            (s.fromRegistration && s.sessionId in cachedActive)) &&
          !historyIds.has(s.sessionId),
      )
      .map((s: any) => ({
        ...s,
        isActive: s.sessionId in cachedActive,
        activePid: cachedActive[s.sessionId],
      }));
    const newSessions = carried.length
      ? [...fromHistory, ...carried]
          .sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0))
          .slice(0, 100)
      : fromHistory;
    setAllSessions(newSessions);
    setSessionsLoaded(true);
    allSessionsRef.current = newSessions;
    // Read via ref, not state: this runs from persistent callbacks (window
    // focus, mode toggle) whose closure would hold a stale sessionSearchValue.
    const search = sessionSearchRef2.current;
    setSessions(
      search.trim() ? applySearchFilter(newSessions, search) : newSessions,
    );

    // Step 2: Load last assistant responses for all sessions (first 100)
    window.electronAPI.loadLastAssistantResponses((result || []).slice(0, 100)).then((responses: Record<string, string>) => {
      if (responses && Object.keys(responses).length > 0) {
        setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
      }
    });

    // Step 3: Detect active sessions in background (spawns processes)
    window.electronAPI.detectActiveSessions().then((result: any) => {
      // A newer refresh started meanwhile: its answer is the one to keep,
      // even if this one arrives after it.
      if (!isLatestRefresh()) return;
      const activeMap: Record<string, number> = result?.activeMap || {};
      const vscodeSessions: any[] = result?.vscodeSessions || [];
      const entrypointMap: Record<string, string> = result?.entrypoints || {};

      // Save to ref for SWR on next refresh
      activeStateRef.current = activeMap;
      setActiveDetectionReady(true);

      // A row listed from its registration (#149) exists only while this
      // detection still lists it: once the process exits or moves to another
      // id (a /clear, a further /branch) the row goes, not lingers unlit.
      const fromRegistrationIds = new Set(
        vscodeSessions
          .filter((vs: any) => vs.fromRegistration)
          .map((vs: any) => vs.sessionId),
      );
      const updateActive = (list: any[]) => {
        // Mark existing sessions as active/inactive
        const updated = list
          .filter(
            (s: any) =>
              !s.fromRegistration || fromRegistrationIds.has(s.sessionId),
          )
          .map((s: any) => ({
            ...s,
            isActive: s.sessionId in activeMap,
            activePid: activeMap[s.sessionId],
            entrypoint: entrypointMap[s.sessionId] || s.entrypoint,
          }));
        // Merge VS Code / Claude Desktop sessions and CLI sessions history
        // does not list yet; a row carried over from the last fetch is
        // replaced, so its prompts and time are current
        for (const vs of vscodeSessions) {
          const fresh = { ...vs, entrypoint: vs.entrypoint || 'claude-vscode' };
          const at = updated.findIndex((s: any) => s.sessionId === vs.sessionId);
          if (at === -1) updated.push(fresh);
          else if (
            isTranscriptOnlySession(updated[at]) ||
            updated[at].fromRegistration
          ) {
            updated[at] = fresh;
          }
        }
        // Re-sort by lastTimestamp descending
        updated.sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
        return updated;
      };
      setAllSessions((prev: any[]) => { const r = updateActive(prev); allSessionsRef.current = r; return r; });
      setSessions((prev: any[]) => {
        const updated = updateActive(prev);
        const search = sessionSearchRef2.current;
        return search.trim() ? applySearchFilter(updated, search) : updated;
      });

      if (Object.keys(activeMap).length > 0) {
        // Detect terminal apps for active sessions (pass entrypoints to skip process tree walk for VS Code)
        window.electronAPI.detectTerminalApps(activeMap, entrypointMap).then((apps: Record<string, string>) => {
          if (!isLatestRefresh()) return;
          if (apps && Object.keys(apps).length > 0) {
            setTerminalApps((prev: Record<string, string>) => ({ ...prev, ...apps }));
          }
        });
      }

      // Load enrichment (ai-title, branch, PR) for active VS Code sessions
      const allVSCode = [...vscodeSessions]; // collect for combined enrichment with closed
      if (vscodeSessions.length > 0) {
        // Use pre-loaded assistant responses (already read from tail in detectActiveSessions)
        const preloaded: Record<string, string> = {};
        for (const vs of vscodeSessions) {
          if (vs.lastAssistantMessage) preloaded[vs.sessionId] = vs.lastAssistantMessage;
        }
        if (Object.keys(preloaded).length > 0) {
          setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...preloaded }));
        }
      }

      // Step 5: Scan closed VS Code sessions (reuse activeMap from Step 3, no duplicate call)
      const activeIds = Object.keys(activeMap);
      window.electronAPI.scanClosedVSCodeSessions(activeIds).then((closedVS: any[]) => {
        if (!isLatestRefresh()) return;
        if (closedVS && closedVS.length > 0) {
          // Merge closed VS Code sessions, deduplicate, sort, cap at 100
          const mergeAndCap = (prev: any[]) => {
            // A closed row carried over from the last fetch is replaced by
            // the scan's fresh copy; history rows keep priority.
            const closedById = new Map(closedVS.map((s: any) => [s.sessionId, s]));
            const kept = prev.map((s: any) =>
              isTranscriptOnlySession(s) && !s.isActive && closedById.has(s.sessionId)
                ? closedById.get(s.sessionId)
                : s,
            );
            const existingIds = new Set(kept.map((s: any) => s.sessionId));
            const newSessions = closedVS.filter((s: any) => !existingIds.has(s.sessionId));
            const merged = [...kept, ...newSessions];
            merged.sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
            return merged.slice(0, 100);
          };
          setAllSessions((prev: any[]) => { const r = mergeAndCap(prev); allSessionsRef.current = r; return r; });
          setSessions((prev: any[]) => {
            const merged = mergeAndCap(prev);
            const search = sessionSearchRef2.current;
            return search.trim() ? applySearchFilter(merged, search) : merged;
          });
          allVSCode.push(...closedVS);
          // Use pre-loaded assistant responses from closed sessions
          const preloaded: Record<string, string> = {};
          for (const vs of closedVS) {
            if (vs.lastAssistantMessage) preloaded[vs.sessionId] = vs.lastAssistantMessage;
          }
          if (Object.keys(preloaded).length > 0) {
            setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...preloaded }));
          }
        }
        // Load enrichment for ALL VS Code sessions (active + closed) in one call
        if (allVSCode.length > 0) {
          window.electronAPI.loadSessionEnrichment(allVSCode).then(applyEnrichment);
        }
      });
    });

    // Step 4: Load custom titles + branches in background
    if (result && result.length > 0) {
      window.electronAPI.loadSessionEnrichment(result.slice(0, 100)).then(applyEnrichment);
    }
    // The live report describes processes, which change independently of
    // history.jsonl. Refresh it with EVERY session refetch, not only in the
    // live scope: rows resolve their running pid from the report (it beats
    // the cached detection map), so a report older than the map would hand a
    // click a dead pid. One `ps` per popup open — as `detectTerminalApps` on
    // the same trigger now is (it used to spawn a few hundred).
    refreshLiveReport();
  };

  const fetchWorkingFolderAndUpdate = async () => {
    const user = await fetchWorkingFolder();
    updateWorkingPathUIAndList(user.workingFolder);
  };

  useEffect(() => {
    if (loadTimes > 0) {
      return;
    }
    loadTimes += 1;

    function handleKeyDown(e: any) {
      // 93: cmd. 18:option
      if (e.keyCode === OPTION_KEY) {
        optionPress.current = true;
      }
      // ⌘K: the command palette. Only from the search box (or nothing
      // focused) — a reply box, a dialog or Settings keeps its own keys —
      // and never on the Term tab, where ⌘K clears the terminal.
      if (
        e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        (e.key === 'k' || e.key === 'K') &&
        modeRef.current !== 'terminal'
      ) {
        const t = e.target as HTMLElement | null;
        if (t?.closest?.('[data-command-palette]')) {
          e.preventDefault();
          paletteActionsRef.current.close();
          return;
        }
        const inSearchBox =
          !t || t === document.body || t === sessionSearchRef.current ||
          !!t.closest?.('.codev-select__control');
        if (inSearchBox && !layerOwnsKeyboard()) {
          e.preventDefault();
          paletteActionsRef.current.open('');
          return;
        }
      }
      // Tab switching below never happens under an open layer: a layer that
      // has lost focus (a click on its background leaves it on <body>) still
      // owns the keys. Tab from there goes back into the layer rather than
      // walking the list hidden under it; inside a panel (Settings) it walks
      // that panel as usual.
      if (layerOwnsKeyboard()) {
        const t = e.target as HTMLElement | null;
        if (e.key === 'Tab' && !t?.closest?.('[data-settings-panel], [data-command-palette]')) {
          e.preventDefault();
          focusOpenLayer();
        }
        return;
      }
      // Tab (without modifiers) to toggle between Projects and Sessions
      // - Switching to sessions: refetch sessions (projects rely on window-focus refresh)
      // - Switching to projects: no refetch (projects already refreshed on window focus)
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && modeRef.current !== 'terminal') {
        e.preventDefault();
        const newMode = toggleTab(modeRef.current, showProjectsTabRef.current);
        if (!newMode) return;
        modeRef.current = newMode;
        setMode(newMode);
        if (newMode === 'sessions') {
          fetchClaudeSessions();
        }
      }
      // Ctrl+Tab or Cmd+] to cycle forward, Cmd+[ to cycle backward
      const isCycleForward = (e.ctrlKey && !e.metaKey && e.key === 'Tab') || (e.metaKey && !e.ctrlKey && e.key === ']');
      const isCycleBackward = e.metaKey && !e.ctrlKey && e.key === '[';
      if (isCycleForward || isCycleBackward) {
        e.preventDefault();
        const newMode = cycleTab(modeRef.current, isCycleForward ? 1 : -1, showProjectsTabRef.current);
        modeRef.current = newMode;
        setMode(newMode);
        if (newMode === 'sessions') fetchClaudeSessions();
      }
      // Cmd+1/2/3 to jump to specific tab
      if (e.metaKey && !e.ctrlKey && !e.altKey) {
        const tabMap: Record<string, SwitcherMode> = { '1': 'projects', '2': 'sessions', '3': 'terminal' };
        if (tabMap[e.key]) {
          e.preventDefault();
          const newMode = tabMap[e.key];
          modeRef.current = newMode;
          setMode(newMode);
          if (newMode === 'sessions') fetchClaudeSessions();
        }
      }
    }
    function handleKeyUp(e: any) {
      if (e.keyCode === OPTION_KEY) {
        optionPress.current = false;
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('click', (e) => {
      // Don't steal focus from Settings panel interactions (dropdowns, buttons, etc.)
      const target = e.target as HTMLElement;
      if (target.closest('[data-settings-panel]')) return;
      refocusRespectingLayers();
    });

    window.electronAPI.onSwitchToTerminal(() => {
      modeRef.current = 'terminal';
      setMode('terminal');
    });

    // The Quick Switcher is being shown. Only the Term tab is left behind — a
    // window parked on Projects or Sessions keeps its place, so this is not a
    // "reset to the default every time". If the default IS terminal, staying put
    // falls out of the same branch.
    window.electronAPI.onQuickSwitcherLeaveTerminal((_e: unknown, target: unknown) => {
      if (modeRef.current !== 'terminal') return;
      // Anything that is not a switcher tab — 'terminal' itself, or a value an
      // older settings file could hold — means stay put rather than guess.
      if (target !== 'projects' && target !== 'sessions') return;
      const tab = startTab(target, showProjectsTabRef.current);
      modeRef.current = tab;
      setMode(tab);
      // No fetch here: main sends this before showing/focusing the window, and
      // the focus handler that follows refreshes Sessions once on its own.
    });

    // Account count decides whether the ⌥⌘+Enter picker hint is shown.
    // Re-checked when the embedded Settings popup mutates accounts (same-window
    // CustomEvent) and on window focus (covers CLI-side changes) — no restart
    // needed for the hint to switch.
    const refreshMultiAccountHint = () => {
      window.electronAPI
        .getAccounts()
        .then((r) => {
          if (r.ok) setIsMultiAccountUI(((r.accounts || []) as unknown[]).length > 1);
        })
        .catch(() => {});
    };
    refreshMultiAccountHint();
    window.addEventListener('codev-accounts-changed', refreshMultiAccountHint);
    window.addEventListener('focus', refreshMultiAccountHint);

    // If initial mode is sessions (from URL hash), fetch sessions immediately
    if (initialMode === 'sessions') {
      fetchClaudeSessions();
    }

    // Session status updates from hooks (fs.watch)
    window.electronAPI.getSessionStatuses().then((rawStatuses: Record<string, any>) => {
      if (!rawStatuses) return;
      applyStatuses(rawStatuses);
      // The baseline, unless a push already set one.
      if (idleSeenRef.current === null) {
        idleSeenRef.current = sessionsTurnedIdle(null, rawStatuses).seen;
      }
    });
    window.electronAPI.onSessionStatusesUpdated((_event: any, rawStatuses: Record<string, any>) => {
      applyStatuses(rawStatuses);

      // Refresh the preview (last prompt, last reply, position) of a session
      // whose turn just ENDED — its idle timestamp moved — not of every idle
      // session in the push: that stamped them all "just now" and reshuffled
      // the list after every start.
      const currentSessions = allSessionsRef.current;
      const sessionsToRefresh: any[] = [];
      const { turned, seen } = sessionsTurnedIdle(idleSeenRef.current, rawStatuses);
      idleSeenRef.current = seen;
      for (const id of turned) {
        const s = currentSessions.find((s: any) => s.sessionId === id);
        if (s?.project) sessionsToRefresh.push(s);
      }
      if (sessionsToRefresh.length > 0) {
        // Small delay to ensure JSONL is fully flushed after Stop hook
        setTimeout(() => {
          window.electronAPI.refreshSessionPreview(sessionsToRefresh).then((previews: Record<string, any>) => {
            if (!previews || Object.keys(previews).length === 0) return;
            // Update assistant responses
            const newAssistant: Record<string, string> = {};
            for (const [id, p] of Object.entries(previews)) {
              if (p.lastAssistantMessage) newAssistant[id] = p.lastAssistantMessage;
            }
            if (Object.keys(newAssistant).length > 0) {
              setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...newAssistant }));
            }
            // Update last user message + timestamp + re-sort
            const refreshedIds = new Set(Object.keys(previews));
            const updateSessions = (list: any[]) => {
              const updated = list.map((s: any) => {
                if (!refreshedIds.has(s.sessionId)) return s;
                const p = previews[s.sessionId];
                // The transcript's own last time (else the Stop hook's);
                // never earlier than what the row already had.
                const idleAt = (seen[s.sessionId] || 0) * 1000;
                return {
                  ...s,
                  lastUserMessage: p.lastUserMessage || s.lastUserMessage,
                  lastTimestamp: Math.max(s.lastTimestamp || 0, p.lastTimestamp || idleAt),
                };
              });
              updated.sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
              return updated;
            };
            setAllSessions((prev: any[]) => { const r = updateSessions(prev); allSessionsRef.current = r; return r; });
            setSessions((prev: any[]) => {
              const updated = updateSessions(prev);
              const search = sessionSearchRef2.current;
              // applySearchFilter, not filterSessionsLocally: the list being
              // re-filtered here already contains deep-search hits, which
              // matched on middle prompts that the local filter's haystack
              // does not contain — running the local filter alone drops every
              // prompt-only match the moment a closed-VS-Code scan lands.
              return search.trim() ? applySearchFilter(updated, search) : updated;
            });
          });
        }, 300);
      }
    });

    // Load shortcut for display
    window.electronAPI.getShortcuts().then((s: any) => {
      if (s?.quickSwitcher) {
        const display = acceleratorToSymbols(s.quickSwitcher);
        setQuickSwitcherShortcut(display);
        shortcutDisplay = display;
      }
      if (s?.commandPalette) setCommandPaletteShortcut(acceleratorToSymbols(s.commandPalette));
    });

    const showBanner = (msg: string, durationMs = 5000) => {
      if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
      setModeBanner(msg);
      bannerTimeoutRef.current = setTimeout(() => setModeBanner(null), durationMs);
    };

    // A switch or launch whose terminal script was killed by its timeout: say so.
    window.electronAPI.onSwitchNotice((_event: any, message: string) => {
      if (typeof message === 'string' && message) showBanner(message, 8000);
    });

    // Listen for app mode changes to enable/disable drag
    let shortcutDisplay = ''; // will be set by getShortcuts
    window.electronAPI.getAppMode().then((mode: string) => {
      const m = mode || 'normal';
      setCurrentAppMode(m);
      if (m === 'normal') {
        // Only show the startup banner once (first launch)
        window.electronAPI.getBannerSeen().then((seen: boolean) => {
          if (!seen) {
            showBanner('Normal App mode — drag to reposition. Switch to Menu Bar mode in Settings.', 6000);
            window.electronAPI.setBannerSeen();
          }
        });
      }
    });
    window.electronAPI.onShortcutsUpdated((_event: any, s: any) => {
      if (s?.quickSwitcher) {
        shortcutDisplay = acceleratorToSymbols(s.quickSwitcher);
        setQuickSwitcherShortcut(shortcutDisplay);
      }
      if (s?.commandPalette) setCommandPaletteShortcut(acceleratorToSymbols(s.commandPalette));
    });
    window.electronAPI.onAppModeChanged((_event: any, mode: string) => {
      setCurrentAppMode(mode);
      const key = shortcutDisplay || '⌃⌘R';
      if (mode === 'normal') {
        showBanner('Switched to Normal App mode — window stays visible and is draggable.');
      } else {
        showBanner(`Switched to Menu Bar mode — window auto-hides. Use ${key} to toggle.`);
      }
    });

    // ⌃⌘K (global): open the palette; pressed again while it is open and the
    // window is in front, hide the window, as ⌃⌘R does.
    window.electronAPI.onCommandPaletteShortcut((_e: unknown, payload: any) => {
      if (payload?.toggle && paletteOpenRef.current) {
        paletteActionsRef.current.close();
        hideApp();
        return;
      }
      // A dialog, the conversation or Settings is open: the window comes
      // forward with it as it was, and the palette does not open over it.
      if (layerOwnsKeyboard()) {
        setTimeout(focusOpenLayer, 50);
        return;
      }
      if (modeRef.current === 'terminal') {
        const target: SwitcherMode = startTab(
          payload?.defaultTab === 'projects' ? 'projects' : 'sessions',
          showProjectsTabRef.current,
        );
        modeRef.current = target;
        setMode(target);
        if (target === 'sessions') fetchClaudeSessions();
      }
      paletteActionsRef.current.open('');
    });
    // The palette is a moment's tool: leaving the window (or hiding it)
    // closes it, so the next ⌃⌘R shows the search box, as VS Code's does.
    window.addEventListener('blur', (e) => {
      if (e.target === window && paletteOpenRef.current) paletteActionsRef.current.close();
    });

    window.electronAPI.onCheckTerminalAndHide(() => {
      if (modeRef.current === 'terminal') {
        window.electronAPI.hideApp();
      } else {
        modeRef.current = 'terminal';
        setMode('terminal');
      }
    });

    // Data refresh on window focus:
    // - Projects: always refetch (complements tab-switch which doesn't refetch projects)
    // - Sessions: only refetch if sessions tab is active (tab-switch already fetches on entry)
    window.electronAPI.onFocusWindow((_event: any) => {
      if (modeRef.current !== 'terminal') {
        fetchRecentProjectRecord();
        fetchWorkingFolderAndUpdate();
        window.electronAPI.detectActiveIDEProjects().then((folders: string[]) => {
          setActiveIDEFolders(new Set(folders));
        });
      }
      if (modeRef.current === 'sessions') {
        // Each fresh popup show starts with minor sessions folded again.
        setMinorsExpanded(false);
        // If a session was just opened, reset the search before refetching so the
        // full list shows on return (keyword is kept when merely toggling away).
        if (clearSessionSearchOnShowRef.current) {
          clearSessionSearchOnShowRef.current = false;
          setSessionSearchValue('');
          sessionSearchRef2.current = '';
          scheduleDeepSearch('');
          setSelectedSessionIndex(-1);
          // Drop the stale filtered list immediately so the empty input and the
          // visible list agree before fetchClaudeSessions() resolves.
          setSessions(allSessionsRef.current);
          // The search is cleared here; a scope (a saved list, the live
          // view) deliberately is NOT. A query is a way of finding one
          // session, but a scope is a place to work through several —
          // resume one, come back, resume the next — and being dropped out
          // of it on every return was the complaint. Its header / chip keeps
          // it visible, and ✕ / the chip leave it.
        }
        fetchClaudeSessions();
      }
      // Refresh session statuses on window focus
      window.electronAPI.getSessionStatuses().then((rawStatuses: Record<string, any>) => {
        if (!rawStatuses) return;
        applyStatuses(rawStatuses);
      });
      // Refresh the Session Preview settings
      window.electronAPI.getSessionPreview().then((preview) => {
        if (preview) setSessionPreview(preview);
      });
      // Ignore mouse hover briefly to prevent selected item jumping to mouse position
      ignoreMouseEnterRef.current = true;
      setTimeout(() => { ignoreMouseEnterRef.current = false; }, 300);
      // The pointer moved anywhere while the window was hidden: until the
      // next mousemove, where it is now is unknown, and nothing it rests on
      // is a hover (src/hover-selection.ts).
      pointerNowRef.current = null;
      pointerAnchorRef.current = null;
      // Re-focus search input so arrow keys work (not captured by scroll container)
      // — or back into an open layer, which owns the keys (layerOwnsKeyboard).
      setTimeout(() => {
        if (modeRef.current === 'terminal' && !layerOwnsKeyboard()) return;
        refocusRespectingLayers();
      }, 50);
    });

    window.electronAPI.onWorkingFolderIterated(
      async (_event: any, paths: string[]) => {
        setWorkingPathInfoArray(paths);
      },
    );

    window.electronAPI.onXWinNotFound((_event: any) => {
      /** currently the popup message is done by electron native UI */
    });

    window.electronAPI.onFolderSelected(
      async (_event: any, folderPath: string) => {
        if (!folderPath) {
          return;
        }

        const resp = await saveWorkingFolder(folderPath);
        if (resp?.status === 'ok') {
          updateWorkingPathUIAndList(folderPath);
        } else {
          /**
           * roll back to old path
           * NOTE: show some alert
           */
          window.electronAPI.popupAlert('failed to save');
        }
      },
    );

    window.electronAPI.onVSCodeBasedSqliteRead(
      async (_event: any, recentProject: VSWindowModel[]) => {
        setPathInfoArray(recentProject);
        // Load git branches in background (SWR pattern - don't block rendering)
        const paths = recentProject.map((p) => p.path);
        if (paths.length > 0) {
          window.electronAPI.loadProjectBranches(paths).then((branches: Record<string, string>) => {
            if (branches && Object.keys(branches).length > 0) {
              setProjectBranches(branches);
            }
          });
          window.electronAPI.detectActiveIDEProjects().then((folders: string[]) => {
            setActiveIDEFolders(new Set(folders));
          });
        }
      },
    );
    window.electronAPI.onVSCodeBasedSqliteRecordDeleted(
      async (_event: any) => {
        fetchRecentProjectRecord();
      },
    );

    /** pros: query one time in early stage
     * cons: it may need to retry when it is starting
     * also onFocusWindow will be triggered when the 1st time cmd +ctrl +r is used
     * redundant
     */
    /** onFocusWindow will trigger it, buf if we use cmd + w to close it,
     * then we must call it here, onFocusWindow will not be triggered in that case
     */
    fetchRecentProjectRecord();
    fetchWorkingFolderAndUpdate();

    // Load default switcher mode
    window.electronAPI.getDefaultSwitcherMode().then((defaultMode: string) => {
      if (defaultMode === 'sessions') {
        // The first paint usually opened on Sessions already (`#mode=`, now
        // the fallback too) and fetched them: load once, not twice.
        const alreadyLoading = initialMode === 'sessions';
        modeRef.current = 'sessions';
        setMode('sessions');
        if (!alreadyLoading) fetchClaudeSessions();
      } else if (defaultMode === 'terminal') {
        modeRef.current = 'terminal';
        setMode('terminal');
      } else if (
        defaultMode === 'projects' &&
        modeRef.current !== 'projects' &&
        showProjectsTabRef.current
      ) {
        // Projects is no longer the fallback a page without a #mode= opens on.
        // A hidden Projects tab is never opened (startTab, tab-order.ts).
        modeRef.current = 'projects';
        setMode('projects');
      }
    });

    // Don't forget to clean up
    return function cleanup() {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Same option objects across refetches (#108): react-select keeps the
  // highlighted row only while that object is still in `options`.
  const projectOptionsRef = useRef<ProjectOption[] | null>(null);
  const pathArray = buildProjectOptions(
    pathInfoArray.map((p) => p.path),
    workingPathInfoArray,
    projectOptionsRef.current,
  );
  projectOptionsRef.current = pathArray;
  // Running sessions per project row, from the live report the Sessions tab
  // already loads (one `ps` per session refetch); no scan of its own.
  const projectLiveCounts = useMemo(
    () => liveCountsByProject(pathArray.map((o) => o.value), liveReport?.live ?? []),
    [pathArray, liveReport],
  );

  const onDeleteClick = useCallback(
    async (data: { everOpened: boolean; label: string; value: string }) => {
      const { value } = data;
      /** TODO: add this back */
      // await deleteRecentProjectRecord(value);
      deleteVSCodeBasedIDESqliteRecord(value);
    },
    [],
  );

  const filterOptions = (
    candidate: {
      label: string;
      value: string;
      data: {
        everOpened: boolean;
        label: string;
        value: string;
      };
    },
    input: string,
  ) => {
    if (!input) return true;

    let target: string;
    try {
      const branch = projectBranches[candidate?.value] || '';
      // Include both full path and ~/shortened path for matching
      const shortPath = shortenPath(candidate?.value);
      target = (candidate?.value + ' ' + shortPath + ' ' + branch).toLowerCase();
    } catch (err) {
      console.log('target:', candidate);
    }

    const inputArray = input.toLowerCase().split(' ');
    for (const rawSubInput of inputArray) {
      // Strip trailing slash for matching (e.g. "~/git/" → "~/git")
      const subInput = rawSubInput.endsWith('/') ? rawSubInput.slice(0, -1) : rawSubInput;
      if (!subInput) continue;
      // Expand ~ to home dir so "~/git/codev" matches "/Users/grimmer/git/codev"
      const home = getHomeDir();
      const expanded = subInput.startsWith('~/') && home
        ? (home + '/').toLowerCase() + subInput.slice(2)
        : subInput === '~' && home
          ? home.toLowerCase()
          : subInput;
      if (!target?.includes(expanded)) {
        return false;
      }
    }
    return true;
  };

  // --- Command palette (commands.ts, command-palette-ui.tsx) ---
  // The Sessions search box's text, as typing it does (also the palette's
  // "Full-text search" and leaving the palette with text after the `>`).
  const setSessionSearchText = (val: string) => {
    setSessionSearchValue(val);
    sessionSearchRef2.current = val;
    scheduleDeepSearch(val);
    setSessions(applySearchFilter(allSessions, val));
    setSelectedSessionIndex(0);
  };
  // Open a row: switch to its terminal, or resume it. Enter in the search
  // box and the palette's "Open the selected session" both come here.
  const openSessionRow = (s: any) => {
    if (s && !s.__liveOrphan && isExpiredRow(s, expiredSessions)) {
      flashBanner(EXPIRED_HINT);
    } else if (s && !s.__liveOrphan) {
      // Arm before opening, in case the bridge triggers the focus cycle synchronously.
      clearSessionSearchOnShowRef.current = true;
      window.electronAPI.openClaudeSession(
        s.sessionId,
        s.project,
        s.isActive,
        s.activePid,
        customTitles[s.sessionId],
        // A list member's captured account, when the row itself has none.
        s.accountLabel ?? s.__listMember?.accountLabel,
        switchStamp('enter', displayedSessions.length),
      );
    }
  };
  // ⌘↩ / ⌘-click (issue #167): a Claude Desktop row resumes in the
  // terminal instead of opening in Desktop — unless Desktop is running it;
  // any other row opens as ↩ / a click would (desktop-terminal-resume.ts).
  const openSessionRowModified = (s: any, via: 'enter' | 'click') => {
    if (!s || s.__liveOrphan) return;
    // A background session: ⌘↩ attaches it in a new tab (↩ says why it
    // cannot switch, and copies the same attach command).
    const bgPid = backgroundPidOf(s);
    if (bgPid) {
      clearSessionSearchOnShowRef.current = true;
      attachBackground(s.sessionId, bgPid);
      return;
    }
    const expired = isExpiredRow(s, expiredSessions);
    const action = modifiedOpenFor({ entrypoint: s.entrypoint, isActive: s.isActive, expired });
    if (action.kind === 'open') {
      if (via === 'enter') openSessionRow(s);
      else openSessionRowByClick(s);
      return;
    }
    if (action.kind === 'refuse') {
      flashBanner(action.reason);
      return;
    }
    clearSessionSearchOnShowRef.current = true;
    window.electronAPI.resumeSessionInTerminal(
      s.sessionId,
      s.project,
      !!s.isActive,
      customTitles[s.sessionId],
      s.accountLabel ?? s.__listMember?.accountLabel,
      switchStamp(via, displayedSessions.length),
    );
  };
  // A row's click (the same as ↩, timed as a click).
  const openSessionRowByClick = (session: any) => {
    // A running process with no session id has nothing to resume.
    if (session.__liveOrphan) return;
    if (isExpiredRow(session, expiredSessions)) {
      flashBanner(EXPIRED_HINT);
      return;
    }
    clearSessionSearchOnShowRef.current = true;
    window.electronAPI.openClaudeSession(
      session.sessionId,
      session.project,
      session.isActive,
      session.activePid,
      customTitles[session.sessionId],
      session.accountLabel ?? session.__listMember?.accountLabel,
      switchStamp('click', displayedSessions.length),
    );
  };
  const openPalette = (query: string) => {
    if (modeRef.current === 'terminal') return;
    paletteOpenRef.current = true;
    setPalette({ query, key: Date.now() });
    // State that lives in main, read fresh each time (cheap: no I/O beyond
    // the settings file and the controllers' own memory).
    Promise.all([
      window.electronAPI.getRemoteAccessState().catch((): null => null),
      window.electronAPI.getTranscriptArchiveStatus().catch((): null => null),
      window.electronAPI.getSessionTerminalApp().catch((): null => null),
    ]).then(([remote, archive, terminal]) => {
      setPaletteInfo({
        remoteAccess: remote ? (remote.enabled ? 'on' : 'off') : 'unknown',
        archive: archive ? (archive.running ? 'running' : archive.enabled ? 'on' : 'off') : 'unknown',
        defaultTerminal: typeof terminal === 'string' && terminal ? terminal : 'iterm2',
      });
    });
  };
  const closePalette = (search?: string) => {
    paletteOpenRef.current = false;
    setPalette(null);
    if (search !== undefined) {
      if (modeRef.current === 'sessions') setSessionSearchText(search);
      else setInputValue(search);
    }
    setTimeout(forceFocusOnInput, 0);
  };
  const recordCommandUse = (id: string) => {
    setCommandMru((prev) => {
      const next = pushMru(prev, id);
      try {
        localStorage.setItem(MRU_KEY, JSON.stringify(next));
      } catch {
        // Best effort, same as the other UI toggles.
      }
      return next;
    });
  };
  // For the listeners registered once at mount (stale-closure trap).
  const paletteActionsRef = useRef({ open: openPalette, close: () => closePalette() });
  paletteActionsRef.current = { open: openPalette, close: () => closePalette() };
  const identityUiRef = useRef(identityUi);
  identityUiRef.current = identityUi;
  // The layers this file owns (the identity hook and the palette report
  // their own): the ⌘G group picker / rename, the save-list dialog, the
  // account picker and Settings. Mirrored for the listeners registered once.
  const hostLayerOpenRef = useRef(false);
  hostLayerOpenRef.current = !!groupPrompt || !!saveListPrompt || !!launchPicker || settingsOpen;
  /**
   * ONE answer to "does an open layer own the keyboard?" — the right-click
   * menu, ⌘I details, ⌘O conversation, the palette, the ⌘G picker, the
   * save-list dialog, the account picker, Settings. While one is open,
   * nothing aimed at the list under it may act: the window-show refocus, a
   * click's refocus, the search box's row keys (↑↓ ↩ ⌘D ⌘G …), tab
   * switching, ⌘K and the global ⌃⌘K. QA found ⌘D unpinning a row behind the
   * conversation after the window was shown again and the search box had
   * taken focus back.
   */
  const layerOwnsKeyboard = (): boolean =>
    paletteOpenRef.current ||
    hostLayerOpenRef.current ||
    identityUiRef.current.hasOpenLayer();
  /**
   * Put focus back INTO the open layer, when it is not there already: the
   * palette's input, else the topmost dialog or menu — its reply box or
   * text field first, else its first focusable row, else itself. Settings
   * keeps focus with its own trap.
   */
  const focusOpenLayer = () => {
    if (paletteOpenRef.current) {
      paletteInputRef.current?.focus();
      return;
    }
    const layers = document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"]');
    const top = layers[layers.length - 1];
    if (!top || top.contains(document.activeElement)) return;
    const target =
      top.querySelector<HTMLElement>('textarea:not([disabled])') ??
      top.querySelector<HTMLElement>('input:not([disabled])') ??
      top.querySelector<HTMLElement>('[tabindex="0"]') ??
      top;
    target.focus({ preventScroll: true });
  };
  /** Window shown again, or a click outside any panel: the search box — unless a layer is open. */
  const refocusRespectingLayers = () => {
    if (layerOwnsKeyboard()) focusOpenLayer();
    else forceFocusOnInput();
  };
  // The Term tab has no palette: switching there closes it.
  useEffect(() => {
    if (mode === 'terminal' && paletteOpenRef.current) closePalette();
  }, [mode]);

  const paletteRow =
    mode === 'sessions' && selectedSessionIndex >= 0 ? displayedSessions[selectedSessionIndex] : undefined;
  const paletteSession = paletteRow && !paletteRow.__liveOrphan ? paletteRow : null;
  const commandState: CommandState = {
    tab: mode === 'projects' ? 'projects' : 'sessions',
    selected: paletteSession
      ? {
          title:
            customTitles[paletteSession.sessionId] ||
            paletteSession.__listMember?.title ||
            paletteSession.firstUserMessage ||
            paletteSession.projectName ||
            paletteSession.sessionId,
          pinned: paletteSession.sessionId in sessionMarks.pins,
          expired: isExpiredRow(paletteSession, expiredSessions),
          desktop: isDesktopSession(paletteSession),
          running: !!paletteSession.isActive,
          background: !!backgroundPidOf(paletteSession),
        }
      : null,
    pinCount: Object.keys(sessionMarks.pins).length,
    canSaveList: (liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive,
    liveOnly: liveOnlyActive,
    pinnedOnly,
    remoteAccess: paletteInfo.remoteAccess,
    archive: paletteInfo.archive,
    projects: pathArray.map((o) => ({
      path: o.value,
      name: (o.value.split('/').filter(Boolean).pop() || o.value).replace(/\.code-workspace$/, ' (Workspace)'),
    })),
    defaultTerminal: paletteInfo.defaultTerminal,
  };
  const switchTab = (tab: SwitcherMode) => {
    if (modeRef.current === tab) return;
    modeRef.current = tab;
    setMode(tab);
    if (tab === 'sessions') fetchClaudeSessions();
  };
  const paletteTarget = () => identityTargetOf(paletteSession, customTitles, expiredSessions, liveBySession);
  const commandActions: CommandActions = {
    switchTab,
    openSettings: (section) => setSettingsOpenToTab(section),
    openConversation: () => identityUi.runAction('conversation', paletteTarget()),
    openDetails: () => identityUi.runAction('details', paletteTarget()),
    copyReference: () => identityUi.runAction('copyReference', paletteTarget()),
    resumeSelected: () => openSessionRow(paletteSession),
    resumeSelectedInTerminal: () => openSessionRowModified(paletteSession, 'enter'),
    attachSelected: () => openSessionRowModified(paletteSession, 'enter'),
    newSession: (path, terminal) => {
      if (terminal === 'codev') window.electronAPI.launchNewClaudeSessionInCodev(path);
      else window.electronAPI.launchNewClaudeSession(path, undefined, terminal);
    },
    togglePin: () => paletteSession && togglePin(paletteSession),
    moveToGroup: () => paletteSession && openGroupPicker(paletteSession),
    unpinAll,
    saveList: openSaveListPrompt,
    toggleLiveOnly: () => {
      switchTab('sessions');
      toggleLiveOnly();
    },
    togglePinnedOnly: () => {
      switchTab('sessions');
      togglePinnedOnly();
    },
    fullTextSearch: () => {
      switchTab('sessions');
      const current = sessionSearchRef2.current.trim();
      // Added, not replacing: the other terms keep filtering (see ?).
      if (!/(^|\s)text:/.test(current)) setSessionSearchText(current ? `${current} text:` : 'text:');
    },
    setRemoteAccess: (on) => {
      flashBanner(on ? 'Turning remote access on…' : 'Turning remote access off…');
      (on ? window.electronAPI.enableRemoteAccess({}) : window.electronAPI.disableRemoteAccess())
        .then((st) => flashBanner(st?.error ? `Remote access: ${st.error}` : `Remote access: ${st?.message || (st?.enabled ? 'on' : 'off')}`))
        .catch((err: any) => flashBanner(`Remote access: ${err?.message || err}`));
    },
    archiveNow: () => {
      window.electronAPI
        .runTranscriptArchiveNow()
        .then((st) =>
          flashBanner(
            st?.running
              ? 'Archiving transcripts in the background — progress in Settings → Sessions'
              : 'The archive did not start — is it on in Settings → Sessions?',
          ),
        )
        .catch(() => flashBanner('The archive did not start'));
    },
    reloadSessions: () => {
      if (modeRef.current !== 'sessions') switchTab('sessions');
      else fetchClaudeSessions();
    },
    showCheatSheet: () => {
      switchTab('sessions');
      setSearchHelpOpen(true);
    },
    runInTerm: (text) => {
      switchTab('terminal');
      // The Term tab spawns its shell when first shown; give it a moment.
      const attempt = async (triesLeft: number): Promise<void> => {
        const r = await window.electronAPI.terminalRunCommand(text);
        if (r.ok) return;
        // (No strict null checks here, so the union does not narrow on `ok`.)
        const reason = 'reason' in r ? r.reason : 'invalid';
        const program = 'program' in r ? r.program : '';
        if (reason === 'not-started' && triesLeft > 0) {
          await new Promise((res) => setTimeout(res, 150));
          return attempt(triesLeft - 1);
        }
        flashBanner(
          reason === 'busy'
            ? `Not typed: the Term tab is running ${program || 'a program'} — quit it, or type the command yourself`
            : reason === 'not-started'
              ? 'Not typed: the Term tab’s shell is not ready yet — try again'
              : 'Not typed: the command must be one line',
        );
      };
      // Up to ~6 s: a first show spawns a login shell, which takes a moment.
      attempt(40).catch(() => flashBanner('Not typed: the Term tab did not answer'));
    },
  };

  return (
    <div
      style={{
        backgroundColor: SURFACE.list,
        borderRadius: RADIUS.window,
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '6px 15px',
          borderBottom: `1px solid ${LINE.subtle}`,
          backgroundColor: SURFACE.panel,
          // @ts-ignore — Electron-specific CSS property for frameless window dragging
          WebkitAppRegion: currentAppMode === 'normal' ? 'drag' : undefined,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            color: THEME.text.primary,
            fontWeight: 'bold',
            fontSize: FONT.display,
          }}
        >
          <span
            style={{
              color: THEME.primary,
              marginRight: '8px',
              fontSize: FONT.display,
            }}
          >
            {mode === 'sessions' ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" style={{ verticalAlign: 'middle' }}>
                {/* Anthropic-style starburst — organic, varied ray lengths */}
                {[
                  { angle: 0, len: 10 }, { angle: 30, len: 5.5 }, { angle: 55, len: 7 },
                  { angle: 90, len: 9.5 }, { angle: 125, len: 6 }, { angle: 155, len: 8 },
                  { angle: 180, len: 10 }, { angle: 210, len: 5 }, { angle: 240, len: 7.5 },
                  { angle: 270, len: 9 }, { angle: 305, len: 6.5 }, { angle: 335, len: 7 },
                ].map(({ angle, len }) => {
                  const rad = (angle * Math.PI) / 180;
                  return (
                    <line
                      key={angle}
                      x1="12" y1="12"
                      x2={12 + Math.cos(rad) * len}
                      y2={12 + Math.sin(rad) * len}
                      stroke={STATE.pin.star}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  );
                })}
              </svg>
            ) : mode === 'terminal' ? '💻' : '📂'}
          </span>
          <span
            data-tip={currentAppMode ? (currentAppMode === 'normal' ? 'CodeV · normal mode (a window)' : 'CodeV · menu bar mode') : undefined}
          >
            CodeV
          </span>
        </div>
        {/* @ts-ignore */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', WebkitAppRegion: 'no-drag' }}>
          {quickSwitcherShortcut && (
            <span
              onClick={() => setSettingsOpenToTab('shortcuts')}
              data-tip="Click to customize shortcuts"
              style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, cursor: 'pointer' }}
              onMouseEnter={(e) => { e.currentTarget.style.color = TEXT.body; }}
              onMouseLeave={(e) => { e.currentTarget.style.color = HINT_TEXT_COLOR; }}
            >
              {quickSwitcherShortcut}
            </span>
          )}
          {currentAppMode === 'normal' && (
            <span
              role="button"
              tabIndex={0}
              aria-label="Reset the window to its default size and position"
              data-tip="Normal mode · reset the window to its default size and position"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void resetWindowBounds()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void resetWindowBounds();
                }
              }}
              style={{ fontSize: FONT.sm, color: HINT_TEXT_COLOR, cursor: 'pointer' }}
              onMouseEnter={(e) => { e.currentTarget.style.color = TEXT.body; }}
              onMouseLeave={(e) => { e.currentTarget.style.color = HINT_TEXT_COLOR; }}
            >
              ⤢
            </span>
          )}
          <div
            role="tablist"
            aria-label="CodeV tabs"
            style={{
              display: 'flex',
              gap: '2px',
              padding: '2px',
              backgroundColor: SURFACE.list,
              border: `1px solid ${LINE.subtle}`,
              borderRadius: RADIUS.panel,
              overflow: 'hidden',
            }}
          >
            {(showProjectsTab || mode === 'projects') && (
            <button
              role="tab"
              aria-selected={mode === 'projects'}
              onClick={() => { modeRef.current = 'projects'; setMode('projects'); }}
              style={{
                padding: '4px 12px',
                fontSize: FONT.md,
                fontWeight: mode === 'projects' ? 600 : 'normal',
                border: 'none',
                borderRadius: RADIUS.control,
                cursor: 'pointer',
                backgroundColor: mode === 'projects' ? ACCENT.base : 'transparent',
                color: mode === 'projects' ? TEXT.onAccent : TEXT.secondary,
                transition: 'background-color 0.15s',
                lineHeight: '16px',
                WebkitAppearance: 'none',
              }}
            >
              Projects
            </button>
            )}
            <button
              role="tab"
              aria-selected={mode === 'sessions'}
              onClick={() => { modeRef.current = 'sessions'; setMode('sessions'); fetchClaudeSessions(); }}
              style={{
                padding: '4px 12px',
                fontSize: FONT.md,
                fontWeight: mode === 'sessions' ? 600 : 'normal',
                border: 'none',
                borderRadius: RADIUS.control,
                cursor: 'pointer',
                backgroundColor: mode === 'sessions' ? ACCENT.base : 'transparent',
                color: mode === 'sessions' ? TEXT.onAccent : TEXT.secondary,
                transition: 'background-color 0.15s',
                lineHeight: '16px',
                WebkitAppearance: 'none',
              }}
            >
              Sessions
            </button>
            <button
              role="tab"
              aria-selected={mode === 'terminal'}
              onClick={() => { modeRef.current = 'terminal'; setMode('terminal'); }}
              style={{
                padding: '4px 12px',
                fontSize: FONT.md,
                fontWeight: mode === 'terminal' ? 600 : 'normal',
                border: 'none',
                borderRadius: RADIUS.control,
                cursor: 'pointer',
                backgroundColor: mode === 'terminal' ? ACCENT.base : 'transparent',
                color: mode === 'terminal' ? TEXT.onAccent : TEXT.secondary,
                transition: 'background-color 0.15s',
                lineHeight: '16px',
                WebkitAppearance: 'none',
              }}
            >
              Term
            </button>
          </div>
          <PopupDefaultExample
            workingFolderPath={workingFolderPath}
            switcherMode={mode}
            openToTab={settingsOpenToTab}
            onOpenToTabConsumed={() => setSettingsOpenToTab(null)}
            onClosed={forceFocusOnInput}
            onOpenChange={setSettingsOpen}
            saveCallback={(key: string, value: string | boolean) => {
              if (key === 'sessionPreviewUserPrompt') {
                const userPrompt = asUserPrompt(value);
                if (userPrompt) setSessionPreview((p) => ({ ...p, userPrompt }));
              } else if (key === 'sessionPreviewAssistantReply') {
                setSessionPreview((p) => ({ ...p, assistantReply: value === true }));
              }
            }}
          />
        </div>
      </div>

      {/* Terminal tab: always mounted, use visibility (not display) to preserve xterm layout and avoid re-fit flash (#99) */}
      <div style={{
        flex: mode === 'terminal' ? 1 : 0,
        overflow: 'hidden',
        visibility: mode === 'terminal' ? 'visible' : 'hidden',
        position: mode === 'terminal' ? 'relative' : 'absolute',
        width: mode === 'terminal' ? undefined : '100%',
        height: mode === 'terminal' ? undefined : '100%',
      }}>
        <TerminalTab
          visible={mode === 'terminal'}
          onLaunchExternal={async () => {
            const cwd = await window.electronAPI.terminalGetCwd();
            if (cwd) {
              window.electronAPI.launchNewClaudeSession(cwd);
            }
          }}
        />
      </div>

      {/* Mode change banner */}
      {modeBanner && (
        <div style={{
          padding: '6px 15px',
          backgroundColor: 'rgba(0, 188, 212, 0.1)',
          borderBottom: '1px solid rgba(0, 188, 212, 0.2)',
          fontSize: FONT.sm,
          color: ACCENT.soft,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span>{modeBanner}</span>
          <span
            style={{ cursor: 'pointer', color: HINT_TEXT_COLOR, marginLeft: '8px' }}
            onClick={() => setModeBanner(null)}
          >
            x
          </span>
        </div>
      )}

      {mode !== 'terminal' && palette ? (
        <CommandPalette
          key={palette.key}
          initialQuery={palette.query}
          state={commandState}
          actions={commandActions}
          mru={commandMru}
          onRan={recordCommandUse}
          onClose={closePalette}
          inputRef={paletteInputRef}
        />
      ) : mode !== 'terminal' && (mode === 'sessions' ? (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '10px 15px 0' }}>
            {/* The box keeps one width (review P6): `by match` and
                `save list…` sit INSIDE its right end while they apply,
                instead of reserving width beside it — which made the
                empty box ~130px narrower and cut its placeholder at the
                640px minimum width. */}
            <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex' }}>
              <input
                ref={sessionSearchRef}
                value={sessionSearchValue}
              onChange={(e) => {
                // `>` first = command mode; `\>` = a literal `>` (commands.ts).
                const change = interpretSearchBox(sessionSearchValue, e.target.value);
                if (change.kind === 'command' && !(e.nativeEvent as InputEvent).isComposing) {
                  openPalette(change.query);
                  return;
                }
                setSessionSearchText(change.kind === 'search' ? change.value : e.target.value);
              }}
              onKeyDown={(e) => {
                if (
                  identityUi.handleKey(
                    e,
                    withSearchJump(
                      identityTargetOf(displayedSessions[selectedSessionIndex], customTitles, expiredSessions, liveBySession),
                    ),
                  )
                ) {
                  return;
                }
                // A layer is open but the key landed here: it is the layer's.
                // Nothing below may act on the list hidden under it.
                if (layerOwnsKeyboard()) {
                  e.preventDefault();
                  focusOpenLayer();
                  return;
                }
                // `r`: reply to the selected row without opening it — only
                // when the key cannot be typing (reply-sender.ts).
                if (
                  quickReplyKeyOpens({
                    e: {
                      key: e.key,
                      metaKey: e.metaKey,
                      ctrlKey: e.ctrlKey,
                      altKey: e.altKey,
                      shiftKey: e.shiftKey,
                      isComposing: (e.nativeEvent as KeyboardEvent).isComposing,
                      keyCode: e.keyCode,
                      code: e.code,
                    },
                    searchText: sessionSearchValue,
                    selectedIndex: selectedSessionIndex,
                    pickedByKeyboard: keyboardIndexRef.current === selectedSessionIndex,
                    replyable: (() => {
                      const s = displayedSessions[selectedSessionIndex];
                      return !!s && !s.__liveOrphan && !!s.sessionId && !isExpiredRow(s, expiredSessions);
                    })(),
                  })
                ) {
                  e.preventDefault();
                  const t = identityTargetOf(displayedSessions[selectedSessionIndex], customTitles, expiredSessions, liveBySession);
                  if (t) setQuickReply(t);
                  return;
                }
                // The quick reply lost focus (the window was hidden, a click):
                // Esc here closes it before it clears the search or hides.
                if (e.key === 'Escape' && quickReply) {
                  e.preventDefault();
                  setQuickReply(null);
                  return;
                }
                if (e.key === 'Escape') {
                  if (sessionSearchValue) {
                    setSessionSearchValue('');
                    sessionSearchRef2.current = '';
                    scheduleDeepSearch('');
                    setSessions(allSessions);
                  } else {
                    hideApp();
                  }
                } else if (
                  // #153: ← folds the selected row's project, → unfolds the
                  // folded project right above it. Only with an empty box —
                  // with text, the arrows move the caret.
                  (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
                  !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey &&
                  !sessionSearchValue &&
                  projectGroups.length > 0
                ) {
                  const g =
                    e.key === 'ArrowLeft'
                      ? groupAtRow(projectGroups, selectedSessionIndex)
                      : collapsedGroupAbove(projectGroups, selectedSessionIndex, displayedSessions.length);
                  if (g) {
                    e.preventDefault();
                    setProjectCollapsed(g.key, e.key === 'ArrowLeft');
                    if (e.key === 'ArrowLeft') {
                      setSelectedSessionIndex(
                        Math.max(0, Math.min(g.headerIndex, displayedSessions.length - g.count - 1)),
                      );
                    }
                  }
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSelectedSessionIndex((i) => {
                    const next = Math.min(i + 1, displayedSessions.length - 1);
                    keyboardIndexRef.current = next;
                    setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
                    return next;
                  });
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSelectedSessionIndex((i) => {
                    const next = i <= 0 ? -1 : i - 1;
                    keyboardIndexRef.current = next;
                    if (next >= 0) {
                      setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
                    }
                    return next;
                  });
                } else if (e.key === 'PageDown') {
                  e.preventDefault();
                  setSelectedSessionIndex((i) => {
                    const next = Math.min(i + 5, displayedSessions.length - 1);
                    keyboardIndexRef.current = next;
                    setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
                    return next;
                  });
                } else if (e.key === 'PageUp') {
                  e.preventDefault();
                  setSelectedSessionIndex((i) => {
                    const next = Math.max(i - 5, 0);
                    keyboardIndexRef.current = next;
                    setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
                    return next;
                  });
                } else if (e.key === 'Enter') {
                  const idx = selectedSessionIndex >= 0 ? selectedSessionIndex : 0;
                  // ⌘↩: a Claude Desktop row resumes in the terminal (#167).
                  if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey) {
                    e.preventDefault();
                    openSessionRowModified(displayedSessions[idx], 'enter');
                  } else {
                    openSessionRow(displayedSessions[idx]);
                  }
                } else if (
                  (e.metaKey || e.ctrlKey) &&
                  !e.shiftKey &&
                  !e.altKey &&
                  (e.key === 'g' || e.key === 'G')
                ) {
                  // ⌘G: move the selected pin to a group — or pin an unpinned
                  // row straight into one. Same explicit-selection rule as ⌘D.
                  e.preventDefault();
                  if (selectedSessionIndex < 0) return;
                  const s = displayedSessions[selectedSessionIndex];
                  if (s && !s.__liveOrphan) openGroupPicker(s);
                } else if ((e.metaKey || e.ctrlKey) && (e.key === 'd' || e.key === 'D')) {
                  // ⌘D toggles pin, ⇧⌘D toggles hide on the selected row.
                  // Requires an EXPLICIT selection (hover or arrow keys):
                  // defaulting to row 0 — unlike Enter, which opens the top
                  // result — made a bare ⌘D after a tab switch silently toggle
                  // the first pinned-zone row (user-reported footgun).
                  e.preventDefault();
                  if (selectedSessionIndex < 0) return;
                  const s = displayedSessions[selectedSessionIndex];
                  // A process with no session id has nothing to pin or hide.
                  if (s && !s.__liveOrphan) {
                    // ⇧⌘D on a zone row = unpin + fold (pin/hide are exclusive)
                    if (e.shiftKey) {
                      toggleHide(s);
                    } else {
                      togglePin(s);
                    }
                  }
                }
              }}
                // The two prefixes nothing else on screen mentions (review P9).
                // Fits the box at 800px wide with every chip in the row.
                placeholder="Search · text: full text · > commands"
                autoFocus
                style={{
                  backgroundColor: SURFACE.field,
                  border: `1px solid ${LINE.default}`,
                  borderRadius: RADIUS.control,
                  // Room on the right for the chips that sit inside the box
                  // while searching; the text stays left-aligned, so the
                  // caret never moves when they appear.
                  padding: `10px ${searchBoxPadRight}px 10px 12px`,
                  width: '100%',
                  boxSizing: 'border-box',
                  color: THEME.text.primary,
                  fontSize: FONT.lg,
                  outline: 'none',
                }}
              />
              <span
                style={{
                  position: 'absolute',
                  right: '8px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                {/* Issue #146: order a search by when the match happened. Only
                    while searching — it has no meaning for the timeline.
                    It and `save list…` sit inside the box's right end, which
                    reserves room for the ones shown (searchBoxPadRight), so
                    the box keeps its width and the caret does not move
                    (docs/ui-ux-review-2026-12.md, P6). */}
                <span
                  role="button"
                  tabIndex={0}
                  aria-pressed={sortByMatch}
                  data-tip={
                    sortByMatch
                      ? 'Ordered by when the match happened; click for last activity'
                      : 'Order by when the match happened instead of the session’s last activity'
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    sortByMatchRef.current = !sortByMatch;
                    setSortByMatch(!sortByMatch);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      sortByMatchRef.current = !sortByMatch;
                      setSortByMatch(!sortByMatch);
                    }
                  }}
                  style={{
                    ...(sortByMatch ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE),
                    ...(isSearchingSessions ? null : RESERVED_CHIP_HIDDEN),
                  }}
                >
                  by match
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  data-tip="Save the sessions shown as a named list"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    // The document-level click handler refocuses the search box
                    // (forceFocusOnInput); let the dialog's input keep focus.
                    e.stopPropagation();
                    openSaveListPrompt();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openSaveListPrompt();
                    }
                  }}
                  style={{
                    ...LISTS_CHIP_STYLE,
                    ...((liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive
                      ? null
                      : RESERVED_CHIP_HIDDEN),
                  }}
                >
                  save list…
                </span>
              </span>
            </div>
            {/* The query language (issue #140) has no discoverability of its
                own; one chip opens the cheat sheet. */}
            <span
              role="button"
              tabIndex={0}
              aria-pressed={searchHelpOpen}
              data-tip={
                searchHelpOpen
                  ? 'Hide search syntax and keys'
                  : 'Search syntax (title: branch: text: #147 …) and the keys for the selected row'
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setSearchHelpOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSearchHelpOpen((v) => !v);
                }
              }}
              style={{
                ...SCOPE_CHIP_STYLE,
                border: `1px solid ${searchHelpOpen ? LINE.strong : LINE.default}`,
                color: searchHelpOpen ? TEXT.primary : TEXT.hint,
                padding: '1px 5px',
              }}
            >
              ?
            </span>
            {/* #153: group the list by project, inside whatever scope or
                search is active. Not a scope: it changes the order, not
                which sessions show. */}
            <span
              role="button"
              tabIndex={0}
              aria-pressed={groupByProject}
              data-tip={
                groupByProject
                  ? 'Grouped by project (newest project first); click for one list by time. ← / → on a row folds / unfolds its project'
                  : 'Group the sessions by project, newest project first; pinned sessions stay on top'
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleGroupByProject}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleGroupByProject();
                }
              }}
              style={groupByProject ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE}
            >
              by project
            </span>
            {/* Scope chips: live processes (issue #94) and saved lists
                (issue #145). Here, not in the list, because this row has
                spare width and the list has no spare height. */}
            <span
              role="button"
              tabIndex={0}
              aria-pressed={liveOnlyActive}
              data-tip={
                liveOnlyActive
                  ? `Show every session again${liveReport ? ` · measured ${formatRelativeTime(liveReport.measuredAt)}; re-read on each open and on toggling${memorySummary ? ` · ${memorySummary}` : ''}` : ''}`
                  : `Show only sessions with a running process${staleCount ? ` · ${staleCount} stale registration${staleCount > 1 ? 's' : ''} in ~/.claude/sessions` : ''}${memorySummary ? ` · ${memorySummary}` : ''}`
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleLiveOnly}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleLiveOnly();
                }
              }}
              style={liveOnlyActive ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE}
            >
              ● {liveCount} live{staleCount > 0 ? ` ⚠${staleCount}` : ''}
            </span>
            {/* Stays while its own filter is on, so the click that turned
                it on can turn it off even after the last one was answered. */}
            {(waitingCount > 0 || sessionSearchValue.trim() === 'is:waiting') && (
              <span
                role="button"
                tabIndex={0}
                aria-pressed={sessionSearchValue.trim() === 'is:waiting'}
                data-tip={
                  sessionSearchValue.trim() === 'is:waiting'
                    ? 'Show every session again'
                    : `${waitingCount} running session${waitingCount === 1 ? ' is' : 's are'} waiting for you (a permission prompt or a question) — click to list only ${waitingCount === 1 ? 'it' : 'them'} (is:waiting)`
                }
                onMouseDown={(e) => e.preventDefault()}
                onClick={toggleWaitingScope}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleWaitingScope();
                  }
                }}
                style={
                  waitingCount === 0
                    ? // Its filter is on but nothing waits: a plain chip, not
                      // the loud orange that means "someone needs you".
                      { ...SCOPE_CHIP_STYLE, color: TEXT.secondary, border: `1px solid ${LINE.default}` }
                    : {
                        ...SCOPE_CHIP_STYLE,
                        color: sessionSearchValue.trim() === 'is:waiting' ? TEXT.onHighlight : STATE.attention.text,
                        backgroundColor: sessionSearchValue.trim() === 'is:waiting' ? STATE.attention.text : 'transparent',
                        border: `1px solid ${STATE.attention.text}`,
                        fontWeight: 600,
                      }
                }
              >
                {waitingCount > 0 ? `${waitingCount} waiting` : 'none waiting'}
              </span>
            )}
            {/* Machine-wide memory, shown only when it is a problem: swap is
                what said "trouble" first the night 42 claude processes
                pushed a 32GB machine to 18GB of swap. Normal pressure stays
                in the live chip's tooltip. */}
            {memoryWarning && (
              <span
                data-tip={`${memoryWarning.detail} — close sessions (save a list first) or quit heavy apps; macOS only clears swap on a restart`}
                style={{
                  ...SCOPE_CHIP_STYLE,
                  cursor: 'default',
                  border: `1px solid ${memoryWarning.critical ? STATE.danger.line : STATE.pin.text}`,
                  color: memoryWarning.critical ? STATE.danger.text : STATE.pin.text,
                }}
              >
                {memoryWarning.label}
              </span>
            )}
            {liveOnlyActive && (
              <span
                role="button"
                tabIndex={0}
                aria-pressed={liveStats}
                data-tip={
                  liveStats
                    ? 'Hide per-row memory and uptime'
                    : 'Show each running session’s memory and uptime (which one to close first)'
                }
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setLiveStats((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setLiveStats((v) => !v);
                  }
                }}
                style={liveStats ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE}
              >
                stats
              </span>
            )}
            <span
              role="button"
              tabIndex={0}
              aria-pressed={listsExpanded}
              data-tip={
                sessionLists.length === 0
                  ? 'No saved lists yet — scope the list (live / only / search) and click "save list…"'
                  : listsExpanded
                    ? 'Hide saved lists'
                    : 'Show saved lists'
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setListsExpanded((v) => !v);
                setConfirmDeleteListId(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setListsExpanded((v) => !v);
                }
              }}
              style={listsExpanded && !listViewActive ? LISTS_CHIP_ACTIVE_STYLE : LISTS_CHIP_STYLE}
            >
              🗂 {sessionLists.length}
            </span>
            {/* Tabular digits: a count that changes while typing does not
                nudge the search box. */}
            {/* The count is the one item here that may shrink: at the 640px
                minimum width it used to push past the window's edge. */}
            <span style={{ color: TEXT.hint, fontSize: FONT.sm, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {/* Scoped modes must report what is on screen — an unscoped
                  count next to a filtered list reads as a bug. */}
              {/* Rows folded under a project header count as listed (#153
                  folds are a view, not a filter), and the fold is named. */}
              {listViewActive && viewingList
                ? `${listedCount} of ${viewingList.members.length} in list${foldedCount ? ` · ${foldedCount} folded` : ''}`
                : liveOnlyActive
                  ? // The chip already carries the live count; repeating it
                    // here read as a second, disagreeing number. Show the
                    // memory of what is listed, and a count only when a
                    // search has narrowed the list.
                    isSearchingSessions
                    ? `${listedCount} of ${liveCount}${foldedCount ? ` (${foldedCount} folded)` : ''} · ${formatMb(displayedRssKb)}`
                    : formatMb(displayedRssKb)
                  : (() => {
                      const n = pinnedOnlyActive ? displayedSessions.length : sessions.length;
                      return `${n} session${n === 1 ? '' : 's'}`;
                    })()}
            </span>
          </div>
          {searchHelpOpen && (
            // A two-column table, "type" and "finds" (review P8): it was
            // seven lines of monospace that wrapped mid-sentence. What to
            // type stays monospace; what it does is in the UI font.
            <div
              style={{
                margin: '4px 15px 0',
                padding: '6px 8px',
                border: `1px solid ${LINE.default}`,
                borderRadius: RADIUS.control,
                color: THEME.text.secondary,
                fontSize: FONT.sm,
                lineHeight: '16px',
                display: 'grid',
                gridTemplateColumns: 'fit-content(45%) 1fr',
                columnGap: '14px',
                rowGap: '1px',
              }}
            >
              {(
                [
                  [['title:x', 'branch:x', 'msg:x', 'project:x', 'account:x', 'recap:x', 'group:x'], 'x in that field only'],
                  [['"two words"'], 'the words together, in that order'],
                  null,
                  [['has:pr|title|branch|recap'], 'sessions that have one'],
                  [['is:live|pinned'], 'running now / pinned'],
                  [['is:waiting|working|idle'], 'running and waiting for you / mid-turn / at rest'],
                  [['after:7d|2026-09-01|today', 'before:…'], 'by last activity'],
                  null,
                  [
                    ['#147', 'pr:147', 'owner/repo#147', '…/pull/147', '…/issues/147'],
                    'a pull request or issue, also in what Claude said; any spelling finds the others. #N is broad; pr:N and a repo are strict',
                  ],
                  null,
                  [['bare words'], 'everything; every term must hold; a session id by prefix (4+ hex)'],
                  [
                    ['text:x', 'text:"two words"'],
                    'full text: everything you and Claude said, in any language, best match first; other terms still filter',
                  ],
                  [
                    ['link:<pasted link>', 'link:slack', 'link:owner/repo#12'],
                    'a link anywhere in the transcript, tool calls and results too; a pasted Slack or GitHub link finds its thread or PR exactly',
                  ],
                  null,
                  [['>'], `first character: commands (or ⌘K; ${commandPaletteShortcut || '⌃⌘K'} anywhere). Tab completes, ↩ runs, Esc returns`],
                  [['>$ git status'], 'runs a shell command in the Term tab'],
                  [['\\>'], 'searches for a literal >'],
                ] as ([string[], string] | null)[]
              ).map((row, i) =>
                row === null ? (
                  <div key={i} style={{ gridColumn: '1 / -1', borderTop: `1px solid ${LINE.subtle}`, margin: '3px 0' }} />
                ) : (
                  <Fragment key={i}>
                    <span style={{ color: TEXT.primary, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                      {row[0].map((t, j) => (
                        <Fragment key={t}>
                          {j > 0 && ' '}
                          <span style={{ whiteSpace: 'nowrap' }}>{t}</span>
                        </Fragment>
                      ))}
                    </span>
                    <span>{row[1]}</span>
                  </Fragment>
                ),
              )}
              {/* The selected-row keys added after the query language had no
                  place on screen but a row's tooltip; this sheet is where a
                  user already looks for "what can I type". Settings →
                  Shortcuts has the full table. */}
              <div style={{ gridColumn: '1 / -1', borderTop: `1px solid ${LINE.subtle}`, marginTop: '2px', paddingTop: '4px' }}>
                keys on the selected row:{' '}
                {[
                  ['↩', 'open'],
                  ['⌘↩', 'Desktop session: resume in a terminal'],
                  ['⌘O', 'conversation'],
                  ['r', 'reply here (empty search, row picked with ↑↓)'],
                  ['⌥R', 'reply here, also while searching or filtering'],
                  ['⌘I', 'details (Space marks lines, Enter copies them, ⌘A copies all)'],
                  ['⌘→', 'details under the row'],
                  ['⌘D', 'pin'],
                  ['⌘G', 'pin to group / move'],
                  ['⇧⌘D', 'hide'],
                  ['⇧⌘C', 'copy reference'],
                  ['right-click', 'copy menu'],
                ].map(([k, what], i) => (
                  <Fragment key={k}>
                    {i > 0 && ' · '}
                    <span style={{ color: TEXT.primary, whiteSpace: 'nowrap' }}>{k}</span> {what}
                  </Fragment>
                ))}
                {' '}— every key: Settings → Shortcuts
              </div>
            </div>
          )}
          {isFullTextSearch && (
            <div style={{ margin: '4px 15px 0', color: TEXT.raisedHint, fontSize: FONT.sm }}>
              {(() => {
                const res = fullText?.response;
                if (!res) return 'full text · searching…';
                if (res.ok === false) {
                  return res.reason === 'unavailable' ? (
                    <span style={{ color: STATE.pin.text }}>
                      ⚠ full-text search is not available in this build (codev-index is missing)
                    </span>
                  ) : (
                    <span style={{ color: STATE.pin.text }}>⚠ full-text search failed: {res.message}</span>
                  );
                }
                const age = describeAge(indexAgeMs(res.indexCheckedAt, Date.now()));
                return (
                  <>
                    full text · {res.sessions.length} session{res.sessions.length === 1 ? '' : 's'}
                    {res.totalSessions > res.sessions.length && res.sessions.length === 100
                      ? ` (best 100 of ${res.totalSessions})`
                      : ''}
                    {' '}· best match first · index {age}
                    {res.indexComplete ? '' : ' (still building)'}
                    {fullText?.pending ? ' · searching…' : ''}
                  </>
                );
              })()}
            </div>
          )}
          {parsedSearch.ignored.length > 0 && (
            <div style={{ margin: '4px 15px 0', color: STATE.pin.text, fontSize: FONT.sm }}>
              ⚠ ignored: {parsedSearch.ignored.join(' ')}
              {' '}— unreadable value (see <span style={{ color: TEXT.primary }}>?</span>)
            </div>
          )}
          {/* The store exists but cannot be trusted as written. Say so, with
              what it holds — never rewrite it from here (same policy as the
              marks store; a future format change gets a migration, not a
              repair button). */}
          {listsStoreProblem && (
            <div style={{ margin: '4px 15px 0', color: STATE.pin.text, fontSize: FONT.sm }}>
              {listsStoreProblem.parseable
                ? `⚠ ~/.config/codev/session-lists.json cannot be trusted as written (${listsStoreProblem.rawLists} list${listsStoreProblem.rawLists === 1 ? '' : 's'} / ${listsStoreProblem.rawMembers} session${listsStoreProblem.rawMembers === 1 ? '' : 's'} inside) — fix or remove it; saved lists are unavailable until then`
                : '⚠ ~/.config/codev/session-lists.json is not valid JSON — fix or remove it; saved lists are unavailable until then'}
            </div>
          )}
          {listsNotice && (
            <div style={{ margin: '4px 15px 0', color: STATE.danger.text, fontSize: FONT.sm }}>
              ⚠ {listsNotice}
            </div>
          )}
          {pinsUndo && (
            <div style={{ margin: '4px 15px 0', color: STATE.pin.text, fontSize: FONT.sm }}>
              📌 Unpinned {pinsUndo.count} session{pinsUndo.count === 1 ? '' : 's'} ·{' '}
              <span
                role="button"
                tabIndex={0}
                data-tip="Pin them again, as they were"
                onMouseDown={(e) => e.preventDefault()}
                onClick={undoUnpinAll}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    undoUnpinAll();
                  }
                }}
                style={{ textDecoration: 'underline', cursor: 'pointer' }}
              >
                Undo
              </span>
            </div>
          )}
          <div ref={sessionListRef} style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable', padding: '0 12px 8px' }}>
            {/* A list being viewed: its header replaces every other zone. */}
            {listViewActive && viewingList && (
              <div style={LISTS_HEADER_STYLE}>
                <span data-tip={`Saved ${new Date(viewingList.createdAt).toLocaleString()}`}>
                  🗂 {viewingList.name} ({viewingList.members.length}) · saved {formatRelativeTime(viewingList.createdAt)}
                  {' '}
                  <span
                    role="button"
                    tabIndex={0}
                    data-tip="Rename this list"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      openRenameListPrompt(viewingList.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openRenameListPrompt(viewingList.id);
                      }
                    }}
                    style={{ cursor: 'pointer', color: HINT_TEXT_COLOR, fontSize: FONT.sm }}
                  >
                    ✎
                  </span>
                </span>
                {(() => {
                  // Only the members NOT running, by the ps join: pressing
                  // it twice opens nothing the second time. The projected
                  // cost is on the button because that cost — a process per
                  // session — is exactly why this is a deliberate act.
                  const liveIds = liveSessionIds();
                  // An auto backup restores what is still ticked in its
                  // checklist (below the header); a saved list, every member.
                  const notRunning = viewingList.members.filter(
                    (m) =>
                      !isRunning(m, liveIds) &&
                      !(viewingList.kind === 'auto' && uncheckedRestoreIds.has(m.sessionId)),
                  );
                  const n = notRunning.length;
                  // Unticked members are not running: "all running" would
                  // be false for them.
                  const noneTicked =
                    n === 0 &&
                    viewingList.kind === 'auto' &&
                    viewingList.members.some((m) => !isRunning(m, liveIds));
                  const meanKb =
                    liveReport && liveReport.live.length > 0
                      ? liveReport.totalRssKb / liveReport.live.length
                      : 145 * 1024;
                  const projected = formatMb(n * meanKb);
                  const armed = confirmOpenListId === viewingList.id;
                  const idle = n === 0 || openingList;
                  const label = openingList
                    ? 'opening…'
                    : noneTicked
                      ? 'none ticked'
                      : n === 0
                        ? 'all running'
                        : armed
                          ? `open ${n} · ~${projected}?`
                          : `▶ open ${n}`;
                  const fire = () => {
                    if (idle) return;
                    if (armed) openListMembers(notRunning);
                    else setConfirmOpenListId(viewingList.id);
                  };
                  return (
                    <span
                      role="button"
                      tabIndex={idle ? -1 : 0}
                      aria-disabled={idle}
                      data-tip={
                        noneTicked
                          ? 'Every member not running is unticked in the checklist below — tick the ones to reopen'
                          : n === 0
                            ? 'Every member of this list has a running process'
                            : armed
                              ? `Click again to resume ${n} session${n === 1 ? '' : 's'} in the configured terminal (~${projected} of processes, one every 0.7s)`
                              : `Resume the ${n} member${n === 1 ? '' : 's'} not running · ~${projected} of processes`
                      }
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        fire();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          fire();
                        }
                      }}
                      style={{
                        ...LISTS_CHIP_STYLE,
                        marginLeft: 'auto',
                        marginRight: '6px',
                        cursor: idle ? 'default' : 'pointer',
                        color: idle ? TEXT.hint : armed ? STATE.pin.text : LISTS_CHIP_STYLE.color,
                        border: `1px solid ${idle ? LINE.default : armed ? STATE.pin.text : STATE.list.line}`,
                      }}
                    >
                      {label}
                    </span>
                  );
                })()}
                {viewingList.kind === 'auto' && (
                  <span
                    role="button"
                    tabIndex={0}
                    data-tip="Keep this backup: it becomes a saved list, and rotation (newest 10) no longer deletes it"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      keepList(viewingList.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        keepList(viewingList.id);
                      }
                    }}
                    style={{ ...LISTS_CHIP_STYLE, marginRight: '6px' }}
                  >
                    keep
                  </span>
                )}
                <span
                  role="button"
                  tabIndex={0}
                  data-tip="Back to every session"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={closeList}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      closeList();
                    }
                  }}
                  style={LISTS_CHIP_STYLE}
                >
                  ✕ close
                </span>
              </div>
            )}
            {/* Restore checklist of an auto backup: every member not running,
                ticked by default; the open button takes what stays ticked. */}
            {listViewActive && viewingList && viewingList.kind === 'auto' && (() => {
              const liveIds = liveSessionIds();
              const candidates = viewingList.members.filter((m) => !isRunning(m, liveIds));
              if (candidates.length === 0) return null;
              const toggle = (id: string) =>
                setUncheckedRestoreIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              return (
                <div
                  aria-label="Members to reopen"
                  style={{ margin: '2px 2px 6px', padding: '4px 8px', border: `1px solid ${LINE.default}`, borderRadius: '6px', fontSize: FONT.sm }}
                >
                  <div style={{ color: TEXT.hint, marginBottom: '2px' }}>
                    Reopen — untick what should stay closed:
                  </div>
                  {candidates.map((m) => (
                    <label
                      key={m.sessionId}
                      style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: THEME.text.secondary, whiteSpace: 'nowrap', overflow: 'hidden' }}
                    >
                      <input
                        type="checkbox"
                        checked={!uncheckedRestoreIds.has(m.sessionId)}
                        onChange={() => toggle(m.sessionId)}
                      />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {m.title || m.projectName}
                        {m.title ? ` · ${m.projectName}` : ''}
                        {m.accountLabel ? ` · ${m.accountLabel}` : ''}
                        {m.background ? ' · bg' : ''}
                      </span>
                    </label>
                  ))}
                </div>
              );
            })()}
            {/* Saved lists zone: one row per list; click to view it. Opens
                even when empty — a chip that does nothing reads as broken. */}
            {!listViewActive && listsExpanded && (
              <>
                <div style={LISTS_HEADER_STYLE}>
                  <span>🗂 Lists ({manualLists.length})</span>
                </div>
                {manualLists.length === 0 && (
                  <div style={{ ...LIST_ROW_STYLE, cursor: 'default', color: THEME.text.secondary }}>
                    No saved lists yet — turn on <span style={SCOPE_CHIP_STYLE}>● live</span>, <span style={PINNED_ONLY_CHIP_STYLE}>only</span> or type a search, then click <span style={LISTS_CHIP_STYLE}>save list…</span>
                  </div>
                )}
                {(() => {
                  const listRow = (l: SessionList) => (
                  // See LIST_WRAPPER_STYLE: opener + two controls as siblings.
                  <div
                    key={l.id}
                    className="codev-list-row"
                    style={LIST_WRAPPER_STYLE}
                    onClick={(e) => {
                      // Only a click that landed on the wrapper itself; the
                      // opener and the controls handle their own.
                      if (e.target === e.currentTarget) openList(l.id);
                    }}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label={`Open list ${l.name}, ${l.members.length} sessions`}
                      data-tip={`${l.members.length} sessions · saved ${new Date(l.createdAt).toLocaleString()} · click or Enter to view`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => openList(l.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openList(l.id);
                        }
                      }}
                      style={LIST_OPENER_STYLE}
                    >
                      <span style={{ color: STATE.list.text, fontWeight: 500, flexShrink: 0 }}>{l.name}</span>
                      <span style={{ color: THEME.text.secondary, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {l.members.length} sessions · {formatRelativeTime(l.createdAt)}
                        {' · '}
                        {l.members.slice(0, 4).map((m) => m.title || m.projectName).join(' · ')}
                        {l.members.length > 4 ? ' …' : ''}
                      </span>
                    </div>
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`Rename list ${l.name}`}
                      data-tip="Rename this list"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        openRenameListPrompt(l.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          openRenameListPrompt(l.id);
                        }
                      }}
                      style={{ ...LIST_CONTROL_STYLE, color: HINT_TEXT_COLOR }}
                    >
                      ✎
                    </span>
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`Delete list ${l.name}`}
                      data-tip={confirmDeleteListId === l.id ? 'Click again to delete this list' : 'Delete this list'}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirmDeleteListId === l.id) deleteList(l.id);
                        else setConfirmDeleteListId(l.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (confirmDeleteListId === l.id) deleteList(l.id);
                          else setConfirmDeleteListId(l.id);
                        }
                      }}
                      style={{
                        ...LIST_CONTROL_STYLE,
                        paddingRight: '10px',
                        color: confirmDeleteListId === l.id ? STATE.danger.text : HINT_TEXT_COLOR,
                      }}
                    >
                      {confirmDeleteListId === l.id ? 'delete?' : '✕'}
                    </span>
                  </div>
                  );
                  return (
                    <>
                      {manualLists.map(listRow)}
                      {autoLists.length > 0 && (
                        <div
                          role="button"
                          tabIndex={0}
                          aria-expanded={autoBackupsExpanded}
                          data-tip="Written by CodeV when the running sessions change, every 15 minutes and on quit; the newest 10 are kept (Settings → Sessions)"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setAutoBackupsExpanded((v) => !v)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setAutoBackupsExpanded((v) => !v);
                            }
                          }}
                          style={{ ...LIST_ROW_STYLE, color: TEXT.hint, fontSize: FONT.sm }}
                        >
                          {autoBackupsExpanded ? '▾' : '▸'} Auto backups ({autoLists.length})
                        </div>
                      )}
                      {autoBackupsExpanded && autoLists.map(listRow)}
                    </>
                  );
                })()}
                <div style={{ borderTop: `1px solid ${SURFACE.raised}`, margin: '4px 2px 3px' }} />
              </>
            )}
            {/* The header heads the pinned zone, so it shows where the zone
                is, plus in the pinned-only scope (its "only" chip is the way
                out). While searching everywhere the pins are among the
                results, not under it: an empty "Pinned (5)" above project
                groups, or above no result at all, read as a section that had
                lost its rows (QA). */}
            {pinnedRows.length > 0 && !liveOnlyActive && !listViewActive &&
              (!isSearchingSessions || pinnedOnlyActive) && (
              <div className="codev-pinned-header" style={PINNED_HEADER_STYLE}>
                <span
                  role="button"
                  tabIndex={0}
                  data-tip={
                    canGroupPins
                      ? 'Click to group pins at the top / leave them in time order · ⌘D pin/unpin · ⌘G pin to group / move · ⇧⌘D hide'
                      : 'Grouping applies while browsing every session'
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={canGroupPins ? togglePinnedCollapsed : undefined}
                  onKeyDown={(e) => {
                    if (
                      canGroupPins &&
                      (e.key === 'Enter' || e.key === ' ')
                    ) {
                      e.preventDefault();
                      togglePinnedCollapsed();
                    }
                  }}
                  style={{ cursor: canGroupPins ? 'pointer' : 'default' }}
                >
                  {canGroupPins ? (pinnedCollapsed ? '▸ ' : '▾ ') : ''}📌 Pinned (
                  {isSearchingSessions ? `${displayedSessions.length} of ${pinnedRows.length}` : pinnedRows.length})
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span
                    role="button"
                    tabIndex={0}
                    className="codev-pinned-unpin-all"
                    data-armed={confirmUnpinAll || undefined}
                    data-tip={
                      confirmUnpinAll
                        ? `Click again to unpin all ${pinnedRows.length} — you can undo it for a few seconds`
                        : 'Unpin every pinned session (asks first)'
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={confirmUnpinAll ? unpinAll : armUnpinAll}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (confirmUnpinAll) unpinAll();
                        else armUnpinAll();
                      }
                    }}
                    style={confirmUnpinAll ? UNPIN_ALL_CONFIRM_STYLE : PINNED_ONLY_CHIP_STYLE}
                  >
                    {confirmUnpinAll ? `unpin all ${pinnedRows.length}?` : 'unpin all'}
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    aria-pressed={pinnedOnlyActive}
                    data-tip={
                      pinnedOnlyActive
                        ? 'Show every session again'
                        : 'Show — and search — pinned sessions only'
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={togglePinnedOnly}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        togglePinnedOnly();
                      }
                    }}
                    style={
                      pinnedOnlyActive
                        ? PINNED_ONLY_CHIP_ACTIVE_STYLE
                        : PINNED_ONLY_CHIP_STYLE
                    }
                  >
                    only
                  </span>
                </span>
              </div>
            )}
            {displayedSessions.length === 0 && minorSessions.length === 0 && pinSections.length === 0 ? (
              <div style={{ color: THEME.text.secondary, textAlign: 'center', padding: '20px 0' }}>
                {sessionsEmptyMessage({
                  loaded: sessionsLoaded,
                  query: sessionSearchValue,
                  viewingList: listViewActive,
                  liveOnly: liveOnlyActive,
                  liveMeasured: !!liveReport,
                  pinnedOnly: pinnedOnlyActive,
                  fullText: !isFullTextSearch
                    ? null
                    : !fullText?.response || fullText.pending
                      ? { kind: 'pending' }
                      : fullText.response.ok === false
                        ? { kind: fullText.response.reason === 'unavailable' ? 'unavailable' : 'failed' }
                        : { kind: 'done' },
                })}
              </div>
            ) : (<>
              {displayedSessions.map((session, index) => (
                // A synthetic live row is keyed by pid: two processes can
                // share one sessionId (a resumed copy, a /branch parent and
                // child), and duplicate keys leave stale rows on screen.
                <Fragment key={sessionRowKey(session)}>
                {pinSections
                  .filter((sec) => sec.group !== null && sec.headerIndex === index)
                  .map(renderPinGroupHeader)}
                {pinSections.length > 0 && index === visiblePinnedRows.length && (
                  <div style={{ borderTop: `1px solid ${SURFACE.raised}`, margin: '4px 2px 3px' }} />
                )}
                {projectGroups
                  .filter((g) => g.headerIndex === index)
                  .map(renderProjectGroupHeader)}
                {minorsExpanded &&
                  minorSessions.length > 0 &&
                  index === minorFoldHeaderIndex && (
                  <div
                    role="button"
                    tabIndex={0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { setMinorsExpanded(false); setSelectedSessionIndex(0); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setMinorsExpanded(false);
                        setSelectedSessionIndex(0);
                      }
                    }}
                    style={MINOR_FOLD_HEADER_STYLE}
                  >
                    ▾ {minorSessions.length} minor sessions {minorFoldSuffix}
                  </div>
                )}
                <div
                  data-session-index={index}
                  onContextMenu={(e) => identityUi.openMenu(e, identityTargetOf(session, customTitles, expiredSessions, liveBySession))}
                  onClick={(e) => {
                    // ⌘-click: a Claude Desktop row resumes in the terminal (#167).
                    if (e.metaKey) openSessionRowModified(session, 'click');
                    else openSessionRowByClick(session);
                  }}
                  style={{
                    display: 'flex',
                    padding: '6px 10px',
                    margin: '1px 0',
                    borderRadius: RADIUS.chip,
                    backgroundColor: index === selectedSessionIndex ? SURFACE.rowSelected : 'transparent',
                    borderLeft: index === selectedSessionIndex ? `3px solid ${THEME.primary}` : '3px solid transparent',
                    cursor: 'pointer',
                    transition: 'background-color 0.15s',
                  }}
                  // Enter and move both select, but only for a pointer that
                  // moved (src/hover-selection.ts): a row that slid under a
                  // still pointer, after ↑↓ opened another row, does not.
                  onMouseEnter={(e) => hoverSelectRow(e, index)}
                  onMouseMove={(e) => hoverSelectRow(e, index)}
                >
                  {/* Fixed-width dot container for alignment. Its tooltip,
                      only for the Term tab's session while its program
                      reports over OSC 7501: the state and the program's own
                      line (the turn summary, the question it waits on). */}
                  <div
                    // The dot centres on the title line (20px), whatever the
                    // row's height below it.
                    style={{ width: '14px', flexShrink: 0, height: '20px', display: 'flex', alignItems: 'center' }}
                    data-tip={(session.isActive && programStatusTip(statusEntries[session.sessionId])) || undefined}
                  >
                    {session.isActive && (() => {
                      const status = sessionStatuses[session.sessionId];
                      // Its terminal is closed (#94): grey and still, whatever
                      // the hook last said — nothing can type into it.
                      if ((session.__live || liveBySession[session.sessionId])?.terminalGone) {
                        return <span
                          data-tip="Running, but its terminal is closed — right-click to stop the process"
                          style={{
                            width: '6px', height: '6px', borderRadius: '50%',
                            backgroundColor: LINE.strong, display: 'inline-block',
                          }}
                        />;
                      }
                      const color = status === 'working' ? STATE.working.text
                        : status === 'idle' ? STATE.live.text
                        : status === 'needs-attention' ? STATE.attention.text
                        : TEXT.hint; // no status data yet
                      const animation = status === 'working' ? 'statusPulse 2.5s ease-in-out infinite'
                        : status === 'needs-attention' ? 'statusBlink 1s ease-in-out infinite'
                        : 'none';
                      // Waiting and working are the two states that change by
                      // themselves: a larger dot, found by size as well as hue.
                      // Working is 8px too: it is the other state that moves.
                      const size = status === 'needs-attention' || status === 'working' ? '8px' : '6px';
                      return <span style={{
                        width: size, height: size, borderRadius: '50%',
                        backgroundColor: color, display: 'inline-block',
                        animation,
                      }} />;
                    })()}
                  </div>
                  {/* Content area */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {/* Line 1: project name + custom title + metadata */}
                    <div style={{ display: 'flex', alignItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {sessionMarks.pins[session.sessionId] && (
                          <span style={{ color: STATE.pin.fill, fontSize: FONT.md, marginRight: '3px' }}>★</span>
                        )}
                        {hiddenSet.has(session.sessionId) && (
                          <span data-tip="Hidden session" style={{ color: STATE.danger.text, fontSize: FONT.sm, marginRight: '3px' }}>⊘</span>
                        )}
                        {!(customTitles[session.sessionId] || session.__listMember?.title) && (
                          <span style={{ fontWeight: '500', fontSize: FONT.lg, color: TEXT.primary }}>
                            <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={session.projectName}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                          </span>
                        )}
                        {/* Title and branch fall back to what a saved list
                            captured, so a member whose transcript is gone
                            still reads as the session it was. */}
                        {(customTitles[session.sessionId] || session.__listMember?.title) && (
                          <span
                            data-tip={customTitles[session.sessionId] || session.__listMember?.title}
                            style={{
                              color: TEXT.primary,
                              fontSize: FONT.lg,
                              fontWeight: '500',
                            }}
                          >
                            <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={fitToRow(
                                customTitles[session.sessionId] || session.__listMember?.title || '',
                                60,
                              )}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                            {session.isActive &&
                              liveTitleDupes.has(
                                customTitles[session.sessionId] || session.__listMember?.title || '',
                              ) &&
                              (() => {
                                const live = session.__live || liveBySession[session.sessionId];
                                const tag = live?.tty
                                  ? live.tty
                                  : live?.pid || session.activePid
                                    ? `pid ${live?.pid ?? session.activePid}`
                                    : null;
                                return tag ? (
                                  <span
                                    data-tip="Two or more running sessions share this title; this is the one on this terminal"
                                    style={{ color: TEXT.hint, fontSize: FONT.xs, fontWeight: 'normal' }}
                                  >
                                    {' '}·{tag}
                                  </span>
                                ) : null;
                              })()}
                          </span>
                        )}
                        {/* With a title, the project follows it, quieter: the
                            title is what a user scans for. */}
                        {(customTitles[session.sessionId] || session.__listMember?.title) && (
                          <span style={{ fontSize: FONT.md, color: TEXT.secondary }}>
                            {'  '}
                            <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={session.projectName}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                          </span>
                        )}
                        {(branches[session.sessionId] || session.__listMember?.branch) && (
                          <span style={{ color: TEXT.hint, fontSize: FONT.sm, fontStyle: 'italic' }}>
                            {' '}[<Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={fitToRow(
                                branches[session.sessionId] || session.__listMember?.branch || '',
                                40,
                              )}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />]
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, marginLeft: '10px' }}>
                        {index === selectedSessionIndex && !session.__liveOrphan && (
                          <>
                            <span
                              data-tip={sessionMarks.pins[session.sessionId] ? 'Unpin (⌘D)' : 'Pin (⌘D)'}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={(e) => { e.stopPropagation(); togglePin(session); }}
                              style={{ cursor: 'pointer', fontSize: FONT.sm, color: sessionMarks.pins[session.sessionId] ? STATE.pin.fill : TEXT.hint }}
                            >
                              📌
                            </span>
                            <span
                              data-tip={hiddenSet.has(session.sessionId) ? 'Unhide' : session.__pinnedRow ? 'Unpin & hide into minor sessions (⇧⌘D)' : 'Hide into minor sessions (⇧⌘D)'}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={(e) => { e.stopPropagation(); toggleHide(session); }}
                              style={{ cursor: 'pointer', fontSize: FONT.sm, color: hiddenSet.has(session.sessionId) ? STATE.danger.text : HINT_TEXT_COLOR }}
                            >
                              ⊘
                            </span>
                          </>
                        )}
                        {session.isActive && (session.__live || liveBySession[session.sessionId])?.terminalGone && (
                          <span
                            data-tip={TERMINAL_GONE_HINT}
                            style={LIVE_WARN_STYLE}
                          >
                            terminal closed
                          </span>
                        )}
                        {backgroundPidOf(session) !== undefined && (() => {
                          const branchedFrom = (session.__live || liveBySession[session.sessionId])?.branchedFrom;
                          return (
                            <span
                              data-tip={
                                (branchedFrom ? `${branchedJobHint(branchedFrom)}\n` : '') +
                                'Runs in the background (claude --bg). With a terminal badge beside it, a claude attach viewer is open there and ↩ switches to it; BG alone: no viewer, ↩ copies the attach command · ⌘↩ attaches it in a new tab'
                              }
                              style={{ color: branchedFrom ? STATE.pin.text : '#9ab', fontSize: FONT.xs, border: `1px solid ${branchedFrom ? STATE.warn.text : '#567'}`, borderRadius: RADIUS.chip, padding: '1px 4px', textTransform: 'uppercase' }}
                            >
                              {branchedFrom ? 'bg ⑂' : 'bg'}
                            </span>
                          );
                        })()}
                        {isExpiredRow(session, expiredSessions) && (
                          <span
                            data-tip={EXPIRED_HINT}
                            style={{ color: TEXT.hint, fontSize: FONT.xs, border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.chip, padding: '0 4px' }}
                          >
                            expired
                          </span>
                        )}
                        {isExpiredRow(session, archivedSessions) && (
                          <span
                            data-tip={ARCHIVED_HINT}
                            style={{ color: STATE.live.text, fontSize: FONT.xs, border: `1px solid ${STATE.live.dim}`, borderRadius: RADIUS.chip, padding: '0 4px' }}
                          >
                            archived
                          </span>
                        )}
                        {/* Process facts, live scope only: memory · uptime · tty,
                            and a warning when the process is running but not
                            registered — the case that hides from every other view. */}
                        {(() => {
                          if (!liveOnlyActive) return null;
                          // A synthetic row carries its own process; a real
                          // row looks its process up by id. Own facts first,
                          // or two processes on one id would show one set.
                          const live = session.__live || liveBySession[session.sessionId];
                          if (!live) return null;
                          // Figures only behind the `stats` toggle; the
                          // warning below is not a figure and always shows.
                          // The tty is for the app (window switching, #142)
                          // and the tooltip — on the row it was width spent
                          // on something a person cannot act on.
                          return (
                            <>
                              {liveStats && (
                                <span
                                  style={LIVE_INFO_STYLE}
                                  data-tip={`pid ${live.pid}${live.tty ? ` on ${live.tty}` : ' (no terminal)'} · resident memory · time since the process started`}
                                >
                                  {formatMb(live.rssKb)} · {formatUptime(live.uptimeSec)}
                                </span>
                              )}
                              {!live.registered && (
                                <span
                                  style={LIVE_WARN_STYLE}
                                  data-tip="Running, but not registered in ~/.claude/sessions — invisible to the usual active-session detection"
                                >
                                  ⚠ unregistered
                                </span>
                              )}
                              {session.__liveExtra && (
                                <span
                                  style={LIVE_WARN_STYLE}
                                  data-tip={`A second process is running this same session (pid ${live.pid}) — a resumed copy, or a /branch parent and child`}
                                >
                                  ⚠ 2nd process
                                </span>
                              )}
                            </>
                          );
                        })()}
                        {/* The id is searchable but never otherwise on screen,
                            so a hit on it gets its own marker (the same rule
                            as the `match #N` line — show what the row matched
                            on when the match is not already visible). */}
                        {isSearchingSessions &&
                          !session.__liveOrphan &&
                          parsedSearch.words.some((w) => matchesSessionId(session.sessionId, w)) && (
                            <span
                              style={{
                                fontSize: FONT.xs,
                                // Amber like the other match markers, but the
                                // 3px corner of the badges it sits among on
                                // this line (PR, account, terminal) rather
                                // than the snippet lines' pill.
                                color: SNIPPET_MARKER_STYLE.color,
                                border: SNIPPET_MARKER_STYLE.border,
                                borderRadius: RADIUS.chip,
                                padding: '1px 5px',
                                fontFamily: 'Menlo, monospace',
                              }}
                              data-tip={session.sessionId}
                            >
                              id {session.sessionId.slice(0, 8)}
                            </span>
                          )}
                        {prLinks[session.sessionId] && (() => {
                          const prInfo = prLinks[session.sessionId];
                          const searchWords = searchHighlightWords;
                          // Highlight badge when search matches PR URL (not just badge text)
                          // or names this PR by number in any spelling.
                          const urlMatch =
                            (searchWords.length > 0 &&
                              searchWords.some((w: string) =>
                                prInfo.prUrl.toLowerCase().includes(w.toLowerCase()))) ||
                            parsedSearch.prRefs.some((r) => r.number === prInfo.prNumber);
                          return (
                            <span
                              style={{
                                fontSize: FONT.xs,
                                color: urlMatch ? '#b0e0f0' : '#7ec8e3',
                                border: `1px solid ${urlMatch ? '#7ec8e3' : '#4a8a9e'}`,
                                borderRadius: RADIUS.chip,
                                padding: '1px 5px',
                                cursor: 'pointer',
                                backgroundColor: urlMatch ? 'rgba(126, 200, 227, 0.2)' : 'transparent',
                              }}
                              data-tip={prInfo.prUrl}
                              onClick={(e) => {
                                e.stopPropagation();
                                window.electronAPI.openExternal(prInfo.prUrl);
                              }}
                            >
                              <Highlighter
                                searchWords={searchWords}
                                autoEscape
                                textToHighlight={`PR #${prInfo.prNumber}`}
                                highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                              />
                            </span>
                          );
                        })()}
                        {session.accountLabel && !session.accountIsAnchor && (
                          <span
                            style={{
                              fontSize: FONT.xs,
                              color: STATE.lineage.text,
                              border: `1px solid ${STATE.lineage.line}`,
                              borderRadius: RADIUS.chip,
                              padding: '1px 4px',
                              textTransform: 'uppercase',
                            }}
                            data-tip={`Claude account: ${session.accountLabel}`}
                          >
                            {session.accountLabel}
                          </span>
                        )}
                        {(() => {
                          // A Claude Desktop session always opens in Desktop, so
                          // its badge names where a click goes, running or not —
                          // styled apart from the terminal badges, which only
                          // report where a running session was found.
                          if (session.entrypoint === 'claude-desktop') {
                            return (
                              <span
                                style={{
                                  fontSize: FONT.xs,
                                  color: '#e8a283',
                                  border: `1px solid ${STATE.danger.line}`,
                                  borderRadius: RADIUS.chip,
                                  padding: '1px 4px',
                                  textTransform: 'uppercase',
                                }}
                                data-tip={
                                  session.isActive
                                    ? 'Claude Desktop session — opens in Claude Desktop (Desktop is running it, so it cannot be resumed in a terminal now)'
                                    : 'Claude Desktop session — opens in Claude Desktop · ⌘↩ or ⌘-click resumes it in a terminal instead'
                                }
                              >
                                ✳{' '}
                                <Highlighter
                                  searchWords={searchHighlightWords}
                                  autoEscape
                                  textToHighlight="desktop"
                                  highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                                />
                              </span>
                            );
                          }
                          // A background session: the terminal of its open
                          // `claude attach` viewer, always (BG alone = none open).
                          const viewerBadge =
                            backgroundPidOf(session) !== undefined
                              ? backgroundViewerBadge(session.__live || liveBySession[session.sessionId])
                              : null;
                          // Only show terminal/IDE badge for active sessions,
                          // and only when it tells this row from another.
                          const badge = viewerBadge ?? terminalBadgeOf(session, terminalApps[session.sessionId]);
                          return viewerBadge || showTerminalBadge(badge, terminalBadgesDiffer, searchWordsLower) ? (
                            <span style={{
                              fontSize: FONT.xs,
                              color: TEXT.secondary,
                              border: `1px solid ${LINE.strong}`,
                              borderRadius: RADIUS.chip,
                              padding: '1px 4px',
                              textTransform: 'uppercase',
                            }}>
                              <Highlighter
                                searchWords={searchHighlightWords}
                                autoEscape
                                textToHighlight={badge}
                                highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                              />
                            </span>
                          ) : null;
                        })()}
                        <span
                          data-tip={`${session.messageCount ?? '…'} messages · last active ${formatRelativeTime(session.lastTimestamp)}`}
                          style={{ color: THEME.text.secondary, fontSize: FONT.sm, minWidth: '56px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                        >
                          {formatRelativeTime(session.lastTimestamp)}
                        </span>
                      </div>
                    </div>
                    {/* Line 2: first/last user prompt, per Settings → Session
                        Preview. Rendered only when a prompt will be in it, so
                        "None" (or a missing prompt) leaves no empty line. */}
                    {(() => {
                      const promptLines = userPromptLines(
                        sessionPreview.userPrompt,
                        session.firstUserMessage,
                        session.lastUserMessage,
                      );
                      if (!previewOpenFor(session, index)) return null;
                      // A first prompt that is a slash command (`/effort`,
                      // `/rename …`) or repeats the title says nothing new.
                      const rowTitle = (customTitles[session.sessionId] || session.__listMember?.title || '').trim();
                      // While searching, it stays when it holds a query word.
                      const firstHoldsWord = isSearchingSessions && searchHighlightWords.some((w: string) =>
                        (session.firstUserMessage || '').toLowerCase().includes(w.toLowerCase()),
                      );
                      if (promptLines.first && !firstHoldsWord && isQuietPrompt(session.firstUserMessage, rowTitle)) {
                        promptLines.first = false;
                      }
                      if (!promptLines.first && !promptLines.last) return null;
                      const both = sessionPreview.userPrompt === 'both' && promptLines.first;
                      return (
                      <div style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', marginTop: '2px' }}>
                        {promptLines.first && (
                          <span style={{ color: TEXT.raisedHint, fontSize: FONT.md }}>
                            <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={fitToRow(
                                session.firstUserMessage || '',
                                both ? 50 : 80,
                              )}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                          </span>
                        )}
                        {promptLines.last && !both && (
                          <span style={{ color: STATE.warn.text, fontSize: FONT.md }}>
                            <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={fitToRow(
                                session.lastUserMessage || '',
                                80,
                              )}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                          </span>
                        )}
                        {promptLines.last && both && (
                          <span style={{ color: STATE.warn.text, fontSize: FONT.md }}>
                            {'  →  '}
                            <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={fitToRow(
                                session.lastUserMessage || '',
                                40,
                              )}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                          </span>
                        )}
                      </div>
                      );
                    })()}
                    {/* Full-text (`text:` / `link:`) hit: the best snippet, up to
                        three on the selected row; a click opens the conversation
                        at that message (search-result-card.tsx). */}
                    {isFullTextSearch && fullTextMatches[session.sessionId] && (
                      <FullTextMatchLines
                        match={fullTextMatches[session.sessionId]}
                        // The keyboard-selected row, not the hovered one: a
                        // hover never opens a row (the list must not reflow
                        // under the pointer), as for the plain-search lines.
                        selected={index === expandedIndex}
                        searchedLink={parsedSearch.link[0]}
                        onJump={
                          jumpableMatches &&
                          ((jumpTo) => {
                            const t = identityTargetOf(session, customTitles, expiredSessions, liveBySession);
                            if (t) identityUi.runAction('conversation', { ...t, jumpTo });
                          })
                        }
                        lineStyle={SNIPPET_LINE_STYLE}
                        markerStyle={SNIPPET_MARKER_STYLE}
                        highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                      />
                    )}
                    {/* Matched-prompt snippet (main-side deep search) — shown when the
                        match isn't already visible in the first/last lines above */}
                    {(() => {
                      if (!isSearchingSessions) return null;
                      // No main-side entry is not "nothing to explain": a row
                      // can match on this side alone (the last reply, or a
                      // session the prompt index does not hold), and a field
                      // Settings → Session Preview hides still has to be named.
                      const m = searchSnippets[session.sessionId] as SearchHit | undefined;
                      const words = searchHighlightWords;
                      const hasWord = (text: string) => {
                        const lower = text.toLowerCase();
                        return words.some((w) => lower.includes(w.toLowerCase()));
                      };
                      const id = session.sessionId;
                      // What the row renders, not what the setting asks for. A
                      // compact row that is not open renders no prompt or reply
                      // line, so a match there is named on a line of its own.
                      const previewOpen = previewOpenFor(session, index);
                      const onRow = previewOpen
                        ? userPromptLines(
                            sessionPreview.userPrompt,
                            session.firstUserMessage,
                            session.lastUserMessage,
                          )
                        : { first: false, last: false };
                      let hitLineShown = false;
                      const hits = m?.hits ?? [];
                      const k = Math.min(hitIndex[id] ?? 0, Math.max(0, hits.length - 1));
                      const hit = hits[k];
                      const lineStyle = { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', marginTop: '1px' } as const;
                      const stop = (e: React.SyntheticEvent) => e.stopPropagation();
                      // The small controls inside a row: a click must not open
                      // the session, and must not pull focus off the search
                      // box; Enter / Space activate them from the keyboard.
                      const keepFocus = (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
                      const onKeyActivate = (fn: () => void) => (e: React.KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          fn();
                        }
                      };
                      const lines: React.ReactNode[] = [];
                      // Issue #146: the matched prompt, with the other hits one
                      // click away and the prompts around it unfoldable. The
                      // line is still suppressed when the only hit is already
                      // on screen (first/last prompt) — vertical space rule.
                      if (m && hit && hasWord(hit.snippet)) {
                        // Against the prompt index, not messageCount: that
                        // counts every history line, prompts or not.
                        const lastIndex = m.promptCount - 1;
                        // With the prompt line off (None) nothing is on the
                        // row, so every hit gets its own line.
                        const dupFirst = hit.promptIndex === 0 && onRow.first;
                        const dupLast = hit.promptIndex === lastIndex && onRow.last;
                        const expanded = expandedHits.has(id);
                        const hasContext = !!(hit.before || hit.after);
                        // Stepping through the other hits happens in the
                        // conversation (its Find), not on the row (UX proposal A).
                        const hitJump = promptJump(hit.at, words);
                        const toggleContext = () =>
                          setExpandedHits((prev) => {
                            const next = new Set(prev);
                            if (next.has(id)) next.delete(id);
                            else next.add(id);
                            return next;
                          });
                        if (dupFirst || dupLast) hitLineShown = true;
                        if (!(dupFirst || dupLast) || hits.length > 1 || expanded) {
                          hitLineShown = true;
                          lines.push(
                            <div
                              key="hit"
                              data-search-match-line
                              style={{ ...lineStyle, cursor: hitJump ? 'pointer' : undefined }}
                              onMouseDown={hitJump ? keepFocus : undefined}
                              onClick={
                                hitJump
                                  ? (e) => {
                                      stop(e);
                                      const t = identityTargetOf(session, customTitles, expiredSessions, liveBySession);
                                      if (t) identityUi.runAction('conversation', { ...t, jumpTo: hitJump });
                                    }
                                  : undefined
                              }
                            >
                              <span style={SNIPPET_LINE_STYLE}>
                                <span
                                  style={SNIPPET_MARKER_STYLE}
                                  data-tip={
                                    `Prompt #${hit.promptIndex + 1}` +
                                    (hits.length > 1 ? ` · ${hits.length} of your prompts match` : '') +
                                    (hitJump
                                      ? ' · click: open the conversation at this prompt; ⌘O: at the latest matching prompt, or at the end when the title matched; Enter in its Find steps to the next'
                                      : '')
                                  }
                                >
                                  {plainMatchLabel('prompt')} #{hit.promptIndex + 1}
                                  {hits.length > 1 ? ` · ${hits.length}` : ''}
                                </span>
                                {hasContext && (
                                  <span
                                    role="button"
                                    tabIndex={0}
                                    aria-expanded={expanded}
                                    aria-label={expanded ? 'Hide the prompts around this hit' : 'Show the prompts before and after this hit'}
                                    data-tip={expanded ? 'Hide the prompts around this hit' : 'Show the prompts before and after this hit'}
                                    style={{ color: HINT_TEXT_COLOR, fontSize: FONT.xs, cursor: 'pointer', padding: '0 3px' }}
                                    onMouseDown={keepFocus}
                                    onClick={(e) => {
                                      stop(e);
                                      toggleContext();
                                    }}
                                    onKeyDown={onKeyActivate(toggleContext)}
                                  >
                                    {expanded ? '▾ hide' : '▸ context'}
                                  </span>
                                )}{' '}
                                <Highlighter
                                  searchWords={words}
                                  autoEscape
                                  textToHighlight={fitToRow(hit.snippet, 120)}
                                  highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                                />
                              </span>
                            </div>,
                          );
                          if (expanded && hit.before) {
                            lines.push(
                              <div key="before" style={lineStyle}>
                                <span style={{ ...SNIPPET_LINE_STYLE, color: HINT_TEXT_COLOR }}>
                                  {'  ↑ '}
                                  <Highlighter searchWords={words} autoEscape textToHighlight={fitToRow(hit.before, 110)} highlightStyle={SEARCH_HIGHLIGHT_STYLE} />
                                </span>
                              </div>,
                            );
                          }
                          if (expanded && hit.after) {
                            lines.push(
                              <div key="after" style={lineStyle}>
                                <span style={{ ...SNIPPET_LINE_STYLE, color: HINT_TEXT_COLOR }}>
                                  {'  ↓ '}
                                  <Highlighter searchWords={words} autoEscape textToHighlight={fitToRow(hit.after, 110)} highlightStyle={SEARCH_HIGHLIGHT_STYLE} />
                                </span>
                              </div>,
                            );
                          }
                        }
                      }
                      // Issue #141: name the field that matched when that field is
                      // not on the row — the path, the assistant's mined
                      // references, a recap the row is not showing, a reply hidden
                      // behind a recap or switched off in Settings → Session
                      // Preview. Fields that render (title, branch, project
                      // name, badge, first/last prompt) already carry the highlight.
                      const hasRecapLine = !!session.__listMember?.recap;
                      const explain: [string, string][] = [];
                      // A prompt that matched but is on no line: the prompt
                      // index gave no hit for this row (a session it does not
                      // hold), and the row is not showing that prompt.
                      if (!hitLineShown) {
                        // Per query word: a visible prompt matching one
                        // word does not explain another found only off the row.
                        const offRow = offRowPromptMatch(
                          words,
                          [
                            onRow.first ? session.firstUserMessage : undefined,
                            onRow.last ? session.lastUserMessage : undefined,
                          ],
                          [session.firstUserMessage, session.lastUserMessage],
                        );
                        if (offRow) explain.push(['prompt', offRow]);
                      }
                      for (const r of m?.reasons ?? []) {
                        if (r === 'path') explain.push(['path', session.project || '']);
                        else if (r === 'assistant')
                          explain.push([
                            'assistant',
                            parsedSearch.prRefs.length > 0
                              ? parsedSearch.prRefs.map((p) => (p.repo ? `${p.repo}#${p.number}` : `#${p.number}`)).join(' ')
                              : parsedSearch.words.join(' '),
                          ]);
                        else if (r === 'recap' && !hasRecapLine) explain.push(['recap', recaps[id]?.text || '']);
                      }
                      // The reply is matched on this side only — the main-side
                      // search has no reply text, so it never reports it.
                      // The filter searches both the current reply and a
                      // list member's captured one, so either can be the match.
                      if (hasRecapLine || !sessionPreview.assistantReply || !previewOpen) {
                        const replyText = matchingReply(words, [
                          assistantResponses[id],
                          session.__listMember?.lastAssistantMessage,
                        ]);
                        if (replyText) explain.push(['reply', replyText]);
                      }
                      for (const [field, text] of explain) {
                        if (!text) continue;
                        lines.push(
                          <div key={`why-${field}`} style={lineStyle}>
                            <span style={SNIPPET_LINE_STYLE}>
                              <span style={SNIPPET_MARKER_STYLE}>
                                {/* One name per idea (review P10): a text:
                                    search already says "claude said" /
                                    "you said" for the same thing. */}
                                {plainMatchLabel(field)}
                              </span>{' '}
                              <Highlighter searchWords={words} autoEscape textToHighlight={fitToRow(text, 110)} highlightStyle={SEARCH_HIGHLIGHT_STYLE} />
                            </span>
                          </div>,
                        );
                      }
                      // Review P7: a hit could take four lines per row, so
                      // three rows filled the window. Compact rows show the
                      // first and a `+N`; the keyboard-selected row shows all
                      // (a hover does not, so nothing reflows under the
                      // pointer — what stopped P7 in the review).
                      if (rowDensity === 'compact' && index !== expandedIndex && lines.length > 1) {
                        return (
                          <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                            <div style={{ flex: 1, minWidth: 0 }}>{lines[0]}</div>
                            <span
                              data-tip={`${lines.length - 1} more match line${lines.length > 2 ? 's' : ''} — select the row with ↑↓ to see ${lines.length > 2 ? 'them' : 'it'}`}
                              style={{ ...chipStyle('pin'), flexShrink: 0 }}
                            >
                              +{lines.length - 1}
                            </span>
                          </div>
                        );
                      }
                      return lines.length > 0 ? <>{lines}</> : null;
                    })()}
                    {/* Line 3: on a saved-list member, the recap captured
                        with it — Claude Code's own "where we are, what's
                        next" line, which is what a snapshot is for. Otherwise
                        the last assistant response, unless Settings → Session
                        Preview turns it off (the recap is the list's own
                        content and stays). One line either way. Ahead of
                        both: while the Term tab's program is blocked and
                        says on what (OSC 7501 — a question, a permission),
                        that line, since it is the one waiting on you. */}
                    {(() => {
                      const blocked = session.isActive ? blockedLineOf(statusEntries[session.sessionId]) : null;
                      if (blocked) {
                        return (
                          <div style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', marginTop: '1px' }}>
                            <span style={{ color: STATE.danger.text, fontSize: FONT.sm }} data-tip={programStatusTip(statusEntries[session.sessionId]) || undefined}>
                              ⏸ {fitToRow(blocked, 110)}
                            </span>
                          </div>
                        );
                      }
                      const captured = session.__listMember;
                      const recap = captured?.recap;
                      if (recap) {
                        // A recap never repeats back-to-back, so it can predate
                        // the session's last turn by a lot; say so when it does,
                        // because its last sentence is usually "next: …".
                        const writtenAt = recap.at ? new Date(recap.at).getTime() : 0;
                        const lagMs = writtenAt ? (captured.lastTimestamp || 0) - writtenAt : 0;
                        const stale = lagMs > 30 * 60 * 1000;
                        return (
                          <div style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', marginTop: '1px' }}>
                            <span style={{ color: STATE.list.text, fontSize: FONT.sm }}>
                              <span
                                style={RECAP_MARKER_STYLE}
                                data-tip={
                                  writtenAt
                                    ? `Recap written ${formatRelativeTime(writtenAt)}${stale ? ` — ${formatUptime(lagMs / 1000)} before the session's last activity, so its "next step" may be done` : ''}`
                                    : 'Recap (time unknown)'
                                }
                              >
                                recap{stale ? ' ⏱' : ''}
                              </span>{' '}
                              <Highlighter
                                searchWords={searchHighlightWords}
                                autoEscape
                                textToHighlight={fitToRow(recap.text, 110)}
                                highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                              />
                            </span>
                          </div>
                        );
                      }
                      if (!sessionPreview.assistantReply) return null;
                      if (!previewOpenFor(session, index)) return null;
                      const reply = assistantResponses[session.sessionId] || captured?.lastAssistantMessage;
                      if (!reply) return null;
                      return (
                        <div style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', marginTop: '1px' }}>
                          <span style={{ color: STATE.list.text, fontSize: FONT.sm }}>
                            ◀ <Highlighter
                              searchWords={searchHighlightWords}
                              autoEscape
                              textToHighlight={fitToRow(reply, 80)}
                              highlightStyle={SEARCH_HIGHLIGHT_STYLE}
                            />
                          </span>
                        </div>
                      );
                    })()}
                  </div>
                </div>
                {identityUi.inlineFor(identityTargetOf(session, customTitles, expiredSessions, liveBySession))}
                {quickReply && quickReply.rowKey === sessionRowKey(session) && (quickReplyShownRef.current = true) && (
                  <QuickReply
                    target={{ ...quickReply, title: quickReply.fallbackTitle }}
                    onClose={() => {
                      setQuickReply(null);
                      forceFocusOnInput();
                    }}
                  />
                )}
                </Fragment>
              ))}
              {/* A folded group last in the zone, with no row after it. */}
              {pinSections
                .filter((sec) => sec.group !== null && sec.headerIndex >= displayedSessions.length)
                .map(renderPinGroupHeader)}
              {/* Folded projects with no row after them. */}
              {projectGroups
                .filter((g) => g.headerIndex >= displayedSessions.length)
                .map(renderProjectGroupHeader)}
              {!isSearchingSessions && !minorsExpanded && minorSessions.length > 0 && (
                <div
                  role="button"
                  tabIndex={0}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setMinorsExpanded(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setMinorsExpanded(true);
                    }
                  }}
                  style={{ padding: '6px 10px 8px 24px', color: HINT_TEXT_COLOR, fontSize: FONT.md, cursor: 'pointer' }}
                >
                  ▸ {minorSessions.length} minor sessions {minorFoldSuffix}
                </div>
              )}
            </>)}
          </div>
          {/* Always-visible fold bar (outside the scroll area) while minors
              are expanded — collapsing never depends on scroll position. */}
          {!isSearchingSessions && minorsExpanded && minorSessions.length > 0 && (
            <div
              role="button"
              tabIndex={0}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setMinorsExpanded(false); setSelectedSessionIndex(0); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setMinorsExpanded(false);
                  setSelectedSessionIndex(0);
                }
              }}
              style={MINOR_FOLD_BAR_STYLE}
            >
              ▾ {minorSessions.length} minor sessions shown — click to fold
            </div>
          )}
        </div>
      ) : (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <Select
        filterOption={filterOptions}
        ref={ref}
        noOptionsMessage={() => {
          if (pathArray.length > 0) {
            return 'No project matches — try fewer letters';
          }
          return '📂 No projects yet — choose a Working Dir or an IDE in Settings → General';
        }}
        menuIsOpen={true}
        autoFocus={true}
        maxMenuHeight={500}
        inputValue={inputValue}
        value={selectedOptions}
        openMenuOnFocus={true}
        placeholder="Search projects..."
        classNamePrefix="codev-select"
        onKeyDown={(evt) => {
          if (evt.key === 'Tab') {
            evt.preventDefault();
            evt.stopPropagation();
            modeRef.current = 'sessions';
            setMode('sessions');
            fetchClaudeSessions();
            return;
          }
          // here first, then handleKeyDown
          if (evt.key == 'Escape') {
            // this will prevent "handleKeyDown"
            evt.stopPropagation();
            // it will prevent esc to empty input but still pass to handleKeyDown
            evt.preventDefault();

            if (inputValue) {
              setInputValue('');
            } else {
              // hide this app
              hideApp();
            }
          }
          // Cmd+Enter or Shift+Enter: launch new Claude session
          // Set flag so onChange knows to launch instead of opening IDE
          // Clear on every keypress to prevent stale ref if onChange didn't fire
          launchClaudeRef.current = null;
          if (evt.key === 'Enter' && (evt.metaKey || evt.shiftKey)) {
            // ⌥⌘+Enter: choose the account first (multi-account, 2c-lite)
            launchClaudeRef.current =
              evt.metaKey && evt.altKey
                ? 'external-pick'
                : evt.shiftKey
                  ? 'codev'
                  : 'external';
          }
        }}
        onInputChange={(evt, meta) => {
          // Opening the palette unmounts this box; its blur must not wipe
          // the text that Esc in the palette comes back to.
          if (paletteOpenRef.current) return;
          if (meta?.action === 'input-change') {
            const change = interpretSearchBox(inputValue, evt);
            if (change.kind === 'command') {
              openPalette(change.query);
              return;
            }
            setInputValue(change.value);
            return;
          }
          setInputValue(evt);
        }}
        onChange={(evt: any) => {
          const launchMode = launchClaudeRef.current;
          launchClaudeRef.current = null;
          if (launchMode === 'codev') {
            window.electronAPI.launchNewClaudeSessionInCodev(evt.value);
          } else if (launchMode === 'external-pick') {
            openAccountPickerForLaunch(evt.value);
          } else if (launchMode === 'external') {
            window.electronAPI.launchNewClaudeSession(evt.value);
          } else {
            invokeVSCode(evt.value, optionPress.current);
          }
          /** in this case, when invokeVSCode triggers this ui to be hided,
           * there will no keyup event triggered to reset optionPress.current,
           * so we reset here */
          optionPress.current = false;
        }}
        // Custom components
        components={{
          // Hide react-select's default vertical separator ("|" that looks
          // like a stray cursor before the hint text).
          IndicatorSeparator: () => null,
          DropdownIndicator: () => (
            <div
              // A JSX attribute string does not read \u escapes: this tip used
              // to show a literal "\u2325\u2318". A JS string in braces does.
              data-tip={isMultiAccountUI ? '\u2325\u2318\u21a9 chooses the account first' : 'Start a new Claude session in this project'}
              // Inside the #2d2d2d search field: the raised-surface hint grey.
              style={{ fontSize: FONT.sm, color: RAISED_HINT_TEXT_COLOR, paddingRight: '8px', whiteSpace: 'nowrap' }}
            >
              {isMultiAccountUI ? '\u2318\u21a9 new Claude \u00b7 \u2325\u2318\u21a9 pick account' : '\u2318\u21a9 new Claude'}
            </div>
          ),
          Option: (props) => OptionUI(props, onDeleteClick, (path: string) => {
            window.electronAPI.launchNewClaudeSession(path);
          }),
        }}
        formatOptionLabel={(
          { value, label, everOpened }: { value: string; label: string; everOpened: boolean },
          { inputValue: searchInput }: { inputValue: string },
        ) => {
          const home = getHomeDir();
          const homePrefix = home ? home + '/' : '';
          // Normalize search words: replace home dir prefix with ~/, strip trailing /
          const searchWords = (searchInput ?? '')
            .split(' ')
            .filter((sub: string) => sub)
            .map((w: string) => home && w === home ? '~' : homePrefix && w.startsWith(homePrefix) ? '~/' + w.slice(homePrefix.length) : w)
            .map((w: string) => w.endsWith('/') ? w.slice(0, -1) : w)
            .filter((w: string) => w);
          // Split path tokens into individual segments for highlighting both name and path columns.
          // E.g. "~/git/fred-ff-test-token" → ['~', 'git', 'fred-ff-test-token', '~/git/fred-ff-test-token']
          // Both Highlighters get all segments, so each column highlights whatever matches.
          const allSegments = searchWords.flatMap((w: string) =>
            w.includes('/') ? [...w.split('/').filter(Boolean), w] : [w]
          );
          // Deduplicate
          const highlightWords = [...new Set(allSegments)];
          const pathPart = shortenPath(label?.slice(0, label.lastIndexOf('/')));
          let name = label?.slice(label.lastIndexOf('/') + 1);
          name = name?.replace(/\.code-workspace/, ' (Workspace)');
          const branch = projectBranches[value];
          const folderName = value?.split('/').pop() || '';
          const isActiveInIDE = activeIDEFolders.has(folderName);
          const liveCount = projectLiveCounts[value] ?? 0;

          const nameStyle: any = {
            fontSize: FONT.lg,
            paddingRight: '6px',
            flexShrink: 0,
            // A folder never opened in the IDE is the quieter grey, not
            // green: green means "running" everywhere else in the app.
            color: everOpened ? THEME.text.primary : TEXT.secondary,
            fontWeight: everOpened ? '500' : 'normal',
          };

          return (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                padding: '2px 0',
                width: '100%',
                height: '30px',
              }}
            >
              <div style={{ width: '14px', marginRight: '4px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {isActiveInIDE && (
                  <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: STATE.lineage.text, display: 'inline-block' }} />
                )}
              </div>
              <div style={nameStyle}>
                <Highlighter
                  searchWords={highlightWords}
                  autoEscape
                  textToHighlight={name}
                  highlightStyle={{
                    backgroundColor: 'rgba(0, 188, 212, 0.2)',
                    color: TEXT.bright,
                    padding: '0 2px',
                    borderRadius: RADIUS.mark,
                  }}
                />
              </div>
              {liveCount > 0 && (
                <span
                  data-tip={`${liveCount} Claude Code session${liveCount > 1 ? 's' : ''} running in this folder${liveReport ? ` · as of ${formatRelativeTime(liveReport.measuredAt)}, when the Sessions tab last loaded` : ''}`}
                  style={{ color: STATE.live.text, fontSize: FONT.sm, flexShrink: 0, paddingRight: '8px' }}
                >
                  ● {liveCount}
                </span>
              )}
              {branch && (
                <span style={{ color: TEXT.hint, fontSize: FONT.heading, fontStyle: 'italic', flexShrink: 0, paddingRight: '10px' }}>
                  [<Highlighter
                    searchWords={searchWords}
                    autoEscape
                    textToHighlight={branch}
                    highlightStyle={{
                      backgroundColor: 'rgba(200, 200, 200, 0.15)',
                      color: TEXT.muted,
                      padding: '0 2px',
                      borderRadius: RADIUS.mark,
                    }}
                  />]
                </span>
              )}
              <div style={{
                fontSize: FONT.heading,
                color: THEME.text.secondary,
                flex: 1,
                textOverflow: 'ellipsis',
                overflow: 'hidden',
                whiteSpace: 'nowrap',
                textAlign: 'right',
              }}>
                <Highlighter
                  searchWords={highlightWords}
                  autoEscape
                  textToHighlight={pathPart}
                  highlightStyle={{
                    backgroundColor: 'rgba(0, 188, 212, 0.1)',
                    color: TEXT.body,
                    padding: '0 2px',
                    borderRadius: RADIUS.mark,
                  }}
                />
              </div>
            </div>
          );
        }}
        options={pathArray}
        styles={{
          control: (base) => ({
            ...base,
            backgroundColor: SURFACE.field,
            borderColor: LINE.default,
            borderRadius: RADIUS.control,
            boxShadow: 'none',
            '&:hover': {
              borderColor: THEME.primary,
            },
            padding: '4px',
            margin: '10px 15px',
          }),
          input: (base) => ({
            ...base,
            color: THEME.text.primary,
            fontSize: FONT.lg,
          }),
          // react-select's own grey is 3.5:1 on the field; same as Sessions.
          placeholder: (base) => ({
            ...base,
            color: TEXT.raisedHint,
          }),
          menu: (base) => ({
            ...base,
            backgroundColor: 'transparent',
            boxShadow: 'none',
            margin: '0',
          }),
          menuList: (base) => ({
            ...base,
            backgroundColor: 'transparent',
            padding: '0 6px',
            margin: '0 6px',
            // Grows with the window now that normal mode is resizable (#148);
            // the old fixed 480px left a scrollbar floating mid-window.
            maxHeight: 'calc(100vh - 120px)',
            overflowX: 'hidden',
            // The row width does not jump when the list grows a scrollbar.
            scrollbarGutter: 'stable',
          }),
          option: (base) => ({
            ...base,
            backgroundColor: 'transparent',
            cursor: 'pointer',
            padding: 0,
            margin: 0,
            height: '34px', // Increased height for better readability
          }),
          noOptionsMessage: (base) => ({
            ...base,
            color: THEME.text.secondary,
            textAlign: 'center',
            padding: '20px 0',
          }),
        }}
      />
      {launchPicker && (
        <div
          data-settings-panel
          onClick={() => setLaunchPicker(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.45)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pick the account"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                setLaunchPicker(null);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setLaunchPickerIndex((i) => (i + 1) % launchPicker.accounts.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setLaunchPickerIndex(
                  (i) => (i - 1 + launchPicker.accounts.length) % launchPicker.accounts.length,
                );
              } else if (e.key === 'Enter') {
                e.preventDefault();
                pickLaunchAccount(launchPicker.accounts[launchPickerIndex]);
              }
            }}
            tabIndex={0}
            ref={(el) => el?.focus()}
            style={{
              marginTop: '120px',
              minWidth: '320px',
              background: SURFACE.panel,
              border: `1px solid ${LINE.default}`,
              borderRadius: RADIUS.window,
              padding: '8px',
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
              outline: 'none',
            }}
          >
            <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '2px 8px 6px' }}>
              New Claude in {launchPicker.path.split('/').pop()} as… (↑↓ · Enter · Esc)
            </div>
            {launchPicker.accounts.map((a, i) => (
              <div
                key={a.label}
                onClick={() => pickLaunchAccount(a)}
                onMouseEnter={() => setLaunchPickerIndex(i)}
                style={{
                  padding: '6px 8px',
                  borderRadius: RADIUS.control,
                  cursor: 'pointer',
                  backgroundColor: i === launchPickerIndex ? SURFACE.cursor : 'transparent',
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '12px',
                }}
              >
                <span style={{ color: TEXT.primary, fontSize: FONT.heading }}>
                  {a.label}
                  {a.isCurrentDefault && (
                    <span style={{ color: ACCENT.base, fontSize: FONT.xs, marginLeft: '6px' }}>
                      default
                    </span>
                  )}
                </span>
                <span style={{ color: TEXT.hint, fontSize: FONT.sm }}>
                  {a.loggedIn ? a.email || '' : 'not logged in'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>
      ))}
      {/* Session copy menu + details overlay (top level, like the dialog below). */}
      {identityUi.layer}
      {/* Save-list dialog. Top level, outside the mode branches: it is opened
          from the Sessions tab, and a modal nested inside the Projects branch
          never renders there (the first live test found exactly that). */}
      {saveListPrompt && (
        <div
          data-settings-panel
          onClick={closeSaveListPrompt}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.45)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={saveListPrompt.renameId ? 'Rename the list' : 'Save the list'}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                closeSaveListPrompt();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                saveList();
              }
            }}
            style={{
              marginTop: '120px',
              minWidth: '360px',
              background: SURFACE.panel,
              border: `1px solid ${LINE.default}`,
              borderRadius: RADIUS.window,
              padding: '10px',
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
            }}
          >
            <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '2px 4px 8px' }}>
              {saveListPrompt.renameId
                ? `Rename this list (${saveListPrompt.count} session${saveListPrompt.count === 1 ? '' : 's'}) — Enter · Esc`
                : `Save ${saveListPrompt.count} session${saveListPrompt.count === 1 ? '' : 's'} as a list (Enter · Esc)`}
            </div>
            <input
              autoFocus
              value={saveListPrompt.name}
              onChange={(e) => setSaveListPrompt({ ...saveListPrompt, name: e.target.value })}
              onFocus={(e) => e.target.select()}
              placeholder={
                saveListPrompt.renameId
                  ? sessionLists.find((l) => l.id === saveListPrompt.renameId)?.name
                  : nextListName(sessionLists.map((l) => l.name))
              }
              style={{
                width: '100%',
                boxSizing: 'border-box',
                backgroundColor: SURFACE.field,
                border: `1px solid ${LINE.default}`,
                borderRadius: RADIUS.control,
                padding: '8px 10px',
                color: THEME.text.primary,
                fontSize: FONT.heading,
                outline: 'none',
              }}
            />
          </div>
        </div>
      )}
      {/* Pin-group picker (⌘G, the row menu) and group rename (item 18).
          Top level for the same reason as the save-list dialog above. */}
      {groupPrompt && (() => {
        const options = groupPromptOptions(groupPrompt);
        const typedName = cleanGroupName(groupPrompt.name);
        const title =
          groupPrompt.mode === 'rename'
            ? `Rename the group “${groupPrompt.from}” — a name in use merges the two (Enter · Esc)`
            : groupPrompt.pinned
              ? 'Move to group — type a new name or pick one (↑↓ Enter · Esc)'
              : 'Pin to group — type a new name or pick one (↑↓ Enter · Esc)';
        // What Enter will do, said before it is pressed.
        const enterSays =
          groupPrompt.mode === 'rename'
            ? null
            : groupPrompt.active >= 0
              ? null
              : typedName
                ? pinGroupNames.some((g) => g.toLowerCase() === typedName.toLowerCase())
                  ? `Enter: move to “${typedName}”`
                  : `Enter: new group “${typedName}”`
                : groupPrompt.pinned
                  ? groupPrompt.current
                    ? 'Enter with no name: take it out of its group'
                    : null
                  : 'Enter with no name: pin without a group';
        return (
          <div
            data-settings-panel
            onClick={closeGroupPrompt}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0, 0, 0, 0.45)',
              zIndex: 1000,
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'center',
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={
                groupPrompt.mode === 'rename'
                  ? 'Rename the group'
                  : groupPrompt.pinned
                    ? 'Move to group'
                    : 'Pin to group'
              }
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') {
                  closeGroupPrompt();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  submitGroupPrompt();
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (options.length === 0) return;
                  const step = e.key === 'ArrowDown' ? 1 : -1;
                  // -1 is the typed name; the options follow it.
                  const next = Math.max(-1, Math.min(options.length - 1, groupPrompt.active + step));
                  setGroupPrompt({ ...groupPrompt, active: next });
                }
              }}
              style={{
                marginTop: '120px',
                minWidth: '360px',
                maxWidth: '460px',
                background: SURFACE.panel,
                border: `1px solid ${LINE.default}`,
                borderRadius: RADIUS.window,
                padding: '10px',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
              }}
            >
              <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '2px 4px 8px' }}>{title}</div>
              <input
                autoFocus
                value={groupPrompt.name}
                onChange={(e) => setGroupPrompt({ ...groupPrompt, name: e.target.value, active: -1 })}
                onFocus={(e) => e.target.select()}
                placeholder={
                  groupPrompt.mode === 'rename'
                    ? groupPrompt.from
                    : groupPrompt.current
                      ? `in “${groupPrompt.current}”`
                      : 'group name'
                }
                maxLength={120}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  backgroundColor: SURFACE.field,
                  border: `1px solid ${groupPrompt.active < 0 ? ACCENT.base : LINE.default}`,
                  borderRadius: RADIUS.control,
                  padding: '8px 10px',
                  color: THEME.text.primary,
                  fontSize: FONT.heading,
                  outline: 'none',
                }}
              />
              {enterSays && (
                <div style={{ fontSize: FONT.sm, color: TEXT.hint, padding: '6px 4px 0' }}>{enterSays}</div>
              )}
              {options.length > 0 && (
                <div role="listbox" style={{ marginTop: '6px', maxHeight: '220px', overflowY: 'auto', overflowX: 'hidden' }}>
                  {options.map((o, i) => (
                    <div
                      key={o.value === null ? 'none' : `group:${o.value}`}
                      role="option"
                      aria-selected={i === groupPrompt.active}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setGroupPrompt({ ...groupPrompt, active: i })}
                      onClick={() => submitGroupPrompt({ value: o.value })}
                      style={{
                        padding: '4px 8px',
                        borderRadius: RADIUS.control,
                        cursor: 'pointer',
                        fontSize: FONT.md,
                        color: o.value === null ? TEXT.raisedHint : STATE.pin.text,
                        backgroundColor: i === groupPrompt.active ? SURFACE.cursor : 'transparent',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {o.value === null ? '✕ No group' : `📁 ${o.label}`}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}

export default SwitcherApp;

// Initialize the app
document.addEventListener('DOMContentLoaded', () => {
  const root = ReactDOM.createRoot(document.getElementById('switcher-root'));
  root.render(
    <>
      <SwitcherApp />
      <TooltipLayer />
    </>,
  );

  console.log('SwitcherApp rendered');
});
