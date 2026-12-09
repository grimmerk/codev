/**
 * Sessions whose transcript Claude Code has cleaned up (#135). Claude Code
 * deletes transcripts older than `cleanupPeriodDays` (a setting in its
 * settings.json) while `history.jsonl` keeps listing the session, so the row
 * still shows its prompts but `claude --resume <id>` fails. The main process
 * decides "gone" with the same check as `codev session list`'s `✗`
 * (`locateTranscriptAnywhere`); this module is the renderer's half.
 */

export const EXPIRED_HINT =
  'Transcript cleaned up by Claude Code (older than cleanupPeriodDays in its settings), so this session cannot be resumed. Its prompts stay searchable.';

/**
 * Fold one enrichment call's marks into the known set: true marks a
 * session, false clears it. Returns `prev` itself when nothing changed, so a
 * call that only confirms what is known does not re-render the list.
 */
export const mergeExpired = (
  prev: Record<string, true>,
  marks: Record<string, boolean> | undefined,
): Record<string, true> => {
  if (!marks) return prev;
  let next: Record<string, true> | null = null;
  for (const [id, gone] of Object.entries(marks)) {
    if (gone === (prev[id] === true)) continue;
    next ??= { ...prev };
    if (gone) next[id] = true;
    else delete next[id];
  }
  return next ?? prev;
};

/**
 * Whether a row is shown as expired and refuses a resume. A RUNNING session
 * is never expired: it is switched to, not resumed, and a session that has
 * just started (or just ran `/clear`) may not have written its transcript yet.
 */
export const isExpiredRow = (
  session: { sessionId: string; isActive?: boolean },
  expired: Record<string, true>,
): boolean => !session.isActive && expired[session.sessionId] === true;
