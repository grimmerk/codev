/** Settings → Sessions → "The room": its chip beside the search box. */
import { CSSProperties, FC, useState } from 'react';

import { readRoomSetting, ROOM_SETTING_EVENT, ROOM_SETTING_KEY, RoomSettingValue } from './use-session-room';

export const RoomSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [setting, setSetting] = useState(readRoomSetting);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Your running sessions as small animals in a workshop, in place of the list. A lit lamp: it works. A raised paw at your desk: it needs you. Asleep: idle. At the closed hatch: stopped by a usage limit. It opens only when you ask for it: with this chip, or with “Room” in the command palette."
      >
        The room (experimental)
      </span>
      <select
        aria-label="The room"
        value={setting}
        onChange={(e) => {
          const value = e.target.value as RoomSettingValue;
          setSetting(value);
          try {
            window.localStorage.setItem(ROOM_SETTING_KEY, value);
          } catch {
            // Best effort, like the row density.
          }
          window.dispatchEvent(new CustomEvent(ROOM_SETTING_EVENT, { detail: value }));
        }}
        style={selectStyle}
      >
        <option value="off">Only from the command palette</option>
        <option value="on">Chip beside the search box</option>
        <option value="row">Chip, and a thin row above the list</option>
      </select>
    </div>
  );
};
