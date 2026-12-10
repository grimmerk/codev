/**
 * Group a recency- (or match-) ordered list of rows by a key, for the
 * Sessions tab's `by project` chip (#153).
 *
 * ONE grouping mechanism with the key as a parameter (#153, open question 2):
 * folding a `/branch` chain under its task (#142 C1/C3) is the same shape with
 * another key, and should call this rather than grow a second implementation.
 * The pinned zone's named groups (`groupPinnedRows`) are deliberately not this:
 * they are ordered by name, show ungrouped pins first, and are a user's own
 * labels, not a property of the session.
 *
 * Pure, no imports: vitest runs it, and so does the renderer.
 */

export interface RowGroup {
  /** The grouping key (for projects: the folder name the row shows). */
  key: string;
  /** Rows in the group, whether shown or folded. */
  count: number;
  /** Index into the flattened rows where the group's header sits. */
  headerIndex: number;
  collapsed: boolean;
  /** The newest `lastTimestamp` among the members; 0 when none has one. */
  lastTimestamp: number;
  /** Members that are running. */
  liveCount: number;
  sessionIds: string[];
}

export interface GroupableRow {
  sessionId: string;
  lastTimestamp?: number;
}

/**
 * Groups keep the order of their first member in `rows` — so a recency list
 * gives "most recently active project first", and a by-match list gives "the
 * project of the best match first" (the outer order follows whatever order
 * the list already has; the other chip decides it). Inside a group, rows keep
 * their order. A collapsed group keeps its header and count and contributes
 * no rows.
 */
export const groupRowsBy = <T extends GroupableRow>(
  rows: T[],
  keyOf: (row: NoInfer<T>) => string,
  opts: {
    collapsed?: ReadonlySet<string>;
    isLive?: (row: T) => boolean;
  } = {},
): { rows: T[]; groups: RowGroup[] } => {
  const order: string[] = [];
  const members = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    let list = members.get(key);
    if (!list) {
      list = [];
      members.set(key, list);
      order.push(key);
    }
    list.push(row);
  }
  const out: T[] = [];
  const groups: RowGroup[] = [];
  for (const key of order) {
    const list = members.get(key) as T[];
    const collapsed = !!opts.collapsed?.has(key);
    groups.push({
      key,
      count: list.length,
      headerIndex: out.length,
      collapsed,
      lastTimestamp: list.reduce((m, r) => Math.max(m, r.lastTimestamp || 0), 0),
      liveCount: opts.isLive ? list.filter(opts.isLive).length : 0,
      sessionIds: list.map((r) => r.sessionId),
    });
    if (!collapsed) out.push(...list);
  }
  return { rows: out, groups };
};

/**
 * Rows that are in the list but folded under a collapsed header: shown in
 * the sense that matters for a count ("12 of 50 in list"), though not
 * rendered. A count that left them out read as sessions gone missing.
 */
export const foldedRowCount = (groups: RowGroup[]): number =>
  groups.reduce((n, g) => n + (g.collapsed ? g.count : 0), 0);

/**
 * The project key of a row, first cut (#153): the folder name the row shows
 * (`projectName`), else the last segment of `project`. Two folders with the
 * same name (`~/git/app` and `~/work/app`) share a group, as they share the
 * label on their rows; sessions started in a parent folder such as `~/git`
 * form one `git` group (#153 open question 1, left at one level).
 */
export const projectGroupKey = (row: { projectName?: string; project?: string }): string =>
  row.projectName || (row.project || '').split('/').filter(Boolean).pop() || '(no folder)';

/**
 * The group the row at `index` belongs to, or null. For `←` (fold the
 * selected row's group).
 */
export const groupAtRow = (groups: RowGroup[], index: number): RowGroup | null => {
  let found: RowGroup | null = null;
  for (const g of groups) {
    if (g.collapsed) continue;
    if (index >= g.headerIndex && index < g.headerIndex + g.count) found = g;
  }
  return found;
};

/**
 * The folded group whose header sits right above the row at `index` (the
 * last one, when several folded headers stack there), or null. For `→`: after
 * `←` the selection lands on the row under the folded header, so `→` opens
 * the same group again. `rowCount` lets a folded header after the last row
 * be reached from the last row too.
 */
export const collapsedGroupAbove = (
  groups: RowGroup[],
  index: number,
  rowCount: number,
): RowGroup | null => {
  let found: RowGroup | null = null;
  for (const g of groups) {
    if (!g.collapsed) continue;
    if (g.headerIndex === index || (index === rowCount - 1 && g.headerIndex >= rowCount)) {
      found = g;
    }
  }
  return found;
};
