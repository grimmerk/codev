/**
 * When a usage limit ends, from Claude Code's own sentence. Pure.
 *
 * The forms seen in real transcripts (2026-12):
 *   You've hit your weekly limit · resets Nov 19 at 3pm (Asia/Taipei)
 *   You've hit your … spend limit · … · your 5-hour limit resets 9:10pm (Asia/Taipei)
 * With no date it is the next such time after the message.
 */

const RESET = /(?:your )?((?:[\w-]+ limit )?resets (?:([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))? at )?(\d{1,2})(?::(\d{2}))?(am|pm)) \(([^)]+)\)/g;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * A session that a limit stopped stands still after it as well, until somebody
 * writes to it: worth a word for a day from the limit's end, and for two from
 * a stop whose end is not certain. The one rule for every list.
 */
export const stopIsNews = (resetAt: number | null, stoppedAt: number, now: number): boolean =>
  resetAt === null ? now - stoppedAt <= 2 * DAY : now - resetAt <= DAY;

export interface LimitReset {
  /** `weekly limit resets Dec 23 at 6am`, to be shown first. */
  phrase: string;
  /** Epoch ms; null when it cannot be told for certain. */
  at: number | null;
}

/** That wall time in `zone` as epoch ms, NaN when a clock change makes it none or two; throws for an unknown zone. */
const inZone = (y: number, month: number, d: number, h: number, min: number, zone: string): number => {
  const wall = Date.UTC(y, month, d, h, min);
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  });
  const shown = (t: number): number => {
    const p = Object.fromEntries(format.formatToParts(t).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  // Twice: the first guess can lie on the other side of a clock change.
  let t = wall;
  for (let i = 0; i < 2; i++) t += wall - shown(t);
  const once = [-HOUR, HOUR].every((d) => shown(t + d) !== wall);
  return shown(t) === wall && once ? t : NaN;
};

/** `since`: when the message was written, epoch ms; without it no time is certain. */
export const limitReset = (text: string, since: number | null): LimitReset | null => {
  const all = [...text.matchAll(RESET)];
  if (!all.length) return null;
  const [, phrase, month, day, year, hour, minute, half, zone] = all[0];
  const unsure = { phrase, at: null };
  const h12 = Number(hour);
  const m = month === undefined ? 0 : MONTHS.indexOf(month);
  if (all.length > 1 || !since || h12 < 1 || h12 > 12 || m < 0) return unsure;
  const h = (h12 % 12) + (half === 'pm' ? 12 : 0);
  const min = Number(minute ?? 0);
  try {
    // The day before, that day and the day after cover every zone; a date may lie in the next year.
    const start = new Date(since);
    const candidates = month === undefined
      ? [-1, 0, 1, 2].map((n) => {
          const d = new Date(since + n * DAY);
          return inZone(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, min, zone);
        })
      : (year ? [Number(year)] : [0, 1].map((n) => start.getUTCFullYear() + n)).map((y) => inZone(y, m, Number(day), h, min, zone));
    // A minute of slack: the text has no seconds.
    const at = candidates.some(Number.isNaN) ? undefined : candidates.find((t) => t >= since - 60_000);
    // A weekly limit is the longest there is; further away the year was guessed wrong.
    return at !== undefined && at - since <= 8 * DAY ? { phrase, at } : unsure;
  } catch {
    return unsure;
  }
};
