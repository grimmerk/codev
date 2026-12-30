/** The accounts that are near a usage limit, one line above the Sessions list; nothing while none is. */
import { FC, useEffect, useState } from 'react';

import type { UsageAnswer } from '../cli/usage-reading';
import { FONT, LINE, RADIUS, STATE } from '../ui-tokens';
import { limitNotices, LimitQuestion, LimitStop, MAX_ASKED, saysLimit, stopNotice } from './usage-line';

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

/** The time, moving on by itself: "until 14:20" must not stand there at 14:30. */
export const useNow = (everyMs = LOOK_EVERY_MS): number => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
};

/**
 * Which of these sessions a limit has stopped. Asked only for rows whose last
 * reply is Claude Code's sentence about a limit, and again when one of them
 * changes (`refreshKey`: when the list was read anew).
 */
export const useLimitStops = (
  read: (sessions: LimitQuestion[]) => Promise<Record<string, LimitStop>>,
  sessions: readonly { sessionId: string; project?: string; accountLabel?: string }[],
  replies: Record<string, string>,
  statuses: Record<string, string>,
  refreshKey: number,
): Record<string, LimitStop> => {
  const [stops, setStops] = useState<Record<string, LimitStop>>({});
  const asked = sessions.filter((s) => saysLimit(replies[s.sessionId])).slice(0, MAX_ASKED);
  const key = JSON.stringify([refreshKey, asked.map((s) => [s.sessionId, replies[s.sessionId], statuses[s.sessionId]])]);
  useEffect(() => {
    if (!asked.length) {
      setStops((was) => (Object.keys(was).length ? {} : was));
      return undefined;
    }
    let over = false;
    read(asked.map(({ sessionId, project = '', accountLabel }) => ({ sessionId, project, accountLabel }))).then(
      (answer) => {
        if (!over) setStops(answer);
      },
      () => undefined, // the rows keep what they had
    );
    return () => {
      over = true;
    };
  }, [key]);
  return stops;
};

export const UsageNotices: FC<{ readings: UsageAnswer['readings']; now: number }> = ({ readings, now }) => {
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

export const UsageLine: FC<{ readings: UsageAnswer['readings'] }> = ({ readings }) => <UsageNotices readings={readings} now={useNow()} />;

/** On the row of a session that a usage limit has stopped. */
export const StopMark: FC<{ stop: LimitStop; now: number }> = ({ stop, now }) => {
  const notice = stopNotice(stop, now);
  return notice && (
    <span
      data-tip={notice.tip}
      style={{ fontSize: FONT.xs, color: STATE.warn.text, border: `1px solid ${STATE.warn.line}`, borderRadius: RADIUS.chip, padding: '0 4px', whiteSpace: 'nowrap' }}
    >
      {notice.text}
    </span>
  );
};
export const StopBadge: FC<{ stop: LimitStop }> = ({ stop }) => <StopMark stop={stop} now={useNow()} />;
