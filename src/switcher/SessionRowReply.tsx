/**
 * The last line of a Sessions row: what blocks it, a list’s captured recap,
 * or the last reply.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import Highlighter from 'react-highlight-words';
import type { AwayItem } from '../away-view/away-view';
import { AwayRowLines } from '../away-view/AwayRowLines';
import { blockedLineOf, programStatusTip } from '../program-status';
import type { ListViewSession } from '../session-list-view';
import { FONT, STATE, TEXT } from '../ui-tokens';
import { kindLabel, WaitingItem } from '../waiting-view/waiting-view';
import { formatRelativeTime, formatUptime } from './format';
import type { SessionRowContext } from './session-row-context';
import { RECAP_MARKER_STYLE, SEARCH_HIGHLIGHT_STYLE } from './styles';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowReplyProps {
  session: ListViewSession;
  index: number;
  rowContext: SessionRowContext;
}

/** One line, or null; a few in the two lists that are about these lines. */
export const SessionRowReply = (props: SessionRowReplyProps) => {
  const { session, index, rowContext } = props;
  const {
    statusEntries,
    fitToRow,
    searchHighlightWords,
    sessionPreview,
    previewOpenFor,
    assistantResponses,
  } = rowContext;

  if (session.__away) return <AwayRowLines item={session.__away as AwayItem} pulls={rowContext.awayPulls ?? null} />;
  const waits = session.__waiting as WaitingItem | undefined;
  if (waits) {
    // The question itself, on every row and on up to three lines: it is what
    // this list is for.
    return (
      <div style={{ marginTop: '1px', whiteSpace: 'normal', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
        <span style={{ color: waits.putAway ? TEXT.hint : STATE.attention.text, fontSize: FONT.sm }}>{kindLabel(waits)}</span>
        <span style={{ color: waits.putAway ? TEXT.hint : TEXT.primary, fontSize: FONT.sm }}>{'  '}{waits.text}</span>
      </div>
    );
  }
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
};
