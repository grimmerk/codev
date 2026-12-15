/**
 * The one line the Sessions tab shows when nothing is listed.
 *
 * It used to be a nested ternary inside the list, and it answered every
 * empty case with the same two outcomes: "⚠️ No matching sessions found" or
 * "🤖 No Claude Code sessions found". Three cases read wrong that way
 * (UI/UX review 2026-12, docs/ui-ux-review-2026-12.md):
 *   - before the first read finished, an empty list said "no sessions found";
 *   - a `text:` search in a build without the full-text index said "no
 *     matching sessions", as if the transcripts held no such words;
 *   - a plain miss wore a warning sign, which reads as an error.
 * An empty list is a moment to say what to do next, so each case below says
 * what happened and, where there is one, the next step.
 */

export type FullTextEmptyState =
  | { kind: 'pending' }
  | { kind: 'unavailable' }
  | { kind: 'failed' }
  | { kind: 'done' };

export interface SessionsEmptyInput {
  /** The first read of the session list has finished. */
  loaded: boolean;
  /** The search box holds a query (whitespace counts as none). */
  query: string;
  viewingList: boolean;
  liveOnly: boolean;
  /** The live scope has measured which processes run. */
  liveMeasured: boolean;
  pinnedOnly: boolean;
  /** Set while the query has a `text:` term. */
  fullText: FullTextEmptyState | null;
}

/**
 * A query that is only status terms (`is:waiting`, `is:busy`, …): "try fewer
 * words" is the wrong advice for it — the answer is that no session is in
 * that state now. Terms are ANDed, so two different states (`is:working
 * is:idle`) can never match: naming one of them would mislead, and the
 * generic miss answers it.
 */
const STATUS_EMPTY: ReadonlyMap<string, string> = new Map([
  // A Map, not an object: `is:__proto__` must not find an inherited key.
  ['waiting', 'Nothing is waiting for you'],
  ['attention', 'Nothing is waiting for you'],
  ['needs-attention', 'Nothing is waiting for you'],
  ['working', 'No session is working right now'],
  ['busy', 'No session is working right now'],
  ['idle', 'No running session is idle'],
]);
const statusOnlyMessage = (query: string): string | null => {
  const terms = query.trim().split(/\s+/);
  if (terms.length === 0 || terms[0] === '') return null;
  const msgs = terms.map((t) => {
    const m = /^is:(.+)$/i.exec(t);
    return m ? STATUS_EMPTY.get(m[1].toLowerCase()) : undefined;
  });
  return new Set(msgs).size === 1 ? msgs[0] ?? null : null;
};

export const sessionsEmptyMessage = (s: SessionsEmptyInput): string => {
  const searching = s.query.trim().length > 0;
  if (!s.loaded) return 'Reading sessions…';
  const statusOnly = searching ? statusOnlyMessage(s.query) : null;
  // While the live scope is still measuring, "nothing is waiting" is not known.
  const measuring = s.liveOnly && !s.liveMeasured;
  if (statusOnly && !s.viewingList && !s.pinnedOnly && !measuring) return statusOnly;
  // Full-text states come before the scopes: whichever scope is on, the
  // reason nothing is listed is then the index, not the scope.
  if (searching && s.fullText) {
    if (s.fullText.kind === 'unavailable') {
      return 'Full-text search is not in this build — remove text: / link: to search titles, prompts and replies';
    }
    if (s.fullText.kind === 'failed') return 'Full-text search failed — the reason is above';
    if (s.fullText.kind === 'pending') return 'Searching every transcript…';
  }
  if (s.viewingList) return searching ? 'No session in this list matches' : '🗂 This list is empty';
  if (s.liveOnly) {
    if (measuring) return '● Looking for running sessions…';
    return searching ? 'No running session matches' : '● No running Claude Code session';
  }
  if (s.pinnedOnly) return 'No pinned session matches — click "only" above to leave pinned-only';
  // Typing ? searches for a literal "?"; the syntax is behind the ? chip.
  if (searching) return 'No session matches — try fewer words, or the ? chip beside the search box for the search syntax';
  return 'No Claude Code sessions yet — start one from Projects with ⌘Enter';
};
