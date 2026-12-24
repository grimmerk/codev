// How the side panel shows a conversation: which turns stay in memory, how
// tool calls are folded, where it opens. Pure; the view that uses it is the
// ⌘O conversation (session-conversation-ui.tsx), which has no second copy.

import type { ToolResultInfo, TranscriptItem } from '../cli/transcript-pages';

/**
 * Turns kept in the panel. Reading further back is what ⌘O is for; and a
 * running session left in the panel all night must not grow without end.
 */
export const PANEL_MAX_ITEMS = 400;
/** More than this written since the last look (a window hidden for hours): the newest page is read instead. */
export const PANEL_MAX_GAP = 4 * 1024 * 1024;
/** A pasted prompt longer than this is cut in the panel (⌘O shows it whole). */
export const PANEL_MAX_PROMPT_CHARS = 4000;

export type PanelRow =
  | { kind: 'item'; item: TranscriptItem }
  | { kind: 'tools'; id: string; items: Extract<TranscriptItem, { kind: 'tool' }>[] };

/**
 * Two or more tool calls in a row become one line: between a prompt and the
 * reply there are often dozens, and the panel is for reading the reply.
 */
export const foldToolRuns = (items: readonly TranscriptItem[]): PanelRow[] => {
  const rows: PanelRow[] = [];
  let run: Extract<TranscriptItem, { kind: 'tool' }>[] = [];
  const flush = () => {
    if (run.length === 1) rows.push({ kind: 'item', item: run[0] });
    else if (run.length > 1) rows.push({ kind: 'tools', id: `run:${run[0].id}`, items: run });
    run = [];
  };
  for (const item of items) {
    if (item.kind === 'tool') run.push(item);
    else {
      flush();
      rows.push({ kind: 'item', item });
    }
  }
  flush();
  return rows;
};

/** "Bash ×12, Read ×3": the names in a run, most used first. */
export const toolRunSummary = (items: readonly { name: string }[]): string => {
  const counts = new Map<string, number>();
  for (const { name } of items) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => (n > 1 ? `${name} ×${n}` : name))
    .join(', ');
};

/** The byte offset of an item's line (`<line offset>:<n>`, transcript-pages.ts). */
const lineOffset = (item: TranscriptItem): number => offsetOf(item.id);

/**
 * Drop the oldest items above `max`, never half of one line's items. Null
 * when nothing goes. `start` is where "load earlier" then ends, so the
 * dropped turns can be read again.
 */
export const trimOldest = (
  items: readonly TranscriptItem[],
  results: Record<string, ToolResultInfo>,
  max: number = PANEL_MAX_ITEMS,
): { items: TranscriptItem[]; results: Record<string, ToolResultInfo>; start: number } | null => {
  if (items.length <= max) return null;
  let cut = items.length - max;
  while (cut < items.length && lineOffset(items[cut]) === lineOffset(items[cut - 1])) cut += 1;
  if (cut >= items.length) return null;
  const kept = items.slice(cut);
  const keptResults: Record<string, ToolResultInfo> = {};
  for (const i of kept) {
    if ((i.kind === 'tool' || i.kind === 'question') && results[i.toolUseId]) keptResults[i.toolUseId] = results[i.toolUseId];
  }
  return { items: kept, results: keptResults, start: lineOffset(kept[0]) };
};

/**
 * Where a session opens, as a scrollTop. A finished turn is read from its
 * reply's first line, so a reply taller than the panel opens at its top, with
 * the prompt above it when that is short. Anything that fits, and a session
 * still working, opens at the end.
 */
export const landingScroll = (m: {
  viewport: number;
  content: number;
  /** Tops within the content; null when not loaded. */
  promptTop: number | null;
  replyTop: number | null;
  working: boolean;
}): number => {
  const end = Math.max(0, m.content - m.viewport);
  if (m.working || m.replyTop === null || m.replyTop >= end) return end;
  const withPrompt =
    m.promptTop !== null && m.promptTop < m.replyTop && m.replyTop - m.promptTop <= m.viewport / 3;
  return Math.max(0, (withPrompt ? m.promptTop! : m.replyTop) - 4);
};

/** Claude's answer, not a progress message between tool calls. */
export const isReply = (item: TranscriptItem): boolean => item.kind === 'assistant' && !item.interim;

/** The last reply, and the prompt it answers: what `landingScroll` measures. */
export const lastTurn = (
  items: readonly TranscriptItem[],
): { promptId: string | null; replyId: string | null } => {
  let replyId: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const { kind, id } = items[i];
    if (isReply(items[i]) && !replyId) replyId = id;
    if (kind === 'user') return { promptId: id, replyId };
  }
  return { promptId: null, replyId };
};

/** Where someone was reading in ⌘O, for the panel to go on from there. */
export interface ReadingPlace {
  sessionId: string;
  /** Following the end; the item below does not matter then. */
  atEnd: boolean;
  /** The first item on screen. */
  itemId: string;
  /** How much of it is above the screen, as a share: the panel is narrower, so pixels do not carry over. */
  above: number;
}

/** The first item on screen, from their boxes in order. Null when there is none. */
export const readingPlace = (
  sessionId: string,
  boxes: Iterable<{ id: string; top: number; height: number }>,
  view: { top: number; belowEnd: number },
): ReadingPlace | null => {
  for (const b of boxes) {
    if (b.top + b.height <= view.top + 1) continue;
    const above = b.height > 0 ? Math.max(0, view.top - b.top) / b.height : 0;
    return { sessionId, atEnd: view.belowEnd < 40, itemId: b.id, above };
  }
  return null;
};

/** The row that draws an item: itself, or the folded run a tool call is in. */
export const rowIdOf = (items: readonly TranscriptItem[], itemId: string): string => {
  for (const row of foldToolRuns(items)) {
    if (row.kind === 'tools' && row.items.some((i) => i.id === itemId)) return row.id;
  }
  return itemId;
};

/** The file offset an item's line starts at: a place is loaded once that much is read. */
export const offsetOf = (itemId: string): number => Number(itemId.split(':')[0]);

export const cutPrompt = (text: string, max: number = PANEL_MAX_PROMPT_CHARS): string =>
  text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters; ⌘O shows all)` : text;
