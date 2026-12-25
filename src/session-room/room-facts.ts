/**
 * What each session does, as a pose, and the words for it. Pure.
 *
 * No rule of its own about sessions: the status is the one the list's dot
 * shows, and what is asked comes from `codev session waiting`, as in "Waiting
 * for you". This file only decides which of the two is newer. A pose must
 * never claim more than is known.
 */
import { itemKey, limitHolds, WaitingItem } from '../waiting-view/waiting-view';
import { limitReset } from '../waiting-view/usage-limit';
import type { Pose } from './people';

/** After a turn ended, this long at the mug and the finished sheet; then asleep. */
export const DONE_MS = 30 * 60 * 1000;

export interface PoseFacts {
  /** The dot's status, after the rule for a closed terminal: `working`, `idle`, `needs-attention`, or none. */
  status: string | undefined;
  /** When it last changed, epoch ms; 0 when not known. */
  statusAt: number;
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
  const since = f.statusAt;
  const ago = since > 0 ? span(now - since) : null;
  // A look that began before the session's last change says nothing about it now.
  const item = f.item && !f.item.putAway && f.lookedAt >= f.statusAt ? f.item : undefined;
  const at = item?.since ? Date.parse(item.since) : 0;
  const asked = at > 0 ? span(now - at) : null;

  if (f.status === 'needs-attention') {
    return { pose: 'hand-up', words: `needs you${ago ? `, for ${ago}` : ''}`, ask: item?.text || 'A permission prompt or a question is open in its terminal', since };
  }
  // The status can stay `working` when a turn ends without a word from its
  // hook (a usage limit does that): then what the transcript ends with is newer.
  if (f.status === 'working' && !(item && at > f.statusAt)) return { pose: 'typing', words: 'working', since };
  if (item) {
    switch (item.kind) {
      case 'prompt':
      case 'question':
        return { pose: 'hand-up', words: `asks${asked ? `, for ${asked}` : ''}`, ask: item.text, since: at || since };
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
  if (f.status === 'idle') {
    if (ago && now - since < DONE_MS) return { pose: 'done', words: `its turn ended ${ago} ago`, since };
    return { pose: 'asleep', words: ago ? `idle for ${ago}` : 'idle', since };
  }
  return { pose: 'reading', words: f.terminalGone ? 'its terminal is closed; the process still runs' : 'running; what it does is not known', since };
};

/** The item of one session: by account and id, or by id when the row does not know its account. */
export const itemFor = (items: readonly WaitingItem[], sessionId: string, account: string | undefined): WaitingItem | undefined =>
  account
    ? items.find((i) => itemKey(i) === `${account}/${sessionId}`)
    : items.find((i) => i.session.sessionId === sessionId);

export const standOf = (pose: Pose): 'front' | 'hatch' | 'seat' => (pose === 'hand-up' ? 'front' : pose === 'stopped' ? 'hatch' : 'seat');

/** The line above the room: how many of each, those that need the user first. */
export const headline = (poses: readonly Pose[]): string => {
  const n = (...of: Pose[]) => poses.filter((p) => of.includes(p)).length;
  const up = n('hand-up');
  const parts = [
    up > 0 ? `${up} need${up === 1 ? 's' : ''} you` : 'nobody needs you',
    n('typing') > 0 && `${n('typing')} working`,
    n('stopped') > 0 && `${n('stopped')} at a usage limit`,
    n('done') > 0 && `${n('done')} just ended a turn`,
    n('asleep') > 0 && `${n('asleep')} idle`,
    n('reading') > 0 && `${n('reading')} not known`,
  ];
  return parts.filter(Boolean).join(' · ');
};
