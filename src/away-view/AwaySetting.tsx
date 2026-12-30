/** Settings → Sessions → "Since you were away": the chip of the view (away-view.ts). */
import { CSSProperties, FC, useState } from 'react';

import { AWAY_SETTING_EVENT, AWAY_SETTING_KEY, readAwaySetting } from './use-away-view';

export const AwaySetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(readAwaySetting);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="What your sessions did since your last break of half an hour or more, of every account and Codex: which ask you something, stopped, finished or still work, with the tests, commits and pull requests that Claude Code recorded, and the session's own words apart from them. Pull requests are read from GitHub through your gh login, only while the list is open. Without the chip: “Since you were away” in the command palette."
      >
        Since you were away (experimental)
      </span>
      <select
        aria-label="Since you were away"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          setOn(value);
          try {
            window.localStorage.setItem(AWAY_SETTING_KEY, value ? 'on' : 'off');
          } catch {
            // Best effort, like the row density.
          }
          window.dispatchEvent(new CustomEvent(AWAY_SETTING_EVENT, { detail: value }));
        }}
        style={selectStyle}
      >
        <option value="off">Only from the command palette</option>
        <option value="on">Chip beside the search box</option>
      </select>
    </div>
  );
};
