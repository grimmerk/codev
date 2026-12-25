/** The accounts that are near a usage limit, one line above the Sessions list; nothing while none is. */
import { FC, useEffect, useState } from 'react';

import type { UsageAnswer } from '../cli/usage-reading';
import { FONT, LINE, RADIUS, STATE } from '../ui-tokens';
import { limitNotices, StopNotice } from './usage-line';

/** Small files on this disk: cheap, and only while the list is seen. */
export const LOOK_EVERY_MS = 60_000;

export const useUsageReadings = (read: () => Promise<UsageAnswer>, looking: boolean): UsageAnswer['readings'] => {
  const [readings, setReadings] = useState<UsageAnswer['readings']>(null);
  useEffect(() => {
    if (!looking) return undefined;
    let over = false;
    const look = async () => {
      if (document.hidden) return;
      const answer = await read().catch((): null => null);
      // Not answered: what was known stays, until its own reset time.
      if (!over && answer) setReadings(answer.readings);
    };
    void look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      over = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [looking]);
  return readings;
};

export const UsageLine: FC<{ readings: UsageAnswer['readings']; now: number }> = ({ readings, now }) => {
  const notices = limitNotices(readings, now);
  if (!notices.length) return null;
  return (
    <div data-usage-line style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', padding: '4px 10px 5px', borderBottom: `1px solid ${LINE.default}`, fontSize: FONT.sm, fontVariantNumeric: 'tabular-nums' }}>
      {notices.map((n) => (
        <span key={n.account} data-tip={n.tip} style={{ color: n.reached ? STATE.danger.text : STATE.warn.text }}>
          {n.text}
        </span>
      ))}
    </div>
  );
};

/** On the row of a session that a usage limit has stopped. */
export const StopBadge: FC<{ stop: StopNotice }> = ({ stop }) => (
  <span
    data-tip={stop.tip}
    style={{ fontSize: FONT.xs, color: STATE.warn.text, border: `1px solid ${STATE.warn.line}`, borderRadius: RADIUS.chip, padding: '0 4px', whiteSpace: 'nowrap' }}
  >
    {stop.text}
  </span>
);
