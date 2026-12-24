/**
 * One row of the Sessions list: the tick box of a saved list, the status dot,
 * the title line and the lines under it.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { FullTextMatchLines } from '../search-result-card';
import { isExpiredRow } from '../session-expired';
import { identityTargetOf } from '../session-identity-ui';
import type { ListViewSession } from '../session-list-view';
import { RADIUS, SURFACE } from '../ui-tokens';
import { SessionRowBadges } from './SessionRowBadges';
import { SessionRowDot } from './SessionRowDot';
import { SessionRowMatches } from './SessionRowMatches';
import { SessionRowPrompts } from './SessionRowPrompts';
import { SessionRowReply } from './SessionRowReply';
import { SessionRowTitle } from './SessionRowTitle';
import type { SessionRowContext } from './session-row-context';
import {
  ROW_TICK_STYLE,
  ROW_TICK_WIDTH,
  SEARCH_HIGHLIGHT_STYLE,
  SNIPPET_LINE_STYLE,
  SNIPPET_MARKER_STYLE,
  THEME,
} from './styles';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowProps {
  index: number;
  session: ListViewSession;
  rowContext: SessionRowContext;
}

/** The row itself; `index` is its place in the rows on screen. */
export const SessionRow = (props: SessionRowProps) => {
  const { index, session, rowContext } = props;
  const {
    identityUi,
    customTitles,
    expiredSessions,
    liveBySession,
    openSessionRowModified,
    openSessionRowByClick,
    selectRowForPanel,
    selectedSessionIndex,
    hoverSelectRow,
    checklist,
    toggleMemberTick,
    multiReply,
    isFullTextSearch,
    fullTextMatches,
    expandedIndex,
    parsedSearch,
    jumpableMatches,
  } = rowContext;

  return (
    <div
      data-session-index={index}
      onContextMenu={(e) => identityUi.openMenu(e, identityTargetOf(session, customTitles, expiredSessions, liveBySession))}
      onClick={(e) => {
        // ⌘-click: a Claude Desktop row resumes in the terminal (#167).
        if (e.metaKey) openSessionRowModified(session, 'click');
        else if (selectRowForPanel && e.detail < 2) selectRowForPanel(index);
        // While sessions are being picked, a click picks.
        else if (multiReply) multiReply.toggle(session);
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
      {/* In a saved list: the reopen box. A running member has
          none, only its space, so the titles stay aligned. The
          span covers the row's left edge from top to bottom: a
          click that just misses the box must tick, not open. It
          takes the click itself (not a <label>, whose click
          focuses its input): ↑↓ and ⌥X need the focus to stay in
          the search box. */}
      {multiReply && (
        <span
          data-row-pick
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            multiReply.toggle(session);
          }}
          style={ROW_TICK_STYLE}
        >
          <input
            type="checkbox"
            tabIndex={-1}
            aria-label={`Reply to ${customTitles[session.sessionId] || session.__listMember?.title || session.projectName}`}
            checked={multiReply.has(session.sessionId)}
            disabled={!!session.__liveOrphan || isExpiredRow(session, expiredSessions)}
            readOnly
            style={{ margin: 0, pointerEvents: 'none' }}
          />
        </span>
      )}
      {!multiReply && checklist && checklist.tickableIds.size > 0 && (
        checklist.tickableIds.has(session.sessionId) ? (
          <span
            data-row-tick
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              toggleMemberTick(session.sessionId);
            }}
            style={ROW_TICK_STYLE}
          >
            <input
              type="checkbox"
              tabIndex={-1}
              aria-label={`Reopen ${customTitles[session.sessionId] || session.__listMember?.title || session.projectName}`}
              checked={checklist.tickedIds.has(session.sessionId)}
              readOnly
              style={{ margin: 0, pointerEvents: 'none' }}
            />
          </span>
        ) : (
          <span style={{ width: ROW_TICK_WIDTH, flexShrink: 0 }} />
        )
      )}
      {/* Fixed-width dot container for alignment. Its tooltip,
          only for the Term tab's session while its program
          reports over OSC 7501: the state and the program's own
          line (the turn summary, the question it waits on). */}
      <SessionRowDot session={session} rowContext={rowContext} />
      {/* Content area */}
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* Line 1: project name + custom title + metadata */}
        <div style={{ display: 'flex', alignItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap' }}>
          <SessionRowTitle
            session={session}
            rowContext={rowContext}
          />
          <SessionRowBadges
            index={index}
            session={session}
            rowContext={rowContext}
          />
        </div>
        {/* Line 2: first/last user prompt, per Settings → Session
            Preview. Rendered only when a prompt will be in it, so
            "None" (or a missing prompt) leaves no empty line. */}
        <SessionRowPrompts
          session={session}
          index={index}
          rowContext={rowContext}
        />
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
        <SessionRowMatches
          session={session}
          index={index}
          rowContext={rowContext}
        />
        {/* Line 3: on a saved-list member, the recap captured
            with it — Claude Code's own "where we are, what's
            next" line, which is what a snapshot is for. Otherwise
            the last assistant response, unless Settings → Session
            Preview turns it off (the recap is the list's own
            content and stays). One line either way. Ahead of
            both: while the Term tab's program is blocked and
            says on what (OSC 7501 — a question, a permission),
            that line, since it is the one waiting on you. */}
        <SessionRowReply
          session={session}
          index={index}
          rowContext={rowContext}
        />
      </div>
    </div>
  );
};
