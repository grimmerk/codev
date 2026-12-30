/** The session waits, and it cannot be answered from here: why, and the way to where it can. */
import { FC } from 'react';

import { buttonStyle, FONT, STATE } from '../ui-tokens';

export const WaitingLine: FC<{ why: string; onOpenTerminal: () => void }> = ({ why, onOpenTerminal }) => (
  <div data-waiting-line role="status" style={{ display: 'flex', alignItems: 'baseline', gap: '8px', padding: '2px 20px 4px', fontSize: FONT.sm, color: STATE.attention.text }}>
    <span style={{ flex: 1, minWidth: 0 }}>Waiting for you at a prompt. {why}</span>
    <button type="button" onClick={onOpenTerminal} title="Go to the session" style={{ ...buttonStyle('secondary'), flexShrink: 0 }}>
      To its terminal
    </button>
  </div>
);
