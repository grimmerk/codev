/** The session waits, and it cannot be answered from here: why, and the way to where it can. */
import { FC, useEffect, useState } from 'react';

import { buttonStyle, FONT, STATE } from '../ui-tokens';

/** A session that was just answered says for a moment longer that it waits. */
const JUST_ANSWERED_MS = 3000;

export const WaitingLine: FC<{
  why: string;
  /** When the last question that stood here went, epoch ms; 0: none did. */
  askWentAt: number;
  onOpenTerminal: () => void;
}> = ({ why, askWentAt, onOpenTerminal }) => {
  const [, draw] = useState(0);
  const left = askWentAt + JUST_ANSWERED_MS - Date.now();
  useEffect(() => {
    if (left <= 0) return undefined;
    const timer = setTimeout(() => draw((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [askWentAt]);
  if (left > 0) return null;
  return (
    <div data-waiting-line role="status" style={{ display: 'flex', alignItems: 'baseline', gap: '8px', padding: '2px 20px 4px', fontSize: FONT.sm, color: STATE.attention.text }}>
      <span style={{ flex: 1, minWidth: 0 }}>Waiting for you at a prompt. {why}</span>
      <button type="button" onClick={onOpenTerminal} title="Go to the session" style={{ ...buttonStyle('secondary'), flexShrink: 0 }}>
        To its terminal
      </button>
    </div>
  );
};
