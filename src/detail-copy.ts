/**
 * Copying several lines of the ⌘I details overlay at once, so a group of
 * related facts (title, id, transcript path…) can be pasted into another
 * session in one go. Pure logic; `session-identity-ui.tsx` draws it.
 *
 * Keys, on a focused row of the overlay:
 *   Space  marks / unmarks that row
 *   Enter  copies the marked rows — or, when none is marked, does what it
 *          always did with the focused row (copy it; "Branched from" selects
 *          the parent instead)
 *   ⌘A     copies every row that has a value
 */

/** The part of a details row this module needs. */
export interface CopyableRow {
  key: string;
  label: string;
  value: string;
}

/**
 * One `Label: value` per line, in the panel's order, skipping rows with no
 * value. The panel's order — not the order the rows were marked — so the
 * pasted block always reads the same way.
 */
export const formatDetailLines = (rows: CopyableRow[]): string =>
  rows
    .filter((r) => r.value)
    .map((r) => `${r.label}: ${r.value}`)
    .join('\n');

/** The rows whose key is marked, in the panel's order. */
export const markedRows = <R extends CopyableRow>(rows: R[], marked: ReadonlySet<string>): R[] =>
  rows.filter((r) => marked.has(r.key) && r.value);

/** A new set with `key` added or removed. Rows with no value cannot be marked. */
export const toggleMark = (
  marked: ReadonlySet<string>,
  row: CopyableRow,
): Set<string> => {
  const next = new Set(marked);
  if (next.has(row.key)) next.delete(row.key);
  else if (row.value) next.add(row.key);
  return next;
};

export type DetailKeyAction =
  | { kind: 'toggleMark' }
  | { kind: 'copyMarked' }
  /** Enter with nothing marked: the row's own action, as before. */
  | { kind: 'activate' }
  /** A held Space / Enter repeating: swallowed (no scroll), nothing done. */
  | { kind: 'consume' }
  | { kind: 'none' };

/**
 * What a key pressed on a focused row does. `marking` is false in a host
 * without marks (the inline panel), where Space and Enter both keep their
 * old meaning — activate the row.
 */
export const detailRowKey = (
  e: {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    repeat?: boolean;
  },
  marking: boolean,
  markedCount: number,
): DetailKeyAction => {
  if (e.key !== ' ' && e.key !== 'Enter') return { kind: 'none' };
  // The host without marks keeps its old keys exactly: Enter or Space, with
  // or without a modifier, activates the row.
  if (!marking) return { kind: 'activate' };
  // In the overlay a modified Space / Enter is left to the dialog.
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return { kind: 'none' };
  // A held key repeats: Space would flip the mark once per repeat, and Enter
  // would copy the marked block, clear the marks, then copy the focused row
  // over it. Only the first press counts.
  if (e.repeat) return { kind: 'consume' };
  if (e.key === ' ') return { kind: 'toggleMark' };
  return markedCount > 0 ? { kind: 'copyMarked' } : { kind: 'activate' };
};

/** ⌘A in the overlay: copy every line. */
export const isCopyAllKey = (e: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): boolean => !!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'a' || e.key === 'A');

/** The notice after a multi-line copy, e.g. "3 lines". */
export const linesLabel = (n: number): string => (n === 1 ? '1 line' : `${n} lines`);
