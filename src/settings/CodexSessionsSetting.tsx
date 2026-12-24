/** Settings → Sessions → "Codex sessions": shows Codex threads in the Sessions tab (src/codex-rows.ts). */
import { CSSProperties, FC, useState } from 'react';

import { CODEX_ROWS_EVENT, CODEX_ROWS_KEY } from '../codex-rows';

export const CodexSessionsSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(() => window.localStorage.getItem(CODEX_ROWS_KEY) === 'on');
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Shows the threads of the Codex CLI and app among the Claude Code sessions, with a CODEX badge, for every Codex account. ↩ resumes one under its own account, or goes to its tab. Without this, is:codex in the search box shows them. Runs of codex exec and of the Codex plugin for Claude Code are left out."
      >
        Codex sessions
      </span>
      <select
        aria-label="Codex sessions"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          setOn(value);
          try {
            window.localStorage.setItem(CODEX_ROWS_KEY, value ? 'on' : 'off');
          } catch {
            // Best effort, like the row density.
          }
          window.dispatchEvent(new CustomEvent(CODEX_ROWS_EVENT, { detail: value }));
        }}
        style={selectStyle}
      >
        <option value="off">Only with is:codex</option>
        <option value="on">In the list</option>
      </select>
    </div>
  );
};
