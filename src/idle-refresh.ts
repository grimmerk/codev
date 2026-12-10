/**
 * The Sessions tab refreshes a row's preview (last prompt, last reply) and
 * moves it up when the session finishes a turn. A turn is over when the
 * status hook writes `idle` with a newer timestamp than the one already seen
 * for that session — not whenever a pushed status says `idle`: every status
 * push carries every session, so the first push after a start (or any
 * push) would otherwise count every idle session as "just finished" and
 * stamp them all "just now" (QA, nightly 2026-12-10; the rule dates from
 * f5d9c9b).
 *
 * Pure, no imports: vitest runs it, and so do the renderer and main.
 */

/** The idle timestamp (seconds, as the hook writes it) last seen per session. */
export type IdleSeen = Record<string, number>;

const idleTimestampOf = (v: unknown): number => {
  if (!v || typeof v !== 'object') return 0;
  const { status, timestamp } = v as { status?: unknown; timestamp?: unknown };
  if (status !== 'idle') return 0;
  const ts = Number(timestamp);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
};

/**
 * Fold one status snapshot into what was seen. `seen === null` is the first
 * snapshot: it only records the baseline — nothing in it has "just" turned
 * idle. After that, a session turned idle when its idle timestamp is newer
 * than the one recorded (or none was). Returns the new record; `turned` lists
 * the ids whose turn just ended.
 */
export const sessionsTurnedIdle = (
  seen: IdleSeen | null,
  statuses: Record<string, unknown>,
): { turned: string[]; seen: IdleSeen } => {
  const next: IdleSeen = { ...(seen ?? {}) };
  const turned: string[] = [];
  for (const [id, v] of Object.entries(statuses)) {
    const ts = idleTimestampOf(v);
    if (!ts) continue;
    if (seen !== null && ts > (seen[id] ?? 0)) turned.push(id);
    next[id] = Math.max(ts, next[id] ?? 0);
  }
  return { turned, seen: next };
};

/**
 * The time of the last record in a slice of transcript lines that carries
 * one (epoch ms), or 0. Records are JSON lines; `timestamp` is an ISO string
 * (older ones may hold a number).
 */
export const lastTimestampOfLines = (lines: string[]): number => {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"timestamp"')) continue;
    try {
      const entry = JSON.parse(lines[i]);
      const t = entry?.timestamp;
      const ms = typeof t === 'string' ? Date.parse(t) : typeof t === 'number' ? t : NaN;
      if (Number.isFinite(ms) && ms > 0) return ms;
    } catch {
      // a partial line at the start of a tail read
    }
  }
  return 0;
};
