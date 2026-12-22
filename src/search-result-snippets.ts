/**
 * Full-text search results (`text:` / `link:`), the pure half: which snippets
 * a result card shows, how each is labelled, and where a click on one jumps
 * to in the conversation view. Rendering is `search-result-card.tsx`.
 * Design: docs/search-results-ux-proposal.md.
 */
import type { FullTextSnippet } from './cli/full-text-view';

/** Where a snippet lands in the conversation view (`ConversationTarget.jumpTo`). */
export interface JumpTo {
  /** Byte offset of the transcript line (the index's `offset`). */
  offset?: number;
  /**
   * Epoch ms of a prompt (the plain search's hits come from history.jsonl,
   * which has no offsets): the user message nearest that time.
   */
  at?: number;
  /** Pre-filled in the view's Find box, so ↑↓ steps through the other hits. */
  find?: string;
}

/**
 * Match lines on the keyboard-selected row (the one ↑↓ moved to, never the
 * hovered one: a hover must not reflow the list); every other row shows one
 * (UX review P7).
 */
export const SELECTED_ROW_LINES = 3;

/**
 * The marker of a plain-search match line, by the field that matched — the
 * same names the full-text lines use (UX review F21: one name per idea). Pure.
 */
export const plainMatchLabel = (field: string): string =>
  ({ prompt: 'you said', assistant: 'claude said', reply: 'claude said', path: 'path', recap: 'recap' })[field] ?? field;

/** A plain-search prompt hit's jump, or null when its time is unknown. Pure. */
export const promptJump = (at: number, words: readonly string[]): JumpTo | null =>
  at > 0 ? (words[0] ? { at, find: words[0] } : { at }) : null;

/**
 * Where `⌘O` on a plain-search row opens the conversation. A row whose
 * TITLE matched opens at the end, as before the jump existed: a title word
 * is usually in the first prompt too, and landing there would put you at
 * the start of a long session for a search that was about its name.
 * Otherwise at the most recent matching prompt (`lastHit`, else the last of
 * `hits`). Null = open at the end. Pure.
 */
export const plainSearchJump = (
  match: { reasons?: readonly string[]; hits?: readonly { at: number }[]; lastHit?: { at: number } } | undefined,
  words: readonly string[],
): JumpTo | null => {
  if (!match || match.reasons?.includes('title')) return null;
  const hit = match.lastHit ?? match.hits?.[match.hits.length - 1];
  return hit ? promptJump(hit.at, words) : null;
};

/** How close a transcript message must be to a prompt's history time. */
const PROMPT_TIME_SLACK_MS = 60_000;

/**
 * The prompt (or slash command) a prompt-time jump lands on: the one nearest `at`, within
 * a minute (history.jsonl and the transcript stamp the same prompt a few
 * milliseconds apart). Null when none is that close in what is loaded. Pure.
 */
export const itemAtTime = (
  items: readonly { id: string; kind: string; timestamp: string }[],
  at: number,
): string | null => {
  let best: string | null = null;
  let bestGap = PROMPT_TIME_SLACK_MS + 1;
  for (const i of items) {
    // What the user sent: a message, or a slash command.
    if (i.kind !== 'user' && i.kind !== 'command') continue;
    const t = Date.parse(i.timestamp);
    if (!Number.isFinite(t)) continue;
    const gap = Math.abs(t - at);
    if (gap < bestGap) {
      best = i.id;
      bestGap = gap;
    }
  }
  return best;
};

/** What a snippet's marker says: who said it, or where a link was. Pure. */
export const snippetKindLabel = (sn: Pick<FullTextSnippet, 'field' | 'role'>): string => {
  if (sn.field === 'link') {
    const where: Record<string, string> = {
      tool_use: 'link · tool call',
      tool_result: 'link · tool result',
      assistant: 'link · claude',
      user: 'link · you',
      peer: 'link · peer',
    };
    return where[sn.role] ?? 'link · other';
  }
  return sn.role === 'user' ? 'you said' : 'claude said';
};

