/**
 * The chips and the count to the right of the Sessions search box.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { ListViewSession } from '../session-list-view';
import type { AwayViewState } from '../away-view/use-away-view';
import type { WaitingViewState } from '../waiting-view/use-waiting-view';
import type { SessionList } from '../session-lists';
import { FONT, LINE, STATE, TEXT } from '../ui-tokens';
import { formatMb, formatRelativeTime } from './format';
import {
  LISTS_CHIP_ACTIVE_STYLE,
  LISTS_CHIP_STYLE,
  SCOPE_CHIP_ACTIVE_STYLE,
  SCOPE_CHIP_STYLE,
} from './styles';
import type { LiveReport } from './types';
import { SessionPanelButton } from '../session-panel/SessionPanel';
import type { SessionPanelState } from '../session-panel/use-session-panel';

/** What SessionScopeChips reads from one render of SwitcherApp. */
export interface SessionScopeChipsProps {
  searchHelpOpen: boolean;
  setSearchHelpOpen: Dispatch<SetStateAction<boolean>>;
  groupByProject: boolean;
  toggleGroupByProject: () => void;
  liveOnlyActive: boolean;
  /** The search looks past the live scope that Settings turned on. */
  searchesAll: boolean;
  liveReport: LiveReport | null;
  memorySummary: string;
  staleCount: number;
  toggleLiveOnly: () => void;
  liveCount: number;
  waitingCount: number;
  waitingView: WaitingViewState;
  /** "Since you were away" (src/away-view). */
  awayView: Pick<AwayViewState, 'showChip' | 'active' | 'toggle'>;
  /** The room (src/session-room): its chip is there when it was asked for in Settings, or while it is open. */
  room: { shown: boolean; active: boolean; toggle: () => void };
  sessionSearchValue: string;
  toggleWaitingScope: () => void;
  memoryWarning: { critical: boolean; label: string; detail: string } | null;
  liveStats: boolean;
  setLiveStats: Dispatch<SetStateAction<boolean>>;
  listsExpanded: boolean;
  sessionLists: SessionList[];
  setListsExpanded: Dispatch<SetStateAction<boolean>>;
  setConfirmDeleteListId: Dispatch<SetStateAction<string | null>>;
  listViewActive: boolean;
  viewingList: SessionList | null;
  listedCount: number;
  foldedCount: number;
  isSearchingSessions: boolean;
  displayedRssKb: number;
  pinnedOnlyActive: boolean;
  displayedSessions: ListViewSession[];
  sessions: ListViewSession[];
  /** Codex rows in the list; `sessions` has none of them. */
  codexListed: number;
  sessionPanel: Pick<
    SessionPanelState<ListViewSession>,
    'enabled' | 'visible' | 'tooNarrow' | 'toggle'
  >;
}

/** Siblings of the search box in one row, hence the fragment. */
export const SessionScopeChips = (props: SessionScopeChipsProps) => {
  const {
    searchHelpOpen,
    setSearchHelpOpen,
    groupByProject,
    toggleGroupByProject,
    liveOnlyActive,
    searchesAll,
    liveReport,
    memorySummary,
    staleCount,
    toggleLiveOnly,
    liveCount,
    waitingCount,
    waitingView,
    awayView,
    room,
    sessionSearchValue,
    toggleWaitingScope,
    memoryWarning,
    liveStats,
    setLiveStats,
    listsExpanded,
    sessionLists,
    setListsExpanded,
    setConfirmDeleteListId,
    listViewActive,
    viewingList,
    listedCount,
    foldedCount,
    isSearchingSessions,
    displayedRssKb,
    pinnedOnlyActive,
    displayedSessions,
    sessions,
    codexListed,
    sessionPanel,
  } = props;

  return (
    <>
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
            : `${searchesAll ? 'Searching every session, running ones first — click to search only the running ones (is:live)' : 'Show only sessions with a running process'}${staleCount ? ` · ${staleCount} stale registration${staleCount > 1 ? 's' : ''} in ~/.claude/sessions` : ''}${memorySummary ? ` · ${memorySummary}` : ''}`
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
      {waitingView.showChip && (
        <span
          role="button"
          tabIndex={0}
          aria-pressed={waitingView.active}
          data-tip={waitingView.active ? 'Show every session again' : 'Which sessions wait for you, and what they ask — also the questions in plain text, of every account'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={waitingView.toggle}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              waitingView.toggle();
            }
          }}
          style={waitingView.active ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE}
        >
          for you
        </span>
      )}
      {awayView.showChip && (
        <span
          role="button"
          tabIndex={0}
          aria-pressed={awayView.active}
          data-tip={awayView.active ? 'Show every session again' : 'What your sessions did since your last break, and what became of your pull requests'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={awayView.toggle}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              awayView.toggle();
            }
          }}
          style={awayView.active ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE}
        >
          while away
        </span>
      )}
      {room.shown && (
        <span
          role="button"
          tabIndex={0}
          aria-pressed={room.active}
          data-tip={room.active ? 'Show the list again' : 'Your running sessions as animals in a workshop: a lit lamp works, a raised paw needs you'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={room.toggle}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              room.toggle();
            }
          }}
          style={room.active ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE}
        >
          room
        </span>
      )}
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
              ? 'Hide what each session uses'
              : 'Show what each running session uses: CPU and memory with all it started, and since when it runs'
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
      {sessionPanel.enabled && (
        <SessionPanelButton
          visible={sessionPanel.visible}
          tooNarrow={sessionPanel.tooNarrow}
          onToggle={sessionPanel.toggle}
        />
      )}
      {/* Tabular digits: a count that changes while typing does not
          nudge the search box. */}
      {/* The count is the one item here that may shrink: at the 640px
          minimum width it used to push past the window's edge. */}
      <span style={{ color: TEXT.hint, fontSize: FONT.sm, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {/* Scoped modes must report what is on screen — an unscoped
            count next to a filtered list reads as a bug. */}
        {/* Rows folded under a project header count as listed (#153
            folds are a view, not a filter), and the fold is named. */}
        {room.active
          ? `${displayedSessions.length} in the room`
          : waitingView.active || awayView.active
          ? `${displayedSessions.length} listed`
          : listViewActive && viewingList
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
                const n = pinnedOnlyActive ? displayedSessions.length : sessions.length + codexListed;
                return `${n} session${n === 1 ? '' : 's'}`;
              })()}
      </span>
    </>
  );
};
