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
  offset: number;
  /** Pre-filled in the view's Find box, so ↑↓ steps through the other hits. */
  find?: string;
}

/** What a snippet's marker says: who said it, or where a link was. Pure. */
export const snippetKindLabel = (sn: Pick<FullTextSnippet, 'field' | 'role'>): string => {
  if (sn.field === 'link') {
    if (sn.role === 'tool_result') return 'link in tool result';
    if (sn.role === 'assistant') return 'link · claude';
    if (sn.role === 'user') return 'link · you';
    return 'link';
  }
  return sn.role === 'user' ? 'you said' : 'claude said';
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
    const key = `${s.field ?? 'text'}\u0000${s.text}`;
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

/**
 * The jump target of a snippet, or null when the index gave no offset (a
 * binary older than the `offset` output). The Find box gets the highlighted
 * words of a text snippet — what the user searched for, as the message
 * spells it; a link snippet's term is a normalised key, which the message
 * may not spell the same way, so it gets none. Pure.
 */
export const jumpOf = (sn: FullTextSnippet): JumpTo | null => {
  if (typeof sn.offset !== 'number' || !Number.isFinite(sn.offset) || sn.offset < 0) return null;
  if (sn.field === 'link') return { offset: sn.offset };
  const first = sn.highlights[0];
  const find = first ? sn.text.slice(first[0], first[1]).trim() : '';
  return find ? { offset: sn.offset, find } : { offset: sn.offset };
};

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
