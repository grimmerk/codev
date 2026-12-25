/**
 * "This account is near its limit" above the Sessions list, and "stopped by a
 * limit until 14:20" on a session. Words only, pure. The numbers come from
 * src/cli/usage-reading.ts, the stop from Claude Code's own sentence.
 */
import type { UsageReading } from '../cli/usage-reading';
import { limitReset } from '../waiting-view/usage-limit';

/** From here on it is worth a line. */
export const NEAR_PERCENT = 80;

export interface LimitNotice {
  account: string;
  reached: boolean;
  text: string;
  tip: string;
}

const HOUR = 3_600_000;
const NAMES: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'weekly limit' };
const nameOf = (kind: string): string => NAMES[kind] ?? `${kind.replace(/_/g, ' ')} limit`;

const clock = (t: number): string => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
/** `14:20` today; with the day when it is another one. */
export const whenText = (t: number, now: number): string =>
  new Date(t).toDateString() === new Date(now).toDateString()
    ? clock(t)
    : `${new Date(t).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} ${clock(t)}`;

const span = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} days`;
};

/**
 * One notice per account: its fullest window, or the reached one. Use only
 * grows until the reset, so an old reading is still a "at least", and says so.
 */
export const limitNotices = (readings: readonly UsageReading[] | null, now: number): LimitNotice[] => {
  const byAccount = new Map<string, UsageReading[]>();
  for (const r of readings ?? []) {
    if (r.percent < NEAR_PERCENT || (r.resetsAt !== null && r.resetsAt <= now)) continue;
    byAccount.set(r.account, [...(byAccount.get(r.account) ?? []), r]);
  }
  return [...byAccount].map(([account, near]) => {
    const say = (r: UsageReading): string => {
      const reached = r.percent >= 100;
      const resets = r.resetsAt === null ? '' : `, resets ${whenText(r.resetsAt, now)}`;
      return `${nameOf(r.kind)} ${reached ? 'reached' : `${r.stale ? 'at least ' : ''}${Math.floor(r.percent)}% used`}${resets}`;
    };
    // Reached ones first; of those the one that ends last, since that is when work goes on.
    const worst = [...near].sort(
      (a, b) =>
        Number(b.percent >= 100) - Number(a.percent >= 100) ||
        (a.percent >= 100 ? (b.resetsAt ?? 0) - (a.resetsAt ?? 0) : b.percent - a.percent),
    )[0];
    return {
      account,
      reached: worst.percent >= 100,
      text: `${account}: ${say(worst)}`,
      tip: [
        `Usage of the account “${account}”, by every session together`,
        ...near.map((r) => `${say(r)}${r.resetsAt === null ? '' : ` (in ${span(r.resetsAt - now)})`} · read ${span(now - r.at)} ago`),
      ].join('\n'),
    };
  });
};

export interface StopNotice {
  over: boolean;
  text: string;
  tip: string;
}

/**
 * A session whose last word is Claude Code's own "You've hit your … limit".
 * `since`: when that was, epoch ms. Null when it says something else, or when
 * the limit has been over for more than a day.
 */
export const stoppedByLimit = (lastReply: string | undefined, since: number, now: number): StopNotice | null => {
  if (!lastReply || !/^You['’]ve hit your [^\n]{0,60}limit\b/.test(lastReply)) return null;
  const reset = limitReset(lastReply, since || null);
  const tip = `Claude Code said: ${lastReply.split('\n')[0].slice(0, 200)}`;
  if (!reset || reset.at === null) return { over: false, text: 'stopped by a limit', tip };
  if (reset.at > now) return { over: false, text: `limit until ${whenText(reset.at, now)}`, tip };
  if (now - reset.at > 24 * HOUR) return null;
  return {
    over: true,
    text: `limit over since ${whenText(reset.at, now)}`,
    tip: `${tip}\nThe limit has ended, and the session has not gone on since: it waits for a word from you.`,
  };
};