const SLACK_KEY = /^slack:([a-z0-9]+)\/(\d{10})\.(\d{6})$/;
const GH_KEY = /^gh:([^/\s]+\/[^#\s]+#\d+)$/;

/**
 * A link snippet as a person reads it: the index's canonical keys turned
 * back into names (`slack:c045…/1762179394.216534` → `Slack C045… · <its
 * local time>`, `gh:acme/app#12` → `acme/app#12`), links left as written.
 * A term with any highlight in it is highlighted whole. A link hit with
 * `context` shows that instead: the sentence the link was written in says
 * why it is there, the link alone does not. Text snippets are returned as
 * they are. `now`-free: the time is formatted by `formatTime`. Pure.
 */
export const displaySnippet = (
  sn: Pick<FullTextSnippet, 'field' | 'text' | 'highlights' | 'context'>,
  formatTime: (ms: number) => string = (ms) => new Date(ms).toLocaleString(),
): { text: string; highlights: [number, number][] } => {
  if (sn.field !== 'link') return { text: sn.text, highlights: sn.highlights };
  if (sn.context?.text) return { text: sn.context.text, highlights: sn.context.highlights };
  const out: string[] = [];
  const hl: [number, number][] = [];
  let at = 0;
  let pos = 0;
  for (const term of sn.text.split('  ')) {
    const start = at;
    at += term.length + 2;
    const hit = sn.highlights.some(([a, b]) => a < start + term.length && b > start);
    let shown = term;
    const s = SLACK_KEY.exec(term);
    const g = GH_KEY.exec(term);
    if (s) shown = `Slack ${s[1].toUpperCase()} · ${formatTime(Number(s[2]) * 1000 + Math.floor(Number(s[3]) / 1000))}`;
    else if (g) shown = g[1];
    if (out.length) pos += 2;
    if (hit && term !== '…') hl.push([pos, pos + shown.length]);
    out.push(shown);
    pos += shown.length;
  }
  return { text: out.join('  '), highlights: hl };
};

/**
 * The snippets a card shows, best first: at most `max`, none repeating the
 * text of one already kept (the same link on five lines is one line of
 * information), and — when the result mixes text and link hits — at least
 * one of each, since both are why the row is here. Pure.
 */
export const pickResultSnippets = (snippets: readonly FullTextSnippet[], max: number): FullTextSnippet[] => {
  if (max <= 0) return [];
  const seen = new Set<string>();
  const unique = snippets.filter((s) => {
    // The same text from two places (you pasted it, a tool returned it) is
    // two reasons; from one place twice is one. A link hit is told apart by
    // its sentence: one link in three messages is three lines.
    const key = `${s.field ?? 'text'}\u0000${s.role}\u0000${s.context?.text ?? s.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const out = unique.slice(0, max);
  const fields = new Set(unique.map((s) => s.field ?? 'text'));
  if (fields.size > 1 && max > 1) {
    for (const f of fields) {
      if (out.some((s) => (s.field ?? 'text') === f)) continue;
      const first = unique.find((s) => (s.field ?? 'text') === f);
      if (first) out[out.length - 1] = first;
    }
  }
  return out;
};

// Slack's and GitHub's own hosts, from the start of the value: a link that
// only carries such a path inside it (a redirect, another host) is not one.
const SLACK_ARCHIVES = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*slack\.com\/archives\/([a-z0-9]+)(?:[/?#]|$)/i;
const SLACK_CLIENT_THREAD =
  /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*slack\.com\/client\/[^/]+\/[^/]+\/thread\/([a-z0-9]+)-\d{10}\.\d{6}/i;
const SLACK_KEY_VALUE = /^slack:([a-z0-9]+)\/\d{10}\.\d{6}$/i;
// The number is whole and has no leading zero, as the index reads it
// (`is_gh_number` in native/codev-index/src/links.rs).
const GH_URL_PATH =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s?#]+\/[^/\s?#]+\/(?:pull|issues)\/[1-9]\d*)(?:[/?#]|$)/i;
const GH_REF = /^(?:gh:)?[^/\s#]+\/[^/\s#]+#([1-9]\d*)$/i;

/** A value with no scheme that starts with a host: `example.com/a`, not `acme/app`. */
const HOST_START = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#]|$)/i;

/**
 * A link (with a scheme, or starting with a host) or a reference without the
 * punctuation of the sentence it was pasted with, cut where the index cuts.
 * Any other value is a substring and is kept as typed. The same rule as
 * `cut_link_value` in native/codev-index/src/links.rs; both are tested with
 * its fixtures/link-value-cases.json. Pure.
 */
export const trimLink = (v: string): string => {
  const scheme = /^https?:\/\//i.exec(v)?.[0] ?? '';
  // eslint-disable-next-line no-control-regex
  const body = v.slice(scheme.length).replace(/["\\'<>`)\]}|{^\u0000-\u0020\u007f-\uffff][\s\S]*$/, '');
  const cut = scheme + body.replace(/[.,:;!?*_]+$/, '');
  return scheme || HOST_START.test(cut) || SLACK_KEY_VALUE.test(cut) || GH_REF.test(cut) ? cut : v;
};

