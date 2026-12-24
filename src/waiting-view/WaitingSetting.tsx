/** Settings → Sessions → "Waiting for you": the chip of the view (waiting-view.ts). */
import { CSSProperties, FC, useState } from 'react';

import { WAITING_SETTING_EVENT, WAITING_SETTING_KEY } from './use-waiting-view';

export const WaitingSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(() => window.localStorage.getItem(WAITING_SETTING_KEY) === 'on');
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Adds a chip that lists the sessions waiting for you: at a permission prompt, asking something in plain text, or stopped by an error, of every account, with what each one asks. Best with the side panel: ↑ ↓ to read, r to answer. The transcripts are looked at only while the list is open. Without the chip: “Who waits for me” in the command palette."
      >
        Waiting for you (experimental)
      </span>
      <select
        aria-label="Waiting for you"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          setOn(value);
          try {
            window.localStorage.setItem(WAITING_SETTING_KEY, value ? 'on' : 'off');
          } catch {
            // Best effort, like the row density.
          }
          window.dispatchEvent(new CustomEvent(WAITING_SETTING_EVENT, { detail: value }));
        }}
        style={selectStyle}
      >
        <option value="off">From the command palette</option>
        <option value="on">Chip beside the search box</option>
      </select>
    </div>
  );
};
