/** Settings → General → Count feature use (src/feature-use.ts). */
import { useEffect, useState } from 'react';

import { buttonStyle } from '../ui-tokens';
import { labelStyle, rowStyle, selectStyle } from './styles';

export const FeatureUseSetting = () => {
  const [on, setOn] = useState(false);
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    window.electronAPI.getFeatureUse().then(setOn, () => undefined);
  }, []);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Counts how often you use some features (quoting, replies, the side panel, the palette …), per day, in feature-use.json in CodeV's folder. Names and numbers only: no titles, texts, paths or searches. The file never leaves this Mac; delete it to start again."
      >
        Count feature use
      </span>
      {on && (
        <button
          style={{ ...buttonStyle('secondary'), marginRight: '6px' }}
          title="Show feature-use.json in the Finder"
          onClick={() => void window.electronAPI.showFeatureUse().then((there) => setEmpty(!there))}
        >
          {empty ? 'Nothing yet' : 'Show file'}
        </button>
      )}
      <select
        aria-label="Count feature use"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          setOn(value);
          void window.electronAPI.setFeatureUse(value);
        }}
        style={selectStyle}
      >
        <option value="off">Off</option>
        <option value="on">On this Mac only</option>
      </select>
    </div>
  );
};