/**
 * What goes in the conversation view's Find box for a `link:` value, so
 * Enter steps through the messages that hold the link. Find matches what
 * the view shows — a message's text, a tool call's name and one-line
 * summary — where one link is spelled several ways, so the needle is the
 * part those spellings share:
 * - a Slack link (or `slack:<channel>/<ts>`) → its channel id: in the
 *   pasted link, and in a Slack tool call's summary (its first field, the
 *   channel; the ts is not shown). It also finds other threads of that
 *   channel; a ts would miss every tool call;
 * - a GitHub pull request or issue link → its path (`acme/app/pull/12`),
 *   which every written form of the link holds (any scheme, a Markdown link);
 * - `acme/app#12` → `#12`, as prose and Markdown link labels write it;
 * - anything else (`link:slack`, `link:C0123ABCD`) → the value itself.
 * Punctuation pasted after a link is dropped first, as the index does (`trimLink`).
 * Null for an empty value. Pure.
 */
export const linkFindNeedle = (value: string): string | null => {
  const v = trimLink(value.trim());
  if (!v) return null;
  const slack = SLACK_ARCHIVES.exec(v) ?? SLACK_CLIENT_THREAD.exec(v) ?? SLACK_KEY_VALUE.exec(v);
  if (slack) return slack[1].toUpperCase();
  const gh = GH_URL_PATH.exec(v);
  if (gh) return gh[1];
  const ref = GH_REF.exec(v);
  if (ref) return `#${ref[1]}`;
  return v;
};

/**
 * The jump target of a snippet, or null when the index gave no offset (a
 * binary older than the `offset` output). The Find box gets the highlighted
 * words of a text snippet — what the user searched for, as the message
 * spells it. A link snippet's term is a normalised key, which the message
 * may not spell the same way, so it gets the `linkFindNeedle` of the
 * searched link it answers: its own `link`, or, from an index binary that
 * does not say which, `searchedLink` (none when not given). Pure.
 */
export const jumpOf = (sn: FullTextSnippet, searchedLink?: string | null): JumpTo | null => {
  if (typeof sn.offset !== 'number' || !Number.isFinite(sn.offset) || sn.offset < 0) return null;
  if (sn.field === 'link') {
    const needle = linkFindNeedle(sn.link ?? searchedLink ?? '');
    return needle ? { offset: sn.offset, find: needle } : { offset: sn.offset };
  }
  const first = sn.highlights[0];
  const find = first ? sn.text.slice(first[0], first[1]).trim() : '';
  return find ? { offset: sn.offset, find } : { offset: sn.offset };
};

/**
 * Where Find starts after a jump, given the conversation's item ids in
 * order and the ids Find matched. The jumped-to item when it is a match.
 * Otherwise — a tool result's link lands on the call before it, a queued
 * prompt on the item before it, and neither need hold the needle — the
 * first match AFTER it (wrapping to the first), with `pending` set: the
 * jumped-to item stays outlined and in view until the first step. Null when
 * nothing matches. Pure.
 */
