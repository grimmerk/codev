/** Settings → Sessions → "Pull request state": the word beside a PR number (pull-mark.ts). */
import { CSSProperties, FC, useState } from 'react';

import { PULL_SETTING_EVENT, PULL_SETTING_KEY, readPullSetting } from './use-pull-states';

export const PullStateSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(readPullSetting);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="Beside the PR number on a row and in the side panel: merged, red (a check failed), conflicts, open review threads, draft, or ✓ when the checks passed. Your own pull requests only, read from GitHub through your gh login (https://cli.github.com) while the Sessions tab is on screen, at most every 5 minutes. A review bot that only reports “rate limited” is not counted as a check or as a review."
      >
        Pull request state (experimental)
      </span>
      <select
        aria-label="Pull request state"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          const value = e.target.value === 'on';
          setOn(value);
          try {
            window.localStorage.setItem(PULL_SETTING_KEY, value ? 'on' : 'off');
          } catch {
            // Best effort, like the row density.
          }
          window.dispatchEvent(new CustomEvent(PULL_SETTING_EVENT, { detail: value }));
        }}
        style={selectStyle}
      >
        <option value="off">Only the number</option>
        <option value="on">State from GitHub</option>
      </select>
    </div>
  );
};
