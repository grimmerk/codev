/** Settings → Sessions → "Rex terminals in the Term tab": the row that turns src/rex-live on. */
import { CSSProperties, FC, useState } from 'react';

import { readRexLive, storeRexLive } from './setting';

export const RexLiveSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(readRexLive);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Shows a terminal of Rex, live, in CodeV's Term tab: from a session's right-click menu, with ⇧⌘O, or from the list at the top of the tab. You can type into it after a click or ⌘↩. Rex's own window keeps its size and its place. Sessions in other terminals cannot be shown this way. It uses a part of Rex that has no published description, so a new version of Rex can end it."
      >
        Rex terminals in the Term tab (experimental)
      </span>
      <select
        aria-label="Rex terminals in the Term tab"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          setOn(value);
          storeRexLive(value);
        }}
        style={selectStyle}
      >
        <option value="off">Off</option>
        <option value="on">Watch and type</option>
      </select>
    </div>
  );
};
