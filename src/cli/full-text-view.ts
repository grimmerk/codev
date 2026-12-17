/**
 * The renderer-safe half of the full-text search glue: the binary's JSON
 * shapes and pure helpers, with no Node imports — the Sessions tab is bundled
 * for the web target and cannot load `fs`. `transcript-search.ts` (Node side)
 * re-exports all of it.
 */

export interface FullTextSnippet {
  /**
   * What matched: a message's `text`, or a `link` anywhere on a transcript
   * line (then `text` is the matching link terms, and `role` is where the
   * line came from — `tool_result`, `peer` (a message another session sent)
   * and `other` (a queued task notification) included). Absent from an
   * index binary older than the `links` field.
   */
  field?: 'text' | 'link';
  role: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'peer' | 'other';
  /**
   * A link hit only: the `link:` value it answers, as it was given — with
   * several, each line jumps with its own. Absent from an older index binary.
   */
  link?: string;
  /** Byte offset of the line in its transcript, for a jump to it. */
  offset?: number;
  /** ISO time of the message, '' when the record had none. */
  timestamp: string;
  score: number;
  /** One line (whitespace collapsed), `…` where it was cut. */
  text: string;
  /** [start, end) in UTF-16 code units — JavaScript string indices into `text`. */
  highlights: [number, number][];
  /**
   * A link hit only: the words around the link on its line — the message,
   * queued prompt, tool result or command it was written in — cut to a
   * window, the link highlighted (same units as `highlights`). Absent when
   * the line has no such text (a Slack call's bare channel and ts, a link
   * alone in a field), when the line is too long to read back or only in the
   * archive, and from an index binary older than the field.
   */
  context?: { text: string; highlights: [number, number][] };
}

export interface FullTextSession {
  sessionId: string;
  account: string;
  /** The transcript's working directory (`cwd`), '' when it never said. */
  project: string;
  /** Best message score (BM25). Sessions are ordered by it. */
  score: number;
  /**
   * What matched in the session: messages for the words, transcript lines
   * for a `link:` value (a tool call or its result is a line, not a
   * message), both added up when the search has both.
   */
  hits: number;
  /** `hits` split by what matched (`text` messages, `link` lines). Absent from an older index binary. */
  hitsByField?: { text?: number; link?: number };
  firstHitAt: string | null;
  lastHitAt: string | null;
  snippets: FullTextSnippet[];
}

export interface FullTextResult {
  query: string;
  /** The `--link` values, when any were given. */
  links?: string[];
  totalSessions: number;
  /** Every session's `hits` added up: messages, link lines, or both. */
  totalHits: number;
  sessions: FullTextSession[];
  tookMs: number;
  indexUpdatedAt: string | null;
  /** The last update run, whether or not it found anything new. */
  indexCheckedAt: string | null;
  /** False while an interrupted first build still has files left. */
  indexComplete: boolean;
}

const counted = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * "2 matching messages · 1 link line": what a session's `hits` are, when the
 * search had words, `link:` values or both. Pure.
 */
export const describeHits = (
  s: Pick<FullTextSession, 'hits' | 'hitsByField'>,
  asked: { text: boolean; link: boolean },
): string => {
  if (!asked.link) return counted(s.hits, 'matching message');
  if (!asked.text) return counted(s.hits, 'matching line');
  const { text, link } = s.hitsByField ?? {};
  // Both, from a binary that does not split them: do not name a kind.
  if (text === undefined || link === undefined) return counted(s.hits, 'match', 'matches');
  return `${counted(text, 'matching message')} · ${counted(link, 'link line')}`;
};

/** Milliseconds since the index was last checked; Infinity when never. Pure. */
export const indexAgeMs = (checkedAt: string | null | undefined, now: number): number => {
  const t = checkedAt ? Date.parse(checkedAt) : NaN;
  return Number.isFinite(t) ? Math.max(0, now - t) : Infinity;
};

/** "3 min", "2 h", "5 d" — how stale, for a status line. Pure. */
export const describeAge = (ms: number): string => {
  if (!Number.isFinite(ms)) return 'never built';
  const min = Math.round(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

/**
 * Split a snippet into plain and highlighted pieces, for a renderer. Ranges
 * that overlap, run backwards or fall outside the text are clamped or
 * dropped rather than trusted. Pure.
 */
export const snippetPieces = (
  text: string,
  highlights: [number, number][],
): { text: string; hit: boolean }[] => {
  const ranges = highlights
    .map(([a, b]) => [Math.max(0, a), Math.min(text.length, b)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (b <= at) continue;
    const from = Math.max(a, at);
    if (from > at) out.push({ text: text.slice(at, from), hit: false });
    out.push({ text: text.slice(from, b), hit: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
};
