/**
 * What each session does, as a pose, and the words for it. Pure.
 *
 * No rule of its own about sessions. Three things are known already, and this
 * file only decides which of them speaks:
 *   - the dot, as the list shows it (the status hook, with the answers of the
 *     pill and the terminal laid over it);
 *   - Claude Code's own word in the session's registration, which comes first
 *     for "does a turn run", as in the conversation view (cli/session-turn.ts):
 *     the hook's `working` is as old as the turn, and says nothing at its end
 *     when no hook fires;
 *   - what `codev session waiting` found, as in "Waiting for you".
 * An answer that is older than the session's last change says nothing. A pose
 * never claims more than is known.
 */
import { itemKey, limitHolds, WaitingItem } from '../waiting-view/waiting-view';
import { limitReset } from '../waiting-view/usage-limit';
import type { Pose } from './people';

/** After a turn ended, this long at the mug and the finished sheet; then asleep. */
export const DONE_MS = 30 * 60 * 1000;

/** A process that has just been started says `idle` too: no turn ended there. Starting took up to 30 s on a busy Mac. */
const STARTING_MS = 60_000;

export interface PoseFacts {
  /** The dot: `working`, `idle`, `needs-attention`, or none. */
  dot: string | undefined;
  /** When its entry was written, epoch ms; 0 when there is none. */
  dotAt: number;
  /** The dot is `idle` only because nothing was heard for long; the entry says `working`. */
  dotGuessed?: boolean;
  /** Claude Code's own word, since when, and when it was read. Absent where it is not kept (VS Code, Claude Desktop). */
  own?: { status: string; at: number; startedAt: number; readAt: number };
  /** What `codev session waiting` found for this session, and when that look began. */
  item?: WaitingItem;
  lookedAt: number;
  terminalGone: boolean;
}

export interface PoseResult {
  pose: Pose;
  /** The state in words: a fact, with its time when that is known. */
  words: string;
  /** What it asks, for the bubble. Only with a raised hand. */
  ask?: string;
  /** Since when, for the order at the desk. */
  since: number;
  /** Stopped by a usage limit: when it ends, epoch ms, when that is certain. */
  until?: number;
}

/** `now`, `5 min`, `3 h`, `2 days`. */
export const span = (ms: number): string => {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} days`;
};

export const poseOf = (f: PoseFacts, now: number): PoseResult => {
  // The entry has whole seconds: only a read after that second is newer for certain.
  const own = f.own && (!f.dotAt || f.own.readAt >= f.dotAt + 1000) ? f.own : undefined;
  const since = Math.max(f.dotAt, f.own?.at ?? 0);
  const item = f.item && !f.item.putAway && f.lookedAt >= since ? f.item : undefined;
  const at = item?.since ? Date.parse(item.since) : 0;
  const asked = at > 0 ? span(now - at) : null;

  if (own?.status === 'busy') return { pose: 'typing', words: f.terminalGone ? 'working; its terminal is closed' : 'working', since };
  if (f.terminalGone) return { pose: 'reading', words: 'its terminal is closed; the process still runs', since };
  if (f.dot === 'needs-attention') {
    return { pose: 'hand-up', words: `needs you${since ? ` for ${span(now - since)}` : ''}`, ask: item?.text || 'A permission prompt or a question is open in its terminal', since };
  }
  // Without Claude Code's word the entry can stay `working` after a turn that
  // ended with no hook (a usage limit): then the end of the transcript is newer.
  if (!own && f.dot === 'working' && !(item && at > since)) return { pose: 'typing', words: 'working', since };
  if (item) {
    switch (item.kind) {
      case 'prompt':
      case 'question':
        return { pose: 'hand-up', words: asked ? `asked ${asked} ago` : 'asks', ask: item.text, since: at || since };
      case 'error':
        return { pose: 'hand-up', words: `stopped by an error${asked ? `, ${asked} ago` : ''}`, ask: item.text, since: at || since };
      case 'usage-limit':
        if (limitHolds(item, now)) {
          const reset = limitReset(item.text, at || null);
          return { pose: 'stopped', words: reset?.phrase ?? 'stopped by a usage limit', since: at || since, ...(reset?.at ? { until: reset.at } : {}) };
        }
        return { pose: 'asleep', words: 'stopped by a usage limit that is over by now', since: at || since };
      case 'unsure':
        return { pose: 'reading', words: `maybe waits for you${item.text ? `: ${item.text}` : ''}`, since: at || since };
      default:
        break; // A kind this version does not know says nothing.
    }
  }
  if (own) {
    if (own.status === 'waiting') return { pose: 'reading', words: 'a dialog is open in its terminal', since };
    const idle = now - own.at;
    if (own.at - own.startedAt <= STARTING_MS) return { pose: 'asleep', words: `idle for ${span(idle)}`, since };
    return idle < DONE_MS ? { pose: 'done', words: `its turn ended ${span(idle)} ago`, since } : { pose: 'asleep', words: `idle for ${span(idle)}`, since };
  }
  // Only the entry: its time can be that of CodeV's own scan, so it is not told.
  if (f.dot === 'idle') return f.dotGuessed ? { pose: 'reading', words: `nothing heard from it for ${span(now - f.dotAt)}`, since } : { pose: 'asleep', words: 'idle', since };
  return { pose: 'reading', words: 'running; what it does is not known', since };
};

/** The item of one session: by account and id, or by id when the row does not know its account. */
export const itemFor = (items: readonly WaitingItem[], sessionId: string, account: string | undefined): WaitingItem | undefined =>
  account
    ? items.find((i) => itemKey(i) === `${account}/${sessionId}`)
    : items.find((i) => i.session.sessionId === sessionId);

export const standOf = (pose: Pose): 'front' | 'hatch' | 'seat' => (pose === 'hand-up' ? 'front' : pose === 'stopped' ? 'hatch' : 'seat');

/** The line above the room: how many of each, those that need the user first. `looked`: it was found out who asks something. */
export const headline = (poses: readonly Pose[], looked: boolean): string => {
  const n = (pose: Pose) => poses.filter((p) => p === pose).length;
  const up = n('hand-up');
  const parts = [
    up > 0 ? `${up} need${up === 1 ? 's' : ''} you` : looked ? 'nobody needs you' : '',
    n('typing') > 0 && `${n('typing')} working`,
    n('stopped') > 0 && `${n('stopped')} at a limit`,
    n('done') > 0 && `${n('done')} just ended`,
    n('asleep') > 0 && `${n('asleep')} idle`,
    n('reading') > 0 && `${n('reading')} not known`,
  ];
  return parts.filter(Boolean).join(' · ');
};
