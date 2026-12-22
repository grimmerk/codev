/**
 * The status dot at the left of a Sessions row.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { programStatusTip } from '../program-status';
import type { ListViewSession } from '../session-list-view';
import { LINE, STATE, TEXT } from '../ui-tokens';
import type { SessionRowContext } from './session-row-context';

/** What it is rendered for, and what its siblings share. */
export interface SessionRowDotProps {
  session: ListViewSession;
  rowContext: SessionRowContext;
}

/** A fixed-width box, empty for a session that is not running. */
export const SessionRowDot = (props: SessionRowDotProps) => {
  const { session, rowContext } = props;
  const { statusEntries, sessionStatuses, liveBySession } = rowContext;

  return (
    <div
      // The dot centres on the title line (20px), whatever the
      // row's height below it.
      style={{ width: '14px', flexShrink: 0, height: '20px', display: 'flex', alignItems: 'center' }}
      data-tip={(session.isActive && programStatusTip(statusEntries[session.sessionId])) || undefined}
    >
      {session.isActive && (() => {
        const status = sessionStatuses[session.sessionId];
        // Its terminal is closed (#94): grey and still, whatever
        // the hook last said — nothing can type into it.
        if ((session.__live || liveBySession[session.sessionId])?.terminalGone) {
          return <span
            data-tip="Running, but its terminal is closed — right-click to stop the process"
            style={{
              width: '6px', height: '6px', borderRadius: '50%',
              backgroundColor: LINE.strong, display: 'inline-block',
            }}
          />;
        }
        const color = status === 'working' ? STATE.working.text
          : status === 'idle' ? STATE.live.text
          : status === 'needs-attention' ? STATE.attention.text
          : TEXT.hint; // no status data yet
        const animation = status === 'working' ? 'statusPulse 2.5s ease-in-out infinite'
          : status === 'needs-attention' ? 'statusBlink 1s ease-in-out infinite'
          : 'none';
        // Waiting and working are the two states that change by
        // themselves: a larger dot, found by size as well as hue.
        // Working is 8px too: it is the other state that moves.
        const size = status === 'needs-attention' || status === 'working' ? '8px' : '6px';
        return <span style={{
          width: size, height: size, borderRadius: '50%',
          backgroundColor: color, display: 'inline-block',
          animation,
        }} />;
      })()}
    </div>
  );
};
