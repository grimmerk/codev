/** Words written for a question that ended before they were sent: to copy, until someone is done with them. */
import { FC, useState } from 'react';

import { buttonStyle, FONT, LINE, RADIUS, SURFACE, TEXT } from '../ui-tokens';

export const LeftText: FC<{ text: string; onDone: () => void }> = ({ text, onDone }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div data-ask-left role="note" style={{ margin: '4px 0 8px', padding: '6px 10px', fontSize: FONT.sm, color: TEXT.secondary, background: SURFACE.list, border: `1px solid ${LINE.default}`, borderRadius: RADIUS.panel }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <span style={{ flex: 1 }}>What you wrote for the question before was not sent:</span>
        <button type="button" onClick={() => void window.electronAPI.copyText(text).then((ok) => setCopied(ok))} style={buttonStyle('secondary')}>
          {copied ? 'Copied ✓' : 'Copy'}
        </button>
        <button type="button" aria-label="Dismiss what you wrote" onClick={onDone} style={{ ...buttonStyle('quiet'), padding: '0 5px' }}>
          ✕
        </button>
      </div>
      <div data-quote-text="user" style={{ marginTop: '3px', maxHeight: '120px', overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: TEXT.body, fontSize: FONT.md }}>{text}</div>
    </div>
  );
};
