/**
 * Star, title, project and branch: the left part of a Sessions row’s first
 * line.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import Highlighter from 'react-highlight-words';
import type { ListViewSession } from '../session-list-view';
import { FONT, STATE, TEXT } from '../ui-tokens';
import type { SessionRowContext } from './session-row-context';
import { SEARCH_HIGHLIGHT_STYLE } from './styles';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowTitleProps {
  session: ListViewSession;
  rowContext: SessionRowContext;
}

/** The project name stands in when the session has no title. */
export const SessionRowTitle = (props: SessionRowTitleProps) => {
  const { session, rowContext } = props;
  const {
    sessionMarks,
    hiddenSet,
    customTitles,
    searchHighlightWords,
    fitToRow,
    liveTitleDupes,
    liveBySession,
    branches,
  } = rowContext;

  return (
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
  );
};
