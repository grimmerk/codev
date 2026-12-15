/**
 * The match lines of one full-text search result (`text:` / `link:`) in the
 * Sessions list: the best snippet on every row, up to three on the row the
 * keyboard selected (not the hovered one: a hover never reflows the list),
 * each line saying what matched (who said it, or where a link was) and
 * jumping to that message in the conversation view when clicked (not while
 * a newer query's answer is on its way).
 *
 * Styles come from the caller, so a restyle of the list (switcher-ui.tsx)
 * carries over without touching this file. Design and alternatives:
 * docs/search-results-ux-proposal.md.
 */
import React, { CSSProperties, FC } from 'react';

import type { FullTextSnippet } from './cli/full-text-view';
import { snippetPieces } from './cli/full-text-view';
import {
  displaySnippet,
  JumpTo,
  jumpOf,
  pickResultSnippets,
  SELECTED_ROW_LINES,
  snippetKindLabel,
} from './search-result-snippets';

export const FullTextMatchLines: FC<{
  match: { hits: number; hitsByField?: { text?: number; link?: number }; snippets: FullTextSnippet[] };
  /** The row is the keyboard-selected one: show more than the best line. */
  selected: boolean;
  /**
   * Open the conversation at this message. Null while the lines still answer
   * the previous query: a click then does nothing.
   */
  onJump: ((jump: JumpTo) => void) | null;
  /** The searched link, for a link line that does not say which it answers (`jumpOf`). */
  searchedLink?: string | null;
  lineStyle: CSSProperties;
  markerStyle: CSSProperties;
  highlightStyle: CSSProperties;
}> = ({ match, selected, onJump, searchedLink, lineStyle, markerStyle, highlightStyle }) => {
  const shown = pickResultSnippets(match.snippets, selected ? SELECTED_ROW_LINES : 1);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map((sn, k) => {
        const at = sn.timestamp ? Date.parse(sn.timestamp) : NaN;
        const jump = jumpOf(sn, searchedLink);
        const go = (e: React.SyntheticEvent) => {
          // The row's own click opens the session in its terminal: a click on
          // a match line is a different request.
          e.stopPropagation();
          e.preventDefault();
          if (jump) onJump?.(jump);
        };
        const field = sn.field ?? 'text';
        // The count of this line's kind, shown on the first line of each kind.
        const count = match.hitsByField?.[field] ?? match.hits;
        const firstOfKind = shown.findIndex((s) => (s.field ?? 'text') === field) === k;
        const unit = field === 'link' ? 'line' : 'message';
        const tip =
          (firstOfKind ? `${count} matching ${unit}${count === 1 ? '' : 's'} (${field === 'link' ? 'links' : 'what was said'}) in this session` : 'another match') +
          (Number.isFinite(at) ? ` · this one ${new Date(at).toLocaleString()}` : '') +
          (jump && onJump ? ' · click: open the conversation here (⌘O does the same for the best one)' : '');
        return (
          <div
            key={k}
            data-search-match-line
            style={{
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
              marginTop: '1px',
              cursor: jump ? (onJump ? 'pointer' : 'default') : undefined,
            }}
            onMouseDown={jump ? (e) => e.preventDefault() : undefined}
            onClick={jump ? go : undefined}
          >
            <span style={lineStyle}>
              <span style={markerStyle} data-tip={tip}>
                {snippetKindLabel(sn)}
                {firstOfKind && count > 1 ? ` · ${count}` : ''}
              </span>{' '}
              {(() => {
                const d = displaySnippet(sn);
                return snippetPieces(d.text, d.highlights);
              })().map((p, i) =>
                p.hit ? (
                  <mark key={i} style={highlightStyle}>
                    {p.text}
                  </mark>
                ) : (
                  <span key={i}>{p.text}</span>
                ),
              )}
            </span>
          </div>
        );
      })}
    </>
  );
};
