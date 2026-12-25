/**
 * Pin and hide buttons, badges and the time: the right part of a Sessions
 * row’s first line.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import Highlighter from 'react-highlight-words';
import { branchedJobHint } from '../background-session';
import type { CodexRowData } from '../codex-rows';
import { loopMarkTip } from '../list-checklist';
import { ARCHIVED_HINT, EXPIRED_HINT, isExpiredRow } from '../session-expired';
import { isClaudeRow } from '../session-list-view';
import type { ListViewSession } from '../session-list-view';
import { RowLoad } from '../session-load/RowLoad';
import { matchesSessionId } from '../session-search';
import { StopBadge } from '../usage-line/UsageLine';
import {
  backgroundViewerBadge,
  showTerminalBadge,
  terminalBadgeOf,
} from '../terminal-badge';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, TEXT } from '../ui-tokens';
import { PullMarkText } from '../pull-state/PullMarkText';
import type { WaitingItem } from '../waiting-view/waiting-view';
import { TERMINAL_GONE_HINT } from './constants';
import { formatMb, formatRelativeTime, formatUptime } from './format';
import type { SessionRowContext } from './session-row-context';
import {
  LIVE_INFO_STYLE,
  LIVE_WARN_STYLE,
  SEARCH_HIGHLIGHT_STYLE,
  SNIPPET_MARKER_STYLE,
  THEME,
} from './styles';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowBadgesProps {
  index: number;
  session: ListViewSession;
  rowContext: SessionRowContext;
}

/** The two buttons are on the selected row only. */
export const SessionRowBadges = (props: SessionRowBadgesProps) => {
  const { index, session, rowContext } = props;
  const {
    selectedSessionIndex,
    sessionMarks,
    togglePin,
    hiddenSet,
    toggleHide,
    liveBySession,
    backgroundPidOf,
    expiredSessions,
    checklist,
    stoppedLoops,
    archivedSessions,
    liveOnlyActive,
    liveStats,
    loadByPid,
    isSearchingSessions,
    parsedSearch,
    prLinks,
    searchHighlightWords,
    terminalApps,
    terminalBadgesDiffer,
    searchWordsLower,
    setWaitingAway,
    limitStops,
    statusEntries,
    pullMarkOf,
  } = rowContext;
  // "Waiting for you" says it itself.
  const stop = session.__waiting ? undefined : limitStops?.[session.sessionId];
  // No hook tells of a limit: `working` from before it stays. A later one: it has gone on.
  const status = statusEntries[session.sessionId];
  const goneOn = !!stop && status?.status === 'working' && Number(status.timestamp) * 1000 > stop.at + 1000;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, marginLeft: '10px' }}>
      {!!session.__waiting && (() => {
        const item = session.__waiting as WaitingItem;
        return (
          <>
            {item.since && <span style={{ color: TEXT.hint, fontSize: FONT.xs }} data-tip="How long it has been waiting">{formatRelativeTime(Date.parse(item.since))}</span>}
            {item.since && <button
              type="button"
              tabIndex={-1}
              data-put-away
              aria-label={item.putAway ? 'Back into the list' : 'Put away'}
              data-tip={item.putAway ? 'Back into the list (d)' : 'Put away until this session says something new (d on a row picked with ↑↓)'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.stopPropagation(); setWaitingAway?.(item, !item.putAway); }}
              style={{ background: 'none', border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.chip, color: TEXT.secondary, cursor: 'pointer', fontSize: FONT.xs, padding: '0 5px' }}
            >
              {item.putAway ? '↺' : '✓'}
            </button>}
          </>
        );
      })()}
      {index === selectedSessionIndex && isClaudeRow(session) && (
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
              'Runs in the background (claude --bg). With a terminal badge beside it, a claude attach viewer is open there and ↩ switches to it; BG alone: no viewer is open, and ↩ opens one in a new tab · ⌘↩ always opens a new one'
            }
            style={{ color: branchedFrom ? STATE.pin.text : '#9ab', fontSize: FONT.xs, border: `1px solid ${branchedFrom ? STATE.warn.text : '#567'}`, borderRadius: RADIUS.chip, padding: '1px 4px', textTransform: 'uppercase' }}
          >
            {branchedFrom ? 'bg ⑂' : 'bg'}
          </span>
        );
      })()}
      {/* A backup's member that ran in the background and
          is not running now: `▶ open` brings it back so. */}
      {!session.isActive && session.__listMember?.background && (
        <span
          data-tip="Was a background session (claude --bg): ▶ open continues it in the background, with no terminal tab"
          style={{ color: TEXT.hint, fontSize: FONT.xs, border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.chip, padding: '0 4px' }}
        >
          bg
        </span>
      )}
      {isExpiredRow(session, expiredSessions) && (
        <span
          data-tip={EXPIRED_HINT}
          style={{ color: TEXT.hint, fontSize: FONT.xs, border: `1px solid ${LINE.strong}`, borderRadius: RADIUS.chip, padding: '0 4px' }}
        >
          expired
        </span>
      )}
      {stop && !goneOn && <StopBadge stop={stop} />}
      {/* A member whose /loop stopped. Not on a running
          one: whether its loop is alive is its own to say. */}
      {checklist?.tickableIds.has(session.sessionId) && stoppedLoops[session.sessionId] && (
        <span
          data-tip={loopMarkTip(stoppedLoops[session.sessionId], Date.now())}
          style={{
            color: stoppedLoops[session.sessionId].restart === 'offered' ? STATE.warn.text : TEXT.hint,
            fontSize: FONT.xs,
            border: `1px solid ${stoppedLoops[session.sessionId].restart === 'offered' ? STATE.warn.text : LINE.strong}`,
            borderRadius: RADIUS.chip,
            padding: '0 4px',
          }}
        >
          ⟳ loop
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
        // By session too: this list can be older than the figures, and the
        // number of a process that ended can be another session's by now.
        const measured = loadByPid?.get(live.pid);
        const load = measured?.sessionId === session.sessionId ? measured : undefined;
        // Figures only behind the `stats` toggle; the
        // warning below is not a figure and always shows.
        // The tty is for the app (window switching, #142)
        // and the tooltip — on the row it was width spent
        // on something a person cannot act on.
        return (
          <>
            {liveStats && load && (
              <RowLoad load={load} uptime={formatUptime(live.uptimeSec)} style={LIVE_INFO_STYLE} />
            )}
            {liveStats && !load && (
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
        const mark = pullMarkOf?.(prInfo.prUrl) ?? null;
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
            data-tip={mark ? `${prInfo.prUrl}\n${mark.tip}` : prInfo.prUrl}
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
            <PullMarkText mark={mark} />
          </span>
        );
      })()}
      {!!session.__codex && (
        <span
          style={{ fontSize: FONT.xs, color: STATE.live.text, border: `1px solid ${STATE.live.dim}`, borderRadius: RADIUS.chip, padding: '1px 4px', textTransform: 'uppercase', whiteSpace: 'nowrap' }}
          data-tip={
            `Codex session of the Codex account “${(session.__codex as CodexRowData).account}”` +
            (session.isActive
              ? ' — open now: ↩ goes to its tab when CodeV can tell which one it is'
              : (session.__codex as CodexRowData).running === 'unknown'
                ? ' — whether it is open somewhere could not be told, so ↩ does not start it a second time'
                : ' — ↩ resumes it there, in a new tab')
          }
        >
          <Highlighter
            searchWords={searchHighlightWords}
            autoEscape
            textToHighlight={`codex · ${(session.__codex as CodexRowData).account}`}
            highlightStyle={SEARCH_HIGHLIGHT_STYLE}
          />
        </span>
      )}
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
  );
};
