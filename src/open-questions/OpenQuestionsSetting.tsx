/** Settings → Sessions → Open questions (use-open-questions.ts). */
import { CSSProperties, FC, useState } from 'react';

import { QUESTIONS_SETTING_KEY, readQuestionsSetting, store } from './use-open-questions';

export const OpenQuestionsSetting: FC<{
  rowStyle: CSSProperties;
  labelStyle: CSSProperties;
  selectStyle: CSSProperties;
}> = ({ rowStyle, labelStyle, selectStyle }) => {
  const [on, setOn] = useState(readQuestionsSetting);
  return (
    <div style={rowStyle}>
      <span
        style={labelStyle}
        title="In the conversation view (⌘O) and the side panel, a line above the reply box counts what the session asked since your last message; a click lists the questions, each with a button that quotes it in your reply. Without a question there is no line."
      >
        Open questions
      </span>
      <select
        aria-label="Open questions"
        value={on ? 'on' : 'off'}
        onChange={(e) => {
          setOn(e.target.value === 'on');
          store(QUESTIONS_SETTING_KEY, e.target.value);
        }}
        style={selectStyle}
      >
        <option value="on">A line above the reply box</option>
        <option value="off">Off</option>
      </select>
    </div>
  );
};
