/**
 * The lines between the search box and the list: the full-text status,
 * ignored terms, store problems, refusals and the unpin undo.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { describeAge, indexAgeMs } from '../cli/full-text-view';
import type { ParsedQuery } from '../session-search';
import { FONT, STATE, TEXT } from '../ui-tokens';
import type { FullTextState } from './types';

/** What a lists store holds that cannot be trusted as written. */
export type ListsStoreProblem = {
  parseable: boolean;
  rawLists: number;
  rawMembers: number;
  keptLists: number;
  keptMembers: number;
};

/** The pin records an "unpin all" removed, while they can be put back. */
export type PinsUndo = {
  removed: Record<
    string,
    {
      pinnedAt: string;
      cwd: string;
      accountLabel?: string;
      group: string | null;
    }
  >;
  count: number;
  wasPinnedOnly: boolean;
};

/** What SessionNotices reads from one render of SwitcherApp. */
export interface SessionNoticesProps {
  isFullTextSearch: boolean;
  fullText: FullTextState | null;
  parsedSearch: ParsedQuery;
  listsStoreProblem: ListsStoreProblem | null;
  listsNotice: string | null;
  pinsUndo: PinsUndo | null;
  undoUnpinAll: () => Promise<void>;
}

/** Each line is shown only when it has something to say. */
export const SessionNotices = (props: SessionNoticesProps) => {
  const {
    isFullTextSearch,
    fullText,
    parsedSearch,
    listsStoreProblem,
    listsNotice,
    pinsUndo,
    undoUnpinAll,
  } = props;

  return (
    <>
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
    </>
  );
};
