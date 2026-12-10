/**
 * The match lines of one full-text search result (`text:` / `link:`) in the
 * Sessions list: the best snippet on every row, up to three on the selected
 * row, each line saying what matched (who said it, or where a link was) and
 * jumping to that message in the conversation view when clicked.
 *
 * Styles come from the caller, so a restyle of the list (switcher-ui.tsx)
 * carries over without touching this file. Design and alternatives:
 * docs/search-results-ux-proposal.md.
 */
import React, { CSSProperties, FC } from 'react';

import type { FullTextSnippet } from './cli/full-text-view';
import { snippetPieces } from './cli/full-text-view';
import { displaySnippet, JumpTo, jumpOf, pickResultSnippets, snippetKindLabel } from './search-result-snippets';

/** Lines on the selected row; every other row shows one (UX review P7). */
export const SELECTED_ROW_SNIPPETS = 3;

export const FullTextMatchLines: FC<{
  match: { hits: number; snippets: FullTextSnippet[] };
  /** The row is the selected one: show more than the best line. */
  selected: boolean;
  /** Open the conversation at this message. */
  onJump: (jump: JumpTo) => void;
  lineStyle: CSSProperties;
  markerStyle: CSSProperties;
  highlightStyle: CSSProperties;
}> = ({ match, selected, onJump, lineStyle, markerStyle, highlightStyle }) => {
  const shown = pickResultSnippets(match.snippets, selected ? SELECTED_ROW_SNIPPETS : 1);
  if (shown.length === 0) return null;
  const isLink = shown.some((s) => s.field === 'link');
  const unit = isLink ? 'matching line' : 'matching message';
  return (
    <>
      {shown.map((sn, k) => {
        const at = sn.timestamp ? Date.parse(sn.timestamp) : NaN;
        const jump = jumpOf(sn);
        const go = (e: React.SyntheticEvent) => {
          // The row's own click opens the session in its terminal: a click on
          // a match line is a different request.
          e.stopPropagation();
          e.preventDefault();
          if (jump) onJump(jump);
        };
        const tip =
          (k === 0 ? `${match.hits} ${unit}${match.hits === 1 ? '' : 's'} in this session` : 'another match') +
          (Number.isFinite(at) ? ` · this one ${new Date(at).toLocaleString()}` : '') +
          (jump ? ' · click: open the conversation here (⌘O does the same for the best one)' : '');
        return (
          <div
            key={k}
            data-search-match-line
            style={{
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
              marginTop: '1px',
              cursor: jump ? 'pointer' : undefined,
            }}
            onMouseDown={jump ? (e) => e.preventDefault() : undefined}
            onClick={jump ? go : undefined}
          >
            <span style={lineStyle}>
              <span style={markerStyle} data-tip={tip}>
                {snippetKindLabel(sn)}
                {k === 0 && match.hits > 1 ? ` · ${match.hits}` : ''}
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