export const findStartAfterJump = (
  ids: readonly string[],
  matches: readonly string[],
  hit: string,
): { at: number; pending: boolean } | null => {
  if (matches.length === 0) return null;
  const exact = matches.indexOf(hit);
  if (exact >= 0) return { at: exact, pending: false };
  const pos = new Map(ids.map((id, i) => [id, i]));
  const hitAt = pos.get(hit) ?? -1;
  const after = matches.findIndex((m) => (pos.get(m) ?? -1) > hitAt);
  return { at: after >= 0 ? after : 0, pending: true };
};

/**
 * One Find step (`delta` +1 = Enter, -1 = ⇧Enter) from match `at` of
 * `count`. While a jump is `pending` (`findStartAfterJump`), `at` is the
 * first match after the jumped-to item: Enter goes to it, ⇧Enter to the one
 * before it. Pure.
 */
export const stepFindFrom = (at: number, count: number, delta: number, pending: boolean): number => {
  if (count <= 0) return 0;
  const from = Math.min(Math.max(at, 0), count - 1);
  if (pending && delta > 0) return from;
  return (from + delta + count) % count;
};

/** What the conversation view has loaded, for a jump into it. */
export interface LoadedPages {
  items: readonly { id: string; kind: string; timestamp: string }[];
  /** Byte offset the loaded pages start at. */
  start: number;
  /** The loaded pages reach the start of the transcript. */
  atStart: boolean;
}

/** Whether a jump's target is before everything loaded, so earlier pages are needed. Pure. */
export const jumpNeedsEarlier = (jump: JumpTo, loaded: LoadedPages): boolean => {
  if (loaded.atStart) return false;
  if (jump.offset !== undefined) return loaded.start > jump.offset;
  if (jump.at === undefined) return false;
  const firstAt = loaded.items.length ? Date.parse(loaded.items[0].timestamp) : NaN;
  return !Number.isFinite(firstAt) || firstAt > jump.at;
};

/**
 * Where a jump lands once reading back has ended. `notLoaded`: it ended
 * before the target (the page limit, or a page that could not be read) —
 * there is nowhere to jump, and the oldest loaded message is not the match,
 * so the view says so instead. Otherwise the item at or before the line (the
 * first one when the line comes before every item the view shows), or, by
 * time, the prompt within a minute: null when the view does not show it,
 * and the view stays at the end. Pure.
 */
export const jumpLanding = (jump: JumpTo, loaded: LoadedPages): { id: string | null; notLoaded: boolean } => {
  if (jumpNeedsEarlier(jump, loaded)) return { id: null, notLoaded: true };
  if (jump.offset !== undefined) {
    const id = itemAtOffset(loaded.items.map((i) => i.id), jump.offset) ?? loaded.items[0]?.id ?? null;
    return { id, notLoaded: false };
  }
  return { id: jump.at !== undefined ? itemAtTime(loaded.items, jump.at) : null, notLoaded: false };
};

/**
 * A `text:` / `link:` answer's matches for the query in the box, or null
 * while there is none: the previous answer stays on screen until the next
 * one arrives, and its offsets belong to the previous words. Pure.
 */
export const currentFullTextMatches = <M>(
  state: {
    query: string;
    pending: boolean;
    response: { ok: true; matches: Record<string, M> } | { ok: false } | null;
  } | null,
  query: string,
): Record<string, M> | null =>
  state && !state.pending && state.query === query && state.response?.ok ? state.response.matches : null;

/** The line offset an item id (`<line offset>:<n>`) starts with; NaN when none. Pure. */
const offsetOfId = (id: string): number => {
  const colon = id.indexOf(':');
  return colon > 0 ? Number(id.slice(0, colon)) : NaN;
};

/**
 * The item a jump lands on: the last one whose line starts at or before
 * `offset`. A link in a tool result is on the result's line, which renders
 * no item of its own — the call it answers, just before it, is the one to
 * show. Null when every item is after `offset` (not loaded far enough). Pure.
 */
export const itemAtOffset = (ids: readonly string[], offset: number): string | null => {
  let best: string | null = null;
  let bestAt = -1;
  for (const id of ids) {
    const at = offsetOfId(id);
    if (Number.isFinite(at) && at <= offset && at >= bestAt) {
      best = id;
      bestAt = at;
    }
  }
  return best;
};
