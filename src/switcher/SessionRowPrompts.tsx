/**
 * The first and last prompt under a Sessions row’s title.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import Highlighter from 'react-highlight-words';
import type { ListViewSession } from '../session-list-view';
import { isQuietPrompt, userPromptLines } from '../session-preview';
import { FONT, STATE, TEXT } from '../ui-tokens';
import type { SessionRowContext } from './session-row-context';
import { SEARCH_HIGHLIGHT_STYLE } from './styles';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowPromptsProps {
  session: ListViewSession;
  index: number;
  rowContext: SessionRowContext;
}

/** Null when no prompt is to be shown, so there is no empty line. */
export const SessionRowPrompts = (props: SessionRowPromptsProps) => {
  const { session, index, rowContext } = props;
  const {
    sessionPreview,
    previewOpenFor,
    customTitles,
    isSearchingSessions,
    searchHighlightWords,
    fitToRow,
  } = rowContext;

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
};
