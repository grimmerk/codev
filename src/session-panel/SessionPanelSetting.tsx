/** Settings → Sessions → "Side panel": the row that turns src/session-panel on. */
import { CSSProperties, FC, useEffect, useState } from 'react';

import { PANEL_SETTING_EVENT, PANEL_SETTING_KEY, PANEL_SHOWN_KEY, readPanelSetting, store } from './panel-layout';

export const SessionPanelSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(() => readPanelSetting(window.localStorage));
  // The command palette can turn it on too.
  useEffect(() => {
    const onChange = (e: Event) => setOn((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(PANEL_SETTING_EVENT, onChange);
    return () => window.removeEventListener(PANEL_SETTING_EVENT, onChange);
  }, []);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Shows the selected session's conversation and a reply box beside the list. While it is shown, a click selects a session and a double-click (or ↩) opens it. ⇧⌘P or the ◨ button hides and shows it. Needs a window about 710 px wide."
      >
        Side panel (experimental)
      </span>
      <select
        aria-label="Side panel"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          store(window.localStorage, PANEL_SETTING_KEY, value ? 'on' : 'off');
          if (value) store(window.localStorage, PANEL_SHOWN_KEY, '1');
          window.dispatchEvent(new CustomEvent(PANEL_SETTING_EVENT, { detail: value }));
        }}
        style={selectStyle}
      >
        <option value="off">Off</option>
        <option value="on">Conversation beside the list</option>
      </select>
    </div>
  );
};
