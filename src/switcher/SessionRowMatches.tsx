/**
 * Why a Sessions row is a search result: the matching prompt, and the fields
 * that matched off the row.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import Highlighter from 'react-highlight-words';
import { plainMatchLabel, promptJump } from '../search-result-snippets';
import { identityTargetOf } from '../session-identity-ui';
import type { ListViewSession } from '../session-list-view';
import {
  matchingReply,
  offRowPromptMatch,
  userPromptLines,
} from '../session-preview';
import { chipStyle, FONT, HINT_TEXT_COLOR } from '../ui-tokens';
import type { SessionRowContext } from './session-row-context';
import {
  SEARCH_HIGHLIGHT_STYLE,
  SNIPPET_LINE_STYLE,
  SNIPPET_MARKER_STYLE,
} from './styles';
import type { SearchHit } from './types';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowMatchesProps {
  session: ListViewSession;
  index: number;
  rowContext: SessionRowContext;
}

/** Null outside a search, and when the row already shows its match. */
export const SessionRowMatches = (props: SessionRowMatchesProps) => {
  const { session, index, rowContext } = props;
  const {
    isSearchingSessions,
    searchSnippets,
    searchHighlightWords,
    previewOpenFor,
    sessionPreview,
    hitIndex,
    expandedHits,
    setExpandedHits,
    customTitles,
    expiredSessions,
    liveBySession,
    identityUi,
    fitToRow,
    parsedSearch,
    recaps,
    assistantResponses,
    rowDensity,
    expandedIndex,
  } = rowContext;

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
};
