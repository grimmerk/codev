/**
 * The Codex rows of the Sessions tab (codex-rows.ts): read when the setting
 * is on, or while the search asks for them with `is:codex`. Read again with
 * the Claude rows, and every few seconds while one of them is open: nothing
 * tells CodeV when a Codex thread starts to wait or ends.
 */
import { useEffect, useMemo, useState } from 'react';

import { CODEX_ROWS_EVENT, CODEX_ROWS_KEY, CodexRowData, filterCodexRows, isCodexQuery, rowOfCodex } from '../codex-rows';
import type { ListViewSession } from '../session-list-view';
import { parseQuery } from '../session-search';

export const REREAD_MS = 10_000;

const readSetting = (): boolean => {
  try {
    return window.localStorage.getItem(CODEX_ROWS_KEY) === 'on';
  } catch {
    return false;
  }
};

const NONE: ListViewSession[] = [];

export const useCodexRows = (facts: {
  onSessionsTab: boolean;
  query: string;
  /** Changes whenever the Claude rows were read again. */
  refreshKey: unknown;
}) => {
  const [on, setOn] = useState(readSetting);
  const [data, setData] = useState<CodexRowData[]>([]);
  useEffect(() => {
    const onChange = (e: Event) => setOn((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(CODEX_ROWS_EVENT, onChange);
    return () => window.removeEventListener(CODEX_ROWS_EVENT, onChange);
  }, []);
  const asked = isCodexQuery(parseQuery(facts.query));
  const wanted = facts.onSessionsTab && (on || asked);
  useEffect(() => {
    if (!wanted) return undefined;
    let stale = false;
    window.electronAPI
      .codexSessions()
      .then((rows) => {
        if (!stale) setData(rows);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [wanted, facts.refreshKey]);
  const anyOpen = data.some((c) => c.running === 'yes');
  useEffect(() => {
    if (!wanted || !anyOpen) return undefined;
    const timer = setInterval(() => {
      if (document.hidden) return;
      window.electronAPI
        .codexSessions()
        .then(setData)
        .catch(() => undefined);
    }, REREAD_MS);
    return () => clearInterval(timer);
  }, [wanted, anyOpen]);
  const shown = on || asked;
  const rows = useMemo(() => (shown ? data.map(rowOfCodex) : []), [shown, data]);
  const listed = useMemo(() => (facts.query.trim() ? filterCodexRows(rows, facts.query) : rows), [rows, facts.query]);
  return {
    /** What the list shows: the search applied. */
    rows: listed,
    /** Every row while the setting is on, for the counts beside the search box; none for a one-off `is:codex`. */
    counted: on ? rows : NONE,
  };
};
